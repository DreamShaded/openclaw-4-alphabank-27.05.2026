# RAG service — настройка моделей Moonshot/Kimi

Hybrid RAG над личными заметками. Состоит из двух LLM-точек использования с разными требованиями к качеству и стоимости:

| ENV                | Где используется                              | Объём вызовов            | Что важно                     |
|--------------------|-----------------------------------------------|--------------------------|-------------------------------|
| `LLM_MODEL`        | `/ask`: decompose, REASON, synthesize         | 1-4 вызова на вопрос     | Качество + reasoning           |
| `GRAPH_LLM_MODEL`  | entity extraction при индексации              | 1 вызов на чанк (кэш-once)| Стабильный JSON + low cost   |

Дефолты в коде: `LLM_MODEL=kimi-k2.6`, `GRAPH_LLM_MODEL=kimi-k2-turbo`. Последний у нас не открыт — обязательно перебивай (см. ниже).

## Доступные модели Moonshot

(на момент составления — `GET /v1/models` твоего аккаунта)

| Model ID                                | Контекст | Reasoning | Vision/Video | Когда использовать                                                                 |
|-----------------------------------------|---------:|-----------|--------------|-----------------------------------------------------------------------------------|
| **`kimi-k2.6`**                         |  262 144 | ✅        | image+video  | Default для `LLM_MODEL`. Синтез финальных ответов, multi-hop reasoning, IRCoT.   |
| **`kimi-k2.5`**                         |  262 144 | ✅        | image+video  | Альтернатива k2.6 если она перегружена. Дешевле на ~30%, качество чуть ниже.     |
| **`moonshot-v1-auto`**                  |  131 072 | ❌        | text         | Авто-роутер: Moonshot сам выбирает 8k/32k/128k по входу. Удобно если разнобой.   |
| **`moonshot-v1-128k`**                  |  131 072 | ❌        | text         | Длинные документы (>32k токенов входа). Для нашего use case почти не нужна.      |
| **`moonshot-v1-32k`**                   |   32 768 | ❌        | text         | Средние документы. Хорошая «золотая середина» для extraction с длинными чанками.|
| **`moonshot-v1-8k`** ⭐                  |    8 192 | ❌        | text         | Рекомендация для `GRAPH_LLM_MODEL`. Самая дешёвая, JSON-extraction идеален.      |
| `moonshot-v1-*-vision-preview` (8/32/128k) | —     | ❌        | image        | Понимание картинок. В RAG не используем — заметки markdown.                       |

⭐ — то, что мы используем сейчас.

### Цены (на 2026-05 — сверяй с dashboard)

| Модель             | Input $/MTok | Output $/MTok | Note                  |
|--------------------|-------------:|--------------:|-----------------------|
| kimi-k2.6          |        0.95  |          4.00 | cache hit ~$0.16      |
| kimi-k2.5          |        0.60  |          3.00 | cache hit ~$0.10      |
| moonshot-v1-128k   |        ~0.60 |         ~0.60 | sym pricing typical   |
| moonshot-v1-32k    |        ~0.24 |         ~0.24 |                       |
| moonshot-v1-8k     |        ~0.12 |         ~0.12 | **~50× дешевле k2.6** |
| moonshot-v1-auto   |     по факт. модели  | то же       | роутится в 8k/32k/128k|

## Reasoning / thinking nuances

**Модели с `supports_reasoning: true` (k2.5, k2.6)** возвращают и `content`, и (опционально) chain-of-thought. У них есть подводные камни:

1. **`temperature` иногда фиксирована.** Некоторые reasoning-режимы принимают только `temperature=1`. Если API вернул `400: invalid temperature: only 1 is allowed for this model` — наш `llm.ts` уже автоматически отказывается передавать `temperature` для моделей с `thinking` в имени. На K2.5/K2.6 в non-thinking режиме `temperature=0.2-0.3` работает нормально.
2. **Latency выше.** Thinking-режим может удвоить время ответа из-за невидимых reasoning-токенов.
3. **`response_format: { type: "json_object" }`** работает у K2 серии, но reasoning-модели иногда возвращают JSON, обёрнутый в markdown — у нас в `chatJSON` уже есть fallback на extraction `{...}` из строки.

**`moonshot-v1-*` (без reasoning)** — обычные chat completions. Принимают любую `temperature ∈ [0, 1]`. JSON mode работает чисто. Идеальны для structured extraction.

