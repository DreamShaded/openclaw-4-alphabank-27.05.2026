# task-scheduler

LangGraph-сервис планирования задачи под дедлайн. Разбивает задачу на подзадачи через Kimi, смотрит свободные слоты в Google Calendar пользователя (через gogcli MCP), учитывает рабочее окно, выходные и праздничные дни и (по подтверждению из Claude-skill) создаёт события.

## Архитектура

Планирование **асинхронное**: reasoning-модель считает до нескольких минут, а у MCP-клиента openclaw жёсткий ~60-секундный лимит на вызов тула. Поэтому `POST /plan` стартует фоновую задачу и сразу отдаёт `{ jobId, status: "running" }`, а результат забирается опросом `GET /plan/:jobId`.

```
POST /plan {rawRequest, deadlineIso?, category?, includeWeekends?, includeHolidays?, distribution?, workHoursStart?, workHoursEnd?}
  └─ → { jobId, status: "running" }   (фоновая задача)

GET /plan/:jobId
  └─ → { status: "running", elapsedMs }            пока считается
     → { status: "done", planMd, placed[], ... }   когда готово
     → { status: "error", error } | 404 not_found

фоновая задача = LangGraph StateGraph:
      ├─ intake               ← Kimi: title/category/deadline/complexity
      ├─ decompose            ← Kimi: подзадачи + estimateMinutes (+25% буфера автоматически)
      ├─ gather-busy          ┐
      ├─ gather-holidays      ┘  ← gogcli MCP → http://gogcli-mcp:8080/mcp
      ├─ schedule             ← чистая логика: slots + distribute (blocks|even)
      └─ render               ← markdown-таблица
```

Все ноды gather-* и decompose стартуют параллельно из intake, fan-in в schedule.

```
POST /commit {taskTitle, slots[], calendar?, account?}
  └─ для каждого слота: gogcli calendar create → возвращает {created[], errors[]}
```

## Запуск

```bash
cp .env.example .env
# заполнить MOONSHOT_API_KEY + GMAIL_ACCOUNT
docker compose up -d --build
curl -s http://127.0.0.1:7801/healthz
```

Сервис ходит к существующему compose-проекту openclaw через external network `openclaw-4-alphabank-27052026_default` (см. `docker-compose.yml` → `networks.openclaw`).

## MCP-обёртка

`./mcp/` — Streamable-HTTP сервер на 8080, доступен изнутри как `http://task-scheduler-mcp:8080/mcp`. Экспонирует:

- `plan_task(...)` — запустить расчёт плана, возвращает `{ jobId, status: "running" }` (без записи в календарь)
- `plan_result({ jobId })` — опросить задачу: `running` / `done` (+ план) / `error` / `not_found`
- `commit_plan(...)` — создать события по согласованному плану
- `plan_healthz()` — пинг

OpenClaw подключается через `config/openclaw.json → mcp.servers.task_scheduler`.

## Пример

```bash
# 1. старт задачи → jobId
JOB=$(curl -s -X POST http://127.0.0.1:7801/plan \
  -H 'content-type: application/json' \
  -d '{
    "rawRequest": "сделать редизайн лендинга — обновить hero, фичи и pricing",
    "category": "work",
    "includeWeekends": false,
    "distribution": "blocks"
  }' | jq -r .jobId)

# 2. опрос до готовности (reasoning-модель — до нескольких минут)
until curl -s http://127.0.0.1:7801/plan/$JOB | jq -e '.status != "running"' >/dev/null; do sleep 5; done
curl -s http://127.0.0.1:7801/plan/$JOB | jq .
```

Ответ `GET /plan/:jobId` при `done` (схема):
```json
{
  "status": "done",
  "jobId": "...",
  "planMd": "# План: ...",
  "classified": { "title": "...", "category": "work", ... },
  "deadlineIso": "2026-06-04T...",
  "subtasks": [ { "id":"t1","title":"...","estimateMinutes":120 }, ... ],
  "placed":   [ { "subtaskId":"t1","title":"...","startIso":"...","endIso":"..." }, ... ],
  "unplaced": [],
  "gaps":     [],
  "evidence": { "busy": 12, "holidays": 4 }
}
```

Затем (после подтверждения пользователем в Claude):

```bash
curl -s -X POST http://127.0.0.1:7801/commit \
  -H 'content-type: application/json' \
  -d '{
    "taskTitle": "Редизайн лендинга",
    "slots": [ ...placed... ]
  }' | jq .
```

## Праздники

Используется стандартный публичный календарь Google «Праздники в России»:
```
ru.russian#holiday@group.v.calendar.google.com
```
Календарь должен быть подписан в Google Calendar пользователя — иначе `gather-holidays` вернёт `holidays_unavailable` в `gaps`, и фильтр праздников будет отключён.

Подписаться можно через https://calendar.google.com/calendar/u/0/r/settings/addcalendar → «Интересные календари» → Россия.

## Конфигурация (env)

| Переменная | Default | Описание |
|---|---|---|
| `PORT` | 7801 | HTTP-порт сервиса |
| `GOGCLI_MCP_URL` | http://gogcli-mcp:8080/mcp | MCP-эндпоинт gogcli |
| `GMAIL_ACCOUNT` | — | Google-аккаунт по умолчанию (-a) |
| `HOLIDAYS_CALENDAR_ID` | ru.russian#holiday@... | ID календаря праздников |
| `WORK_HOURS_START` / `WORK_HOURS_END` | 09:00 / 18:00 | Рабочее окно для category=work |
| `PERSONAL_HOURS_START` / `PERSONAL_HOURS_END` | 09:00 / 23:00 | Окно для category=personal (последний блок завершается к 23:00) |
| `SLOT_MINUTES` | 30 | Гранулярность слота |
| `ESTIMATE_BUFFER` | 0.25 | +25% буфер к LLM-оценке |
| `DEFAULT_HORIZON_DAYS` | 14 | Если дедлайн не известен |
| `USER_TIMEZONE` | Europe/Moscow | IANA tz для слотов и событий |
| `MOONSHOT_API_KEY` | — | Ключ Kimi |
| `TASK_SCHEDULER_MODEL` | kimi-k2.6 | Модель Kimi (валидно на api.moonshot.ai: `kimi-k2.6`, `kimi-k2.5`) |

## Разработка

```bash
pnpm install
pnpm typecheck
pnpm dev   # tsx watch
```

## Лицензия

Private.
