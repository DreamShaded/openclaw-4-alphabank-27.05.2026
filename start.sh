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

# 2. Каталоги для bind-mount + права под uid контейнера (node = 1000)
mkdir -p config workspace
sudo chown -R 1000:1000 config workspace

# 3. Проверка Ollama на хосте
if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null; then
  echo "[!] Ollama не отвечает на :11434. Запусти 'ollama serve' и 'ollama pull qwen3:8b'."
  exit 1
fi

# 4. Запуск
docker compose pull
docker compose up -d

# 5. Адрес
. ./.env
echo "[+] gateway: http://${OPENCLAW_BIND_HOST:-127.0.0.1}:${OPENCLAW_GATEWAY_PORT:-18789}"