## Tuning knobs (rag/.env)

```bash
# Главный синтез — флагман для качества ответов /ask
LLM_MODEL=kimi-k2.6

# Entity extraction — дешёвая для индексации
GRAPH_LLM_MODEL=moonshot-v1-8k

# Rate-limit на Moonshot (token-bucket в нашем llm.ts; см. metrics rag_llm_retries_total)
LLM_RPM=60                # запросов в минуту
LLM_MAX_RETRIES=4         # 429/5xx retry с экспоненциальным backoff
LLM_BACKOFF_BASE_MS=500   # базовая задержка между попытками

# Эмбеддинги (стек локальный, не Moonshot)
EMBEDDING_MODEL=BAAI/bge-m3

# Прочее
SLOW_QUERY_THRESHOLD_MS=20000   # /ask дольше этого — лог в data/slow-queries/
GRAPH_FUSION_WEIGHT=0.3         # вес графа в гео-средней фьюжне retrieve
GRAPH_INGEST_CONCURRENCY=4      # параллельность extractor-вызовов
PPR_MAX_NODES=10000             # граница expand'а в PPR
```

## Что выбрать под какой сценарий

### Если хочется максимальной экономии (`indexing-heavy`, тысячи заметок)

```bash
LLM_MODEL=kimi-k2.5             # синтез — k2.5 на 30% дешевле k2.6, разница в качестве маленькая
GRAPH_LLM_MODEL=moonshot-v1-8k  # extraction — дешевизна
GRAPH_FUSION_WEIGHT=0.3
```

### Если хочется максимального качества (`ask-heavy`, мало индексации)

```bash
LLM_MODEL=kimi-k2.6                # синтез — флагман
GRAPH_LLM_MODEL=moonshot-v1-32k    # extraction — больше контекста = меньше parsing errors
```

### Если корпус разнородный по длине заметок

```bash
GRAPH_LLM_MODEL=moonshot-v1-auto   # сам выберет 8k/32k/128k
```

### Reasoning-mode для multi-hop

K2.5/K2.6 умеют thinking. У нас сейчас оно не активировано явно (нет флага в запросе) — модели сами решают. Если хочется явно — добавляй `enable_thinking: true` в `body` в `llm.ts` (в API Moonshot этот флаг опционален для reasoning-моделей).

## Известные подводные камни

1. **JSON parsing errors на дешёвых моделях.** `moonshot-v1-8k` периодически выдаёт обрезанный JSON при сложных заметках — extractor ловит `SyntaxError`, чанк пропускается. В логах: `entity extraction failed, skipping chunk`. Если процент дропов >10% — уходи на `moonshot-v1-32k`.

2. **404 «not found or permission denied».** Не все модели из глобального каталога Kimi открыты в твоём аккаунте. `kimi-k2-0905-preview`, `kimi-k2-turbo-preview` могут быть закрыты — проверяй `curl https://api.moonshot.ai/v1/models -H "Authorization: Bearer $MOONSHOT_API_KEY"`.

3. **Rate limit (RPM).** При параллельном reindex'е (4 worker'а × extraction call) легко упереться. Token-bucket в `llm.ts` (env `LLM_RPM`) защищает, но в логах будет лог-вотерфол `llm retriable error, backing off`. Это нормально.

4. **`kimi-k2-turbo` / `kimi-k2-0905-preview`** в глобальном каталоге Kimi не означает доступности в Moonshot API — это разные платформы (Kimi через `platform.kimi.ai` vs Moonshot через `api.moonshot.ai`). Мы ходим в Moonshot.

5. **Context overflow в синтезе.** `contextCharBudget` в `/ask` (~16K токенов по дефолту) гарантирует что в синтез не уйдёт больше токенов, чем модель может прожевать. Если меняешь на `moonshot-v1-8k` для синтеза — урежь его до `contextCharBudget: 24000` (~6K токенов с запасом).

## Smoke checks

```bash
# Какие модели открыты у тебя
curl -s https://api.moonshot.ai/v1/models \
  -H "Authorization: Bearer $MOONSHOT_API_KEY" | jq '.data[].id'

# Метрики использования
curl -s http://127.0.0.1:7787/metrics | grep -E 'rag_llm_(calls|tokens|retries)'

# Slow-query логи
ls -lt data/slow-queries/ | head
```

---

# Подключение реального корпуса заметок

