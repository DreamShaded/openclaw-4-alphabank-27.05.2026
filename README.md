# OpenClaw — docker compose deployment

Минимальная обвязка для запуска [OpenClaw](https://github.com/openclaw/openclaw) (официальный образ `ghcr.io/openclaw/openclaw`) с web/API-интерфейсом (gateway), без telegram-only режима.

## Быстрый старт

Предпосылка: в `.env` задан `MOONSHOT_API_KEY` (primary-провайдер — Kimi K2).
Получить ключ: <https://platform.moonshot.ai/console/api-keys>.

```bash
./start.sh
```

Скрипт создаст `.env` из шаблона, выставит права на `config/` и `workspace/` под uid контейнера, проверит наличие `MOONSHOT_API_KEY` и поднимет compose.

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
| `MOONSHOT_API_KEY`      | Ключ Moonshot AI (primary — Kimi K2)   | —              |
| `ANTHROPIC_API_KEY`     | На будущее — Anthropic-провайдер       | —              |
| `OPENROUTER_API_KEY`    | Опционально, агрегатор моделей         | —              |
| `TELEGRAM_BOT_TOKEN`    | Опционально, если нужен и Telegram     | —              |

Чтобы открыть доступ из сети — `OPENCLAW_BIND_HOST=0.0.0.0` (и поставить reverse-proxy с TLS перед сервисом).

## Том файлов

- `./config` → `/home/node/.openclaw` — конфиг агента (`openclaw.json` трекается в git, рантайм-артефакты — нет).
- `./workspace` → `/home/node/.openclaw/workspace` — рабочее пространство агента (промпты `SOUL.md`, `USER.md`, `TOOLS.md`, `HEARTBEAT.md`).

## Модели

По умолчанию OpenClaw ходит в Moonshot AI и использует `moonshot/kimi-k2.6` как primary (fallbacks: `kimi-k2.5`, `kimi-k2-turbo`). В реестр заранее добавлены Anthropic-модели (`claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5`) — чтобы переключиться, пропиши `ANTHROPIC_API_KEY` в `.env` и поменяй `agents.defaults.model.primary` в `config/openclaw.json`.

Сменить модель:

```bash
# в config/openclaw.json поправить primary
docker compose restart openclaw
```

## Google Workspace CLI (gogcli)

В compose добавлен сервис `gogcli` ([`ghcr.io/openclaw/gogcli`](https://github.com/openclaw/gogcli)) под профилем `tools` — то есть `docker compose up` его НЕ запускает, поднимается только по требованию через `docker compose run`. Все его файлы изолированы в `./gogcli/`.

**Подготовка** (один раз):

1. `cp gogcli/.env.example gogcli/.env && chmod 600 gogcli/.env`, в `gogcli/.env` задать `GOG_KEYRING_PASSWORD` (пароль шифрования creds).
2. В [Google Cloud Console](https://console.cloud.google.com/) создать проект, включить нужные API (Gmail / Calendar / Drive API и т.п.).
3. **OAuth consent screen → Audience**: User type **External**, добавить свой email в **Test users** (иначе Google вернёт `Access blocked: app has not completed verification`).
4. **APIs & Services → Credentials → Create Credentials → OAuth client ID → Desktop app** → скачать JSON.
5. Положить JSON в `gogcli/config/google-oauth.json`, выставить владельца под uid контейнера и зарегистрировать в gogcli:

   ```bash
   sudo chown -R 10001:10001 gogcli/config
   ./gogcli/run.sh auth credentials set /home/gog/.config/gogcli/google-oauth.json
   ```

**Авторизация Google-аккаунта** (browserless flow, потому что в контейнере нет браузера):

```bash
./gogcli/run.sh auth add you@gmail.com --services gmail,calendar,drive --manual
```

Скопируй URL из вывода → открой в браузере на хосте → разреши scopes → скопируй URL редиректа (`http://localhost/?code=...`) обратно в терминал.

**Произвольные команды:**

```bash
./gogcli/run.sh gmail list --limit 10
./gogcli/run.sh calendar events --calendar primary
./gogcli/run.sh --help
```

Если враппер не нужен — те же команды через `docker compose run --rm gogcli ...` работают напрямую.

Креды лежат в `./gogcli/config/` (зашифрованы паролем из `GOG_KEYRING_PASSWORD`) и переживают `docker compose down`/обновления тега. Тег образа — `GOGCLI_TAG` в основном `.env`.

### Интеграция с OpenClaw

После того как `auth add` прошёл, OpenClaw-агент видит gogcli автоматически через MCP-обёртку. Архитектура:

- **`gogcli-mcp`** — отдельный сервис в compose (`gogcli/mcp/`), streamable-HTTP MCP-сервер, который держит бинарь `gog` и шарит `./gogcli/config/` с CLI-сервисом (общие креды).
- В `config/openclaw.json` зарегистрирован `mcp.servers.gogcli` (`http://gogcli-mcp:8080/mcp` внутри compose-сети).
- В `workspace/skills/gogcli/SKILL.md` агенту описано как использовать tool: какие команды частые, когда нужно подтверждение пользователя (gmail send / calendar delete / drive rm и т.п.), как обрабатывать ошибки.

Агенту доступен один tool: **`gog_run(args: string[])`** — выполняет `gog --json --no-input <args>` и возвращает `{exit, stdout, stderr}`. Этого достаточно для любых операций над Gmail/Calendar/Drive/Docs/etc. — мощность gogcli не ограничивается обёрткой.

Проверить вручную:

```bash
# Список MCP-серверов, которые видит OpenClaw:
docker compose exec openclaw node dist/index.js mcp list

# Логи MCP-обёртки:
docker compose logs -f gogcli-mcp
```

## Обновление версии

```bash
# изменить OPENCLAW_TAG в .env
docker compose pull
docker compose up -d
```

## RAG-сервис (анализ заметок)

Независимый модуль в `./rag/`. Гибридный поиск (dense + sparse) по markdown-заметкам с инкрементальной индексацией.

**Стек:** TypeScript (Fastify) + Qdrant (vector DB) + Python-сидекар на FlagEmbedding (BGE-M3 dense + sparse в одном вызове, через UV). Полностью независим от OpenClaw — свой `docker-compose.yml`, своя сеть.

### GPU prerequisites

BGE-M3 запускается на NVIDIA GPU. Нужен `nvidia-container-toolkit`:

```bash
# Arch / CachyOS
sudo pacman -S nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker info | grep -i nvidia   # должен появиться runtime
```

Если GPU недоступен — поправь `rag/embeddings/main.py`: `DEVICE=cpu`, `USE_FP16=0`, и убери из `rag/docker-compose.yml` блок `deploy.resources.reservations.devices` у сервиса `embeddings`. Скорость на CPU — ~5-10 мин на полную индексацию 100 заметок.

### Запуск

```bash
cd rag
cp .env.example .env
# при необходимости поправь RAG_HOST_NOTE_DIRS (по умолчанию ../demo/notes)
docker compose up -d
```

После старта сервис на `http://127.0.0.1:${RAG_PORT:-7787}` сам обойдёт указанные директории и проиндексирует их в Qdrant. Watcher проверяет изменения каждые 5 минут.

### HTTP API

```bash
# health
curl localhost:7787/healthz

# hybrid search
curl -XPOST localhost:7787/search \
  -H 'content-type: application/json' \
  -d '{"q":"sparse weights BGE-M3","k":5}'

# список источников
curl localhost:7787/sources

# добавить директорию (внутри контейнера)
curl -XPOST localhost:7787/sources \
  -H 'content-type: application/json' \
  -d '{"path":"/data/extra"}'

# полная пересборка
curl -XPOST localhost:7787/reindex
```

Базовый список директорий — `RAG_NOTE_DIRS` в `rag/.env` (пути внутри контейнера, colon-separated). Хостовые пути для bind-mount — `RAG_HOST_NOTE_DIRS`. Динамически добавленные через API сохраняются в `rag/data/sources.json`.
