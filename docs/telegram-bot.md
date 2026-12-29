# Telegram-бот: как развернуть

Отдельного сервиса у бота нет: это часть API blizu. Telegram присылает сообщения на адрес сайта (webhook), API отвечает. Поэтому «развернуть бота» значит создать его в BotFather, задать три переменные и один раз подключить webhook.

Сейчас на https://test.blizu.club работает [@RyadomMonBot](https://t.me/RyadomMonBot).

Что делает бот:

- вход на сайт через приложение Telegram и привязка Telegram к аккаунту;
- пересылка новых сообщений Blizu в Telegram и ответы из Telegram;
- команды `/chats` (список переписок), `/use_1` (выбрать переписку из списка), `/stop` (отключить выбор).

**У бота может быть только один webhook.** Для каждого сервера нужен свой бот. Если подключить @RyadomMonBot к другому серверу, на test.blizu.club он перестанет отвечать.

## Что нужно заранее

- Сайт уже открывается по `https://` с действующим сертификатом.
- Есть доступ к серверу и к файлу с переменными. На тестовом сервере это `/opt/blizu-test/.env.test`.

## 1. Создать бота в BotFather

1. Откройте [@BotFather](https://t.me/BotFather) и отправьте `/newbot`.
2. Укажите имя и username. Username должен заканчиваться на `bot`.
3. BotFather пришлёт токен. Это пароль от бота: не отправляйте его в чат и не добавляйте в Git.
4. Отправьте `/setdomain`, выберите бота и укажите домен сайта, например `test.blizu.club`. Без этого не работает вход по номеру телефона.
5. По желанию отправьте `/setcommands`, выберите бота и пришлите список для меню:

   ```text
   chats - список переписок
   stop - отключить выбранную переписку
   ```

Для уже существующего бота токен можно посмотреть там же: `/mybots` → бот → **API Token**.

## 2. Задать переменные

Секрет для webhook придумывать не нужно, создайте его командой:

```bash
openssl rand -hex 32
```

Впишите в файл с переменными, без кавычек и пробелов:

```dotenv
TELEGRAM_BOT_TOKEN=токен из BotFather
TELEGRAM_BOT_USERNAME=RyadomMonBot
TELEGRAM_WEBHOOK_SECRET=секрет из команды выше
```

| Переменная | Что это | Если не задать |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Токен из BotFather | Telegram на сайте выключен |
| `TELEGRAM_BOT_USERNAME` | Username бота без `@` | Telegram на сайте выключен |
| `TELEGRAM_WEBHOOK_SECRET` | По нему API узнаёт, что запрос пришёл от Telegram. Разрешены латинские буквы, цифры, `_` и `-`, до 256 символов | Бот не отвечает, входа через приложение нет |

Ещё проверьте `APP_ORIGIN`: это адрес сайта с `https://` и без `/` в конце. Из него бот собирает ссылку в кнопке входа.

Эти переменные передаёт в API `docker-compose.yml`. В `docker-compose.portainer.yml` их нет: для Portainer добавьте их в `environment` сервиса `api`.

## 3. Перезапустить API

Переменные читаются только при запуске. На тестовом сервере они применятся при следующем деплое. Чтобы не ждать деплоя, перезапустите API на той же версии:

```bash
cd /opt/blizu-test
IMAGE=$(docker inspect blizu-test-api-1 --format '{{.Config.Image}}')
export BLIZU_VERSION=${IMAGE##*:} BLIZU_IMAGE_PREFIX=${IMAGE%-api:*}
docker compose -p blizu-test --env-file .env.test up -d --no-deps --pull never api
```

Проверьте, что сайт видит бота:

```bash
curl -s https://test.blizu.club/api/auth/providers
```

В ответе должно быть `"telegram":true` и username вашего бота.

## 4. Подключить webhook

Делается один раз. Повторить нужно, если поменялись домен, секрет или токен. При запуске API сам webhook не подключает.

Выполните на сервере в `bash`. Функция `tg` берёт токен из файла, поэтому он не попадает в историю команд:

```bash
cd /opt/blizu-test
val() { sed -n "s/^$1=//p" .env.test | tr -d '\r'; }
tg() {
  local method=$1 p; shift
  {
    printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$(val TELEGRAM_BOT_TOKEN)" "$method"
    for p in "$@"; do printf 'data-urlencode = "%s"\n' "${p//\"/\\\"}"; done
  } | curl -sS -K -
  echo
}
```

1. Убедитесь, что токен от нужного бота. В ответе будет его username:

   ```bash
   tg getMe
   ```

2. Посмотрите, не подключён ли бот к другому серверу:

   ```bash
   tg getWebhookInfo
   ```

   Если в `url` чужой адрес, остановитесь и договоритесь с командой: следующая команда его заменит.

3. Подключите webhook:

   ```bash
   tg setWebhook "url=$(val APP_ORIGIN)/api/webhooks/telegram" "secret_token=$(val TELEGRAM_WEBHOOK_SECRET)" 'allowed_updates=["message"]'
   ```

   Ответ должен начинаться с `{"ok":true`.

## 5. Проверить

1. `tg getWebhookInfo`: в `url` адрес вашего сайта, нет `last_error_message`.
2. Чужие запросы отклоняются, команда должна показать `401`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://test.blizu.club/api/webhooks/telegram
   ```

3. Вход: на сайте выберите «Войти через приложение Telegram», в боте нажмите «Начать». Бот пришлёт кнопку «Войти в Blizu» и код.
4. Сообщения: в профиле нажмите «Подключить Telegram», затем «Начать» в боте. Бот ответит «Telegram подключён к Blizu».
5. Напишите этому пользователю с другого аккаунта. Сообщение придёт в Telegram. Ответьте на него в боте, ответ появится на сайте.

## Если не работает

| Что видно | Причина и что делать |
| --- | --- |
| На сайте нет входа через Telegram | Не заданы токен или username, либо API не перезапущен (шаги 2 и 3) |
| Есть вход по номеру, но нет входа через приложение | Не задан `TELEGRAM_WEBHOOK_SECRET` |
| При входе по номеру написано `Bot domain invalid` | В BotFather не указан домен: `/setdomain` |
| Бот молчит, в `getWebhookInfo` ошибка `401 Unauthorized` | Секрет в Telegram и в API разный. Перезапустите API и повторите шаг 4 |
| Бот молчит, а `url` пустой или чужой | Webhook не подключён или его забрал другой сервер. Повторите шаг 4 |
| Бот молчит в ответ на обычное сообщение или `/start` без ссылки | Так и задумано, если Telegram не подключён к аккаунту. Подключите его в профиле |
| `tg` отвечает `Unauthorized` или `Not Found` | Неверный токен |

Каждая команда и отправка видны в логах сайта: [logs.md](logs.md).

## Если токен попал в чужие руки

В BotFather отправьте `/revoke` и выберите бота, старый токен сразу перестанет работать. Впишите новый токен, создайте новый секрет и повторите шаги 3–5.

## Отключить бота

Выполните `tg deleteWebhook`, затем очистите три переменные и перезапустите API. Аккаунты и переписки останутся.
