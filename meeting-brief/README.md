# meeting-brief

LangGraph-сервис подготовки брифинга к встрече. Опрашивает 4 источника параллельно (RAG-заметки, Gmail, Calendar, Drive), сводит факты в бакеты и рендерит markdown.

## Архитектура

```
POST /brief {counterparty?, topic?, project?, daysBack?, intent?, rawRequest?}
   └─ LangGraph StateGraph
       ├─ classify          ← Kimi через Moonshot
       ├─ gather-rag        ← http://rag:7787
       ├─ gather-gmail      ┐
       ├─ gather-calendar   ├ MCP-клиент → http://gogcli-mcp:8080/mcp
       ├─ gather-drive      ┘
       ├─ reconcile         ← Kimi (бакеты: context/discussed/ours/theirs/open/blockers)
       └─ render            ← Kimi (финальный markdown)
```

Все 4 gather-ноды fan-out из classify, fan-in в reconcile. Fail-soft: упавший источник пушится в `state.gaps`, остальные продолжают.

## Запуск

```bash
cp .env.example .env
# заполнить MOONSHOT_API_KEY + GMAIL_ACCOUNT
docker compose up -d --build
curl -s http://127.0.0.1:7799/healthz
```

Сервис ходит к существующим compose-проектам через external networks:
- `openclaw-4-alphabank-27052026_default` — основной openclaw
- `rag_default` — сервис RAG

Если у тебя другие имена — поправь `networks:` в `docker-compose.yml`.

## MCP-обёртка

`./mcp/` — Streamable-HTTP сервер на 8080, доступен изнутри как `http://meeting-brief-mcp:8080/mcp`. Экспонирует:
- `meeting_brief(...)` — основной tool
- `meeting_brief_healthz()` — пинг

OpenClaw подключается через `config/openclaw.json → mcp.servers.meeting_brief`.

## Пример вызова

```bash
curl -s -X POST http://127.0.0.1:7799/brief \
  -H 'content-type: application/json' \
  -d '{
    "counterparty": "Иван Петров",
    "rawRequest": "сейчас встреча с подрядчиком по интеграции, дай статус"
  }' | jq .
```

Ответ:
```json
{
  "brief_md": "# Брифинг: Иван Петров\n...",
  "classified": {...},
  "gaps": [],
  "facts": {"context":[], "discussed":[], "ours":[], "theirs":[], "open":[], "blockers":[]},
  "evidence": {"rag":12, "gmail":4, "calendar":2, "drive":1},
  "ragAnswer": "..."
}
```

## Конфигурация (env)

| Переменная | Default | Описание |
|---|---|---|
| `PORT` | 7799 | HTTP-порт |
| `RAG_URL` | http://rag:7787 | URL RAG-сервиса |
| `GOGCLI_MCP_URL` | http://gogcli-mcp:8080/mcp | MCP-эндпоинт gogcli |
| `GMAIL_ACCOUNT` | — | Google-аккаунт по умолчанию (передаётся в `-a`). Без него gmail/calendar/drive скипаются. |
| `MOONSHOT_API_KEY` | — | Ключ Kimi |
| `MEETING_BRIEF_MODEL` | `kimi-k2-turbo-preview` | Модель для classify/reconcile/render |
| `DEFAULT_DAYS_BACK` | 60 | Окно поиска |
| `GATHER_TIMEOUT_MS` | 25000 | Таймаут на gather-ноду (fail-soft) |
| `LLM_TIMEOUT_MS` | 60000 | Таймаут на LLM-вызов |

## Разработка

```bash
pnpm install
pnpm typecheck
pnpm dev      # tsx watch
```

## Лицензия

Private.