По умолчанию compose монтирует `../demo/notes` (97 синтетических заметок для тестов). Переключение на твои настоящие заметки.

## Один корень

В `rag/.env`:

```bash
RAG_HOST_NOTE_DIRS=/home/r/Notes   # путь на ХОСТЕ
RAG_NOTE_DIRS=/data/notes          # тот же путь ВНУТРИ контейнера
```

`docker-compose.yml` уже использует эти переменные:

```yaml
volumes:
  - ${RAG_HOST_NOTE_DIRS:-../demo/notes}:/data/notes:ro
```

Применяешь:

```bash
docker compose up -d --force-recreate rag
docker compose logs -f rag | grep -E 'reconcile|indexed'
# жди "initial index complete"
```

## Несколько корней (работа + личное)

Compose мапит ОДНУ строку. Для нескольких — правишь руками:

```yaml
# rag/docker-compose.yml, секция rag:
volumes:
  - ./data:/app/data
  - ${RAG_HOST_NOTE_DIRS_WORK:-../demo/notes}:/data/notes/work:ro
  - ${RAG_HOST_NOTE_DIRS_PERSONAL}:/data/notes/personal:ro
```

```bash
# rag/.env
RAG_NOTE_DIRS=/data/notes/work:/data/notes/personal   # colon-separated
RAG_HOST_NOTE_DIRS_WORK=/home/r/work/notes
RAG_HOST_NOTE_DIRS_PERSONAL=/home/r/personal/notes
```

## Реактивность — что и когда триггерится

Когда RAG уже запущен, на стороне ФС:

| Событие на хосте                        | Что делает RAG                                                |
|------------------------------------------|--------------------------------------------------------------|
| Создание `*.md`                          | chokidar → `indexFile()` → chunks + embeddings + qdrant + extractor |
| Изменение `*.md` (mtime)                 | то же, stale chunks удаляются, новые ингестятся              |
| Удаление `*.md`                          | chokidar → `removeFile()` → удаление из qdrant + graph        |
| `mv old.md new.md`                       | детектится как delete + add                                  |
| Файл не `*.md`                           | игнорится                                                    |
| Новая поддиректория                      | chokidar её добавляет в watch                                |
| Файл создан до старта watcher            | подхватится по periodic reconcile (раз в `RAG_POLL_INTERVAL_MS`, дефолт 5 мин) |
| Изменение мимо chokidar (rsync/git pull) | то же — periodic reconcile сравнит mtime, переиндексирует    |

Состояние хранится в `rag/data/index-state.json` (mtime + chunk_ids). Сравнение mtime защищает от лишних reindex'ов и Kimi-вызовов.

## Runtime управление источниками без рестарта

HTTP API:

```bash
# Список текущих source-корней
curl http://127.0.0.1:7787/sources | jq

# Добавить (путь должен быть видим внутри контейнера — т.е. уже примонтирован)
curl -X POST http://127.0.0.1:7787/sources \
  -H 'content-type: application/json' \
  -d '{"path":"/data/notes/new-folder"}'

# Удалить (вычистит и qdrant и graph)
curl -X DELETE http://127.0.0.1:7787/sources \
  -H 'content-type: application/json' \
  -d '{"path":"/data/notes/new-folder"}'
```

Для **новых корней с хоста** (не уже примонтированных) — правка `docker-compose.yml` + `up -d --force-recreate` обязательны.

## Полный reindex

Если изменил что-то глобально (модель эмбеддингов, размер чанка, отключённый кусок логики):

```bash
curl -X POST http://127.0.0.1:7787/reindex
```

Идёт по всем source-корням, перечитывает каждый файл независимо от mtime, перельёт в qdrant. **Дорого** — все Kimi extraction-вызовы прогоняются заново (но `extractions_cache` по chunk_id спасает если контент не менялся).

## Проверочный чек-лист после переключения

```bash
# 1. Watcher видит твою папку
docker compose logs rag | grep watcher

# 2. Файлы дошли
curl -s http://127.0.0.1:7787/graph/stats | jq '.totals'
# entities должны быть > 0

# 3. Сколько потрачено на extraction
curl -s http://127.0.0.1:7787/metrics | grep llm_tokens_total

# 4. Real-world поиск
curl -s -X POST http://127.0.0.1:7787/search \
  -H 'content-type: application/json' \
  -d '{"q":"какой-то реальный термин","k":5}' \
  | jq '.hits[].payload.filePath'
```

