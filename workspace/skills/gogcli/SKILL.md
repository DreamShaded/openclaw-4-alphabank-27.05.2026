---
name: gogcli
description: Личный Google-аккаунт пользователя — Gmail (письма/почта/email/inbox), Calendar (события/встречи/расписание), Drive (файлы/документы), Docs/Sheets/Slides, Tasks (задачи), Contacts (контакты), Keep, Photos, YouTube, Meet, Chat, Forms. Используй вместо web_search для всего, что про личный Google пользователя.
metadata:
  openclaw:
    requires:
      mcp:
        - gogcli
---

# Personal Google Workspace через MCP-tool `google_workspace`

## Когда использовать (обязательно)

Любая фраза от пользователя, упоминающая:

- **Почта / письма / email / inbox / gmail** → `google_workspace`, область `gmail`
- **Календарь / события / встречи / расписание / calendar** → область `calendar`
- **Drive / файлы / документы (личные)** → область `drive`
- **Документ / docs** → `docs`, **таблицы / sheets** → `sheets`, **слайды / slides** → `slides`
- **Задачи / tasks** → `tasks`, **заметки / keep** → `keep`
- **Контакты / contacts / people** → `contacts` или `people`
- **YouTube** → `youtube`, **Photos / фото** → `photos`, **Meet** → `meet`, **Chat** → `chat`, **Forms** → `forms`

## Когда НЕ использовать

- `web_search` / `x_search` — для веба, новостей, документации. **Никогда** для личных писем/событий/файлов пользователя — у web_search нет доступа к его аккаунту.
- Если пользователь явно говорит «найди в интернете» / «погугли» — это web_search, а не gmail search.

## Tool

Один tool: **`google_workspace(args: string[])`** — выполняет `gog <args>` внутри изолированного контейнера с авторизованным аккаунтом. Флаги `--json --no-input` добавляются автоматически. Возвращает `{exit, stdout, stderr}` со stdout уже в JSON.

## Дисциплина (важно)

1. **Аккаунт.** Если пользователь не назвал явный аккаунт — добавь `-a <email>` со значением из `USER.md` (или спроси один раз).
2. **Подтверждение перед write/send/delete.** До команд из списка ниже — сформулируй ОДНОЙ строкой что собираешься сделать и жди явное «да»:
   - `gmail send`, `gmail draft send`
   - `calendar create`, `calendar delete`, `calendar update`
   - `drive rm`, `drive trash`, `drive move`, `drive upload` с overwrite
   - `tasks complete`, `tasks delete`
   - `docs/sheets/slides` любые write-операции
   - `auth remove`, `config set`, любой `--force`
3. **Сначала чтение, потом действие.** Перед изменением события/файла — прочитай его (`get`/`list --filter`), покажи пользователю что нашёл, потом действуй.
4. **Лимиты.** Для `list` ставь разумный `--limit` (5–20).
5. **Dry-run.** Для подозрительных операций — `--dry-run`.

## Частые рецепты

### Gmail (письма)

```
google_workspace(args=["gmail","list","--limit","5","-a","user@gmail.com"])
google_workspace(args=["gmail","search","from:boss after:2026/05/01","--limit","20","-a","user@gmail.com"])
google_workspace(args=["gmail","read","<message-id>","-a","user@gmail.com"])

# отправка — ТОЛЬКО после подтверждения:
google_workspace(args=["gmail","send","--to","x@y.com","--subject","...","--body","...","-a","user@gmail.com"])
```

### Calendar (события)

```
google_workspace(args=["calendar","events","--calendar","primary","--limit","10","-a","user@gmail.com"])

# создать — ТОЛЬКО после подтверждения:
google_workspace(args=["calendar","create","--calendar","primary","--summary","...","--start","2026-06-01T10:00","--end","2026-06-01T11:00","-a","user@gmail.com"])
```

### Drive / Docs

```
google_workspace(args=["drive","search","project notes","--limit","10","-a","user@gmail.com"])
google_workspace(args=["drive","download","<fileId>","-a","user@gmail.com"])
google_workspace(args=["docs","get","<docId>","-a","user@gmail.com"])
```

### Узнать какие команды есть

```
google_workspace(args=["--help"])
google_workspace(args=["gmail","--help"])
google_workspace(args=["calendar","events","--help"])
```

## Обработка ошибок

- `exit != 0` — посмотри `stderr`. Типичные причины: токен протух (попроси юзера сделать `auth add` заново), нет нужного scope (`auth update --services ...`), не тот аккаунт (передай `-a`).
- `stdout` всегда валидный JSON. Если нет — это баг, покажи весь output.
