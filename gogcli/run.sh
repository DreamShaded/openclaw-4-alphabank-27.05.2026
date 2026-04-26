#!/usr/bin/env bash
# Враппер над `docker compose run --rm gogcli ...`.
# Пример: ./gogcli/run.sh gmail list --limit 10
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f gogcli/.env ]; then
  echo "[!] gogcli/.env нет — запусти ./start.sh или скопируй вручную."
  exit 1
fi

exec docker compose run --rm gogcli "$@"
