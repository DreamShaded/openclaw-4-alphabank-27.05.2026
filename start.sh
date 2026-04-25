#!/usr/bin/env bash
# Быстрый старт OpenClaw. Готовит .env, права на bind-mount, поднимает контейнер.
# АИ Слоппед
set -euo pipefail

cd "$(dirname "$0")"

# 1. .env из шаблона
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  echo "[+] создан .env (отредактируй при необходимости)"
fi

# 2. Токен gateway: если пустой или строка отсутствует — сгенерировать и вписать в .env
if ! grep -q '^OPENCLAW_GATEWAY_TOKEN=.\+' .env; then
  token=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)
  if grep -q '^OPENCLAW_GATEWAY_TOKEN=' .env; then
    sed -i "s|^OPENCLAW_GATEWAY_TOKEN=.*|OPENCLAW_GATEWAY_TOKEN=${token}|" .env
  else
    echo "OPENCLAW_GATEWAY_TOKEN=${token}" >> .env
  fi
  echo "[+] сгенерирован OPENCLAW_GATEWAY_TOKEN"
fi

# 3. Каталоги для bind-mount + права под uid контейнера (node = 1000)
mkdir -p config workspace
need_chown=0
for d in config workspace; do
  [ "$(stat -c '%u:%g' "$d")" = "1000:1000" ] || need_chown=1
done
if [ "$need_chown" = 1 ]; then
  echo "[+] выставляю права 1000:1000 на config/ workspace/ (нужен sudo)"
  sudo chown -R 1000:1000 config workspace
fi

# 4. Проверка Ollama на хосте
if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null; then
  echo "[!] Ollama не отвечает на :11434. Запусти 'ollama serve' и 'ollama pull qwen3:8b'."
  exit 1
fi

# 5. Запуск
docker compose pull
docker compose up -d

# 6. Адрес и токен (для подключения клиентов)
. ./.env
echo "[+] gateway: http://${OPENCLAW_BIND_HOST:-127.0.0.1}:${OPENCLAW_GATEWAY_PORT:-18789}"
echo "[+] token:   ${OPENCLAW_GATEWAY_TOKEN}"
