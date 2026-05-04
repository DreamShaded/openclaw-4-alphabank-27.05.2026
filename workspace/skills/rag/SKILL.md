---
name: rag
description: Личный корпус заметок пользователя (markdown, daily/meeting/ADR на русском). Используй когда нужно найти что-то в его рабочих заметках — решения, договорённости, блокеры, кто что обещал, контекст по проектам. Hybrid retrieval BGE-M3 + cross-encoder rerank + entity graph + IRCoT через Kimi.
metadata:
  openclaw:
    requires:
      mcp:
        - rag
---

# Personal notes RAG через MCP-tools `rag_*`

## Когда использовать (обязательно)

Любая фраза от пользователя, где он ссылается на СВОИ заметки / рабочий контекст:

- «что я писал про X», «о чём была встреча Y», «кто обещал Z» → `rag_ask`
- «найди в заметках ...», «есть ли у меня запись о ...» → `rag_search`
- «какие проекты упоминались», «кто из команды чаще всего», «по каким темам встречи» → `rag_graph_stats` + потом `rag_ask`
- любые вопросы про конкретные даты, людей, решения, ADR'ы, блокеры — это RAG, не web_search

## Когда НЕ использовать

- `web_search` — для веба, документации, новостей. Не для личных заметок пользователя.
- `google_workspace` — для писем/календаря/Drive. Если пользователь явно говорит про Gmail/Calendar — это туда.
- Если RAG-стек не запущен (см. `rag_healthz`) — скажи об этом, а не выдумывай ответ.

## Tools

### `rag_ask(question, mode?, maxHops?, kPerHop?)` — **главный инструмент**

Decompose → multi-hop retrieval → reasoning → синтез ответа с цитатами `[имя_файла.md]`.

- `mode='deep'` (default) — IRCoT с графом, 8-15 сек, лучшее качество для multi-hop.
- `mode='fast'` — без графа, 1 хоп, 3-5 сек. Для простых single-hop вопросов когда важна скорость.
- `maxHops` — бюджет хопов (default 3).

Возвращает `{question, decomposition, hops, answer}`. Сам ответ — в `.answer`. Источники — в `.hops[].hits[].filePath`.

### `rag_search(query, k?, rerank?, filter?)`

Сырой retrieval без LLM — top-K чанков с score'ами. Используй когда хочешь сам решить что показать пользователю, или для debug.

`filter` — по frontmatter:
- `{project: "calendar-feature"}` — только заметки с этим проектом
- `{type: "meeting"}` — только встречи
- `{tag: "sprint-23"}` — по тегу

### `rag_graph_stats()`

Counts по типам сущностей (`person`, `project`, `tech`, `decision`, `event`, `commitment`, ...), top entities по mentions, распределение edge-relations. Полезно понять «что вообще есть в корпусе» перед уточняющим вопросом.

### `rag_healthz()`

Пинг зависимостей (qdrant + embeddings). Используй в начале сессии или если предыдущий вызов вернул 5xx.

## Дисциплина

1. **Сначала ask, потом search.** `rag_ask` уже умеет hybrid+rerank+graph под капотом. `rag_search` нужен только если ты НЕ хочешь LLM-синтез (например, отдать пользователю сырые ссылки).
2. **Цитируй источники.** Из ответа `rag_ask` всегда сохраняй `[имя_файла.md]` цитаты в своём ответе пользователю — пусть видит откуда.
3. **Не выдумывай если корпус молчит.** Если `rag_ask` сказал «информации недостаточно» — передай это пользователю, не фантазируй. Корпус мог просто не содержать ответа.
4. **Filter для precision.** Если пользователь говорит «среди встреч по calendar-feature» — добавь `filter: {project: 'calendar-feature'}` или `{type: 'meeting'}` в search.
5. **fast vs deep.** Простой single-hop («кто такой Игорь?») → `mode='fast'`. Multi-hop, «связать два факта», «перечисли всё» → `mode='deep'`.

## Частые рецепты

### Найти решение по теме

```
rag_ask({
  question: "Какое решение приняли по sparse-индексации в RAG?",
  mode: "deep"
})
```

### Кто и к какому сроку

```
rag_ask({
  question: "Кто обещал подготовить ADR по выбору sparse-стратегии и к какому сроку?",
  mode: "deep"
})
```

### Быстрый поиск файлов без LLM

```
rag_search({ query: "timezone bug", k: 10 })
```

### Только встречи по проекту

```
rag_search({
  query: "архитектура retrieval",
  k: 8,
  filter: { project: "integration-module", type: "meeting" }
})
```

### Обзор корпуса

```
rag_graph_stats()
```

Покажет сколько person/project/tech/decision/commitment сущностей, кого чаще всего упоминают, какие связи доминируют.

## Что НЕ умеет

- Не пишет в заметки (только чтение).
- Не знает про события после `updated_at` последнего ингеста (watcher pulls обычно раз в 5 мин).
- Не делает поиск по картинкам/PDF — только markdown.
- Не возвращает «прямую цитату» — выдержки в hits обрезаны до 600 символов; для полного текста читай файл через стандартные fs-tools.
