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

# 3. Каталоги для bind-mount + права под uid контейнера
#    openclaw → 1000:1000 (node), gogcli → 10001:10001 (gog)
mkdir -p config workspace gogcli/config
fix_owner() {
  local dir="$1" want="$2"
  [ "$(stat -c '%u:%g' "$dir")" = "$want" ] && return 0
  echo "[+] chown $want $dir (нужен sudo)"
  sudo chown -R "$want" "$dir"
}
fix_owner config        1000:1000
fix_owner workspace     1000:1000
fix_owner gogcli/config 10001:10001

# 3b. gogcli/.env из шаблона (если gogcli ещё не настраивали)
if [ ! -f gogcli/.env ]; then
  cp gogcli/.env.example gogcli/.env
  chmod 600 gogcli/.env
  echo "[+] создан gogcli/.env (впиши GOG_KEYRING_PASSWORD перед первым auth add)"
fi

# 4. Проверка MOONSHOT_API_KEY (primary провайдер — Kimi)
if ! grep -q '^MOONSHOT_API_KEY=.\+' .env; then
  echo "[!] В .env не задан MOONSHOT_API_KEY (нужен для primary-модели Kimi)."
  echo "    Получить ключ: https://platform.moonshot.ai/console/api-keys"
  exit 1
fi

# 5. Запуск
docker compose pull
docker compose up -d

# 6. Адрес и токен (для подключения клиентов)
. ./.env
echo "[+] gateway: http://${OPENCLAW_BIND_HOST:-127.0.0.1}:${OPENCLAW_GATEWAY_PORT:-18789}"
echo "[+] token:   ${OPENCLAW_GATEWAY_TOKEN}"
