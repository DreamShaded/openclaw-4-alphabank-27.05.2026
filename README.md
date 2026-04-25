# OpenClaw — docker compose deployment

Минимальная обвязка для запуска [OpenClaw](https://github.com/openclaw/openclaw) (официальный образ `ghcr.io/openclaw/openclaw`) с web/API-интерфейсом (gateway), без telegram-only режима.

## Быстрый старт

```bash
cp .env.example .env
chmod 600 .env
# отредактировать .env (как минимум — OPENROUTER_API_KEY)
docker compose up -d
```

Gateway будет доступен на `http://${OPENCLAW_BIND_HOST}:${OPENCLAW_GATEWAY_PORT}` (по умолчанию `http://127.0.0.1:18789`). Health-check: `/healthz`.

## Конфигурация

Все настройки — через `.env`. Ключевые переменные:

| Переменная              | Описание                               | По умолчанию |
| ----------------------- | -------------------------------------- | ------------ |
| `OPENCLAW_TAG`          | Тег образа `ghcr.io/openclaw/openclaw` | `latest`     |
| `OPENCLAW_BIND_HOST`    | Интерфейс хоста для проброса gateway   | `127.0.0.1`  |
| `OPENCLAW_GATEWAY_PORT` | Внешний порт gateway                   | `18789`      |
| `OPENROUTER_API_KEY`    | Ключ модели                            | —            |
| `TELEGRAM_BOT_TOKEN`    | Опционально, если нужен и Telegram     | —            |

Чтобы открыть доступ из сети — `OPENCLAW_BIND_HOST=0.0.0.0` (и поставить reverse-proxy с TLS перед сервисом).

## Том файлов

- `./config` → `/home/node/.openclaw` — конфиг агента (создаётся при первом запуске).
- `./workspace` → `/home/node/.openclaw/workspace` — рабочее пространство агента.

## Обновление версии

```bash
# изменить OPENCLAW_TAG в .env
docker compose pull
docker compose up -d
```
