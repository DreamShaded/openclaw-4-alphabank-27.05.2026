# OpenClaw — docker compose deployment

Минимальная обвязка для запуска [OpenClaw](https://github.com/openclaw/openclaw) (официальный образ `ghcr.io/openclaw/openclaw`) с web/API-интерфейсом (gateway), без telegram-only режима.

## Быстрый старт

Предпосылка: на хосте запущен [Ollama](https://ollama.com/) (`ollama serve`) и скачана модель:

```bash
ollama pull qwen3:8b
```

Затем:

```bash
./start.sh
```

Скрипт создаст `.env` из шаблона, выставит права на `config/` и `workspace/` под uid контейнера, проверит Ollama и поднимет compose.

Gateway будет доступен на `http://${OPENCLAW_BIND_HOST}:${OPENCLAW_GATEWAY_PORT}` (по умолчанию `http://127.0.0.1:18789`). Health-check: `/healthz`.

## Парринг устройства (первый вход в UI)

При первом открытии Control UI браузер покажет `Device pairing required` с request ID. Список и approve выполняются внутри контейнера:

```bash
# посмотреть запросы
docker compose exec openclaw node dist/index.js devices list

# одобрить конкретный запрос
docker compose exec openclaw node dist/index.js devices approve <request-id>
```

После approve в UI нажми **Reconnect**.

Удобный алиас для shell:

```bash
alias oc='docker compose -f "'"$(pwd)"'/docker-compose.yml" exec openclaw node dist/index.js'
# дальше: oc devices list / oc devices approve <id> / oc models list
```

## Конфигурация

Все настройки — через `.env`. Ключевые переменные:

| Переменная              | Описание                               | По умолчанию   |
| ----------------------- | -------------------------------------- | -------------- |
| `OPENCLAW_TAG`          | Тег образа `ghcr.io/openclaw/openclaw` | `latest`       |
| `OPENCLAW_BIND_HOST`    | Интерфейс хоста для проброса gateway   | `127.0.0.1`    |
| `OPENCLAW_GATEWAY_PORT` | Внешний порт gateway                   | `18789`        |
| `OLLAMA_API_KEY`        | Маркер локального Ollama               | `ollama-local` |
| `ANTHROPIC_API_KEY`     | На будущее — Anthropic-провайдер       | —              |
| `OPENROUTER_API_KEY`    | Опционально, агрегатор моделей         | —              |
| `TELEGRAM_BOT_TOKEN`    | Опционально, если нужен и Telegram     | —              |

Чтобы открыть доступ из сети — `OPENCLAW_BIND_HOST=0.0.0.0` (и поставить reverse-proxy с TLS перед сервисом).

## Том файлов

- `./config` → `/home/node/.openclaw` — конфиг агента (`openclaw.json` трекается в git, рантайм-артефакты — нет).
- `./workspace` → `/home/node/.openclaw/workspace` — рабочее пространство агента (промпты `SOUL.md`, `USER.md`, `TOOLS.md`, `HEARTBEAT.md`).

## Модели

По умолчанию OpenClaw ходит к локальной Ollama на хосте (`http://host.docker.internal:11434`) и использует `ollama/qwen3:8b` как primary. В реестр заранее добавлены Anthropic-модели (`claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5`) — чтобы переключиться, достаточно прописать `ANTHROPIC_API_KEY` в `.env` и поменять `agents.defaults.model.primary` в `config/openclaw.json`.

Сменить локальную модель: 

```bash 
ollama pull <model>
# в config/openclaw.json поправить primary и зарегистрировать модель в agents.defaults.models
docker compose restart openclaw
```

## Обновление версии

```bash
# изменить OPENCLAW_TAG в .env
docker compose pull
docker compose up -d
```