## Подводные камни

1. **Bind-mount read-only** (`:ro`). RAG не пишет в твои заметки. Безопасно. Не меняй на `:rw`.

2. **Симлинки** chokidar по умолчанию **не** следует внутрь symlinks. Если `~/Notes` — это симлинк на `~/Sync/Notes`, маунти оригинальный путь (`readlink -f`).

3. **Скрытые папки** (`.foo/`) пропускаются жёстко в коде (`indexer.ts:listMarkdownFiles`). Если у тебя `.private/` — нужно править код.

4. **Только `*.md`**. Расширения вроде `.markdown`, `.txt` игнорятся. Правка регекспа в `indexer.ts` если нужно расширить.

5. **Стоимость первого ингеста**. 5000 заметок × ~3 чанка ≈ 15K вызовов `GRAPH_LLM_MODEL`. На `moonshot-v1-8k` это ~$1-3. Embeddings локальные, бесплатные. Можно отключить граф для пробного прогона: `GRAPH_ENABLED=0` в `.env`.

6. **Сетевые ФС (NFS, Samba, sshfs)**. inotify через них работает плохо/никак. Положись на periodic reconcile: `RAG_POLL_INTERVAL_MS=60000` (раз в минуту) или меньше.

7. **Смена `EMBEDDING_MODEL` с другой размерностью** — qdrant collection несовместим. Сначала:
   ```bash
   docker run --rm --network rag_default curlimages/curl:8.10.1 \
     -sf -X DELETE http://qdrant:6333/collections/notes
   ```
   потом `POST /reindex`.

## TL;DR

1. `RAG_HOST_NOTE_DIRS=/path/to/your/notes` в `rag/.env`
2. `docker compose up -d --force-recreate rag`
3. `docker compose logs -f rag` пока не увидишь `initial index complete`
4. Дальше watcher всё делает сам.

---

# Web-панель

Локальный UI для управления сервисом без curl'а: **http://127.0.0.1:7787/ui/** (корень `/` редиректит туда же).

Серверится из `rag/public/index.html` через `@fastify/static`. Один HTML-файл, vanilla JS, никаких build-step'ов — править прямо в браузере и `F5`.

## Что есть

| Секция         | Что делает                                                                     | Какой endpoint дёргает    |
|----------------|--------------------------------------------------------------------------------|----------------------------|
| **Ask**        | Вопрос + `mode` (fast/deep) + `kPerHop`. Лайв-стрим событий IRCoT, финальный ответ снизу. Кнопка Stop отменяет. | `POST /ask/stream` (SSE)   |
| **Статус**     | Pill ok/degraded + per-dep latency. Auto-refresh 30с.                          | `GET /healthz`             |
| **Граф**       | Counts entities/aliases/edges/chunkLinks. В `<details>` — top entities + edge rels с весами. | `GET /graph/stats`         |
| **Sources**    | Список текущих source-корней, добавить/удалить (с confirm на удаление).         | `GET/POST/DELETE /sources` |
| **Reindex**    | Кнопка с confirm. После — `scanned=N indexed=N` + elapsed.                      | `POST /reindex`            |
| **Метрики**    | Выжимка из `/metrics`: LLM calls/tokens/retries, ask latency, slow queries. Auto-refresh 10с. | `GET /metrics`             |

## Подводные

- **Auth нет.** Сервис слушает только `127.0.0.1:7787` (loopback), наружу не торчит. Если будешь экспозить на LAN — обязательно навешивать Bearer-токен в `server.ts` (Phase 6 plan-item «Auth»).
- **CORS открыт** (`origin: true`) — можно подключаться из браузера на любом порту.
- **Dark-only**. Все CSS-переменные в одном `<style>` блоке в начале `public/index.html` — если хочешь light, меняй там.
- **Add source через UI** работает только для **уже примонтированных** путей. Новые корни с хоста → правка `docker-compose.yml` + `up -d --force-recreate` обязательны.

## Тюнинг

Файл один — `rag/public/index.html`. Менять можно вживую без пересборки контейнера, если `rag/public` тебе bind-mount'нут (для dev — добавь в `docker-compose.yml`):

```yaml
rag:
  volumes:
    - ./public:/app/public:ro   # dev: hot-reload UI без rebuild
```

В production `public/` копируется в образ через `Dockerfile`, см. `COPY public ./public`.
