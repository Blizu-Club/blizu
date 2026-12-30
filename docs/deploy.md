# Как развернуть blizu

На сервере работают два контура. Это два стека в Portainer из одного репозитория и одного `docker-compose.yml`.

| | Тест | Продакшн |
| --- | --- | --- |
| Стек в Portainer | `blizu-test` | `blizu-prod` |
| Ветка | `test` | `main` |
| `CONTOUR` | `test` | `prod` |
| Адрес | `test.blizu.club` | `blizu.club` |
| Контейнер для NPMplus | `blizu-test-web`, порт `8080` | `blizu-prod-web`, порт `8080` |
| Том с данными | `blizu_club_test_data` | `blizu_club_prod_data` |
| Telegram-бот | тестовый | свой, отдельный |

Одного бота на два контура подключить нельзя: Telegram отправляет сообщения только на один адрес webhook. Как создать и подключить бота: [telegram-bot.md](telegram-bot.md).

## Первый запуск

1. Portainer → **Stacks** → **Add stack** → **Repository**.
2. Имя стека и ветку взять из таблицы, репозиторий `https://github.com/Blizu-Club/blizu`, файл `docker-compose.yml`.
3. В **Environment variables** задать `CONTOUR`, `APP_ORIGIN` (адрес с `https://`, без `/` в конце), `ADMIN_EMAIL` и `ADMIN_PASSWORD` (от 12 символов). Без них стек не запустится. Остальные переменные описаны в [environment.md](environment.md).
4. **Access control** → **Restricted**, затем **Deploy the stack**.
5. NPMplus → **Hosts** → **Proxy Hosts** → **Add Proxy Host**: домен, `http`, имя контейнера и порт из таблицы. На вкладке **TLS** выбрать сертификат `*.blizu.club` и включить **Force HTTPS**. Websockets оставить включёнными.

`/api` отдельно настраивать не нужно, его направляет контейнер `web`.

## Обновление

Влить изменения в ветку контура, затем в стеке нажать **Pull and redeploy**. Образы соберутся заново, данные останутся в томе.

## Данные

В томе лежат `blizu.sqlite`, журнал `logs.sqlite` и папка `uploads`. При обновлении и пересоздании контейнеров том сохраняется. При удалении стека том удалять нельзя, если данные ещё нужны.

Чтобы перенести данные с другого сервера, нужно остановить контейнер `api` на обоих серверах, положить файлы в том и проверить, что их владелец — `node` (1000), а старых `*.sqlite-wal` и `*.sqlite-shm` рядом нет. После этого контейнер можно запускать.
