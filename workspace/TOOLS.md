# TOOLS

Сейчас в контейнер не примонтированы дополнительные скрипты-инструменты. Доступно только то, что есть в самом образе `ghcr.io/openclaw/openclaw`.

## Что есть из коробки

- Базовые утилиты Linux: `bash`, `sh`, `grep`, `find`, `sed`, `awk`, `curl`, `cat`, `ls`, `ps`.
- Node.js runtime (агент написан на Node).
- Доступ к файлам в `/home/node/.openclaw/workspace` (этот каталог).

## Чего нет (намеренно)

- Docker socket — агент НЕ может управлять контейнерами хоста.
- Доступ к коду проектов на хосте (`/var/www`, `/projects`).
- Логи Nginx, PostgreSQL, прочие host-уровневые ресурсы.
- Кастомные shell-скрипты (db-discover, health-check и т.п.).

## Как добавить инструменты

1. Положить скрипты в каталог `./tools/` на хосте.
2. Добавить в `docker-compose.yml`:
   ```yaml
   volumes:
     - ./tools:/tools:ro
   ```
3. Если нужен доступ к docker — добавить:
   ```yaml
   volumes:
     - /var/run/docker.sock:/var/run/docker.sock
   group_add:
     - "${DOCKER_GID}"
   ```
4. Описать новые инструменты здесь.
