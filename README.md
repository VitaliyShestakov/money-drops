# Money Drops

## Требования

Node.js 22+, npm, Docker с Compose v2, Chrome 116+, `zip` для сборки.

## Dev setup

```sh
npm --prefix backend ci
npm run dev:setup
```

`dev:setup` подготавливает `env/.env.development` и генерирует `POSTGRES_PASSWORD` и `ADMIN_TOKEN`, если они ещё не заданы. Шаблон лежит в [env/.env.development.example](env/.env.development.example).

Для авторизации через Telegram заполните `TELEGRAM_BOT_USERNAME` и `TELEGRAM_BOT_TOKEN` и назначьте бота админом обязательных каналов. Для одного канала задайте `TELEGRAM_CHANNEL_ID` и `TELEGRAM_CHANNEL_URL`. Для нескольких задайте `TELEGRAM_REQUIRED_CHANNELS` как JSON-массив. Этот список имеет приоритет над одиночной настройкой. Для приватного канала укажите числовой ID и invite link.

```dotenv
TELEGRAM_REQUIRED_CHANNELS='[{"id":"@example_channel","url":"https://t.me/example_channel"},{"id":-1001234567890,"url":"https://t.me/+example_invite"}]'
```

```sh
npm run dev:up
npm run package:dev
```

- Healthcheck — `http://127.0.0.1:3000/health`
- Админка — `http://127.0.0.1:3000/admin`, вход по `ADMIN_TOKEN`
- PostgreSQL — `127.0.0.1:5434`
- Расширение — `chrome://extensions` → «Режим разработчика» → «Загрузить распакованное расширение» → `release/dev/`
- Локальный preview Mini App — в админке выберите пользователя и нажмите «Открыть Mini App»

После правок backend или env выполните `npm run dev:up`. После правок расширения пересоберите пакет, перезагрузите расширение и обновите вкладку Twitch.

## Prod setup

1. Выполните `npm run prod:setup`. Настройте `env/.env.production` по [шаблону](env/.env.production.example). Укажите публичный HTTPS-origin в `API_PUBLIC_URL`, отдельные prod-бот и токен, а также обязательные каналы. Используйте отдельные `POSTGRES_PASSWORD` и `ADMIN_TOKEN`.
2. Выполните `npm run package:prod`. Загрузите `release/prod/` через `chrome://extensions` и добавьте `chrome-extension://<id>` установленной prod-сборки в `ALLOWED_ORIGINS`.
3. Настройте HTTPS reverse proxy на `127.0.0.1:3001` по [примеру Caddyfile](deploy/Caddyfile.example). Для запуска Mini App внутри Telegram задайте `MINIAPP_PUBLIC_URL` полным HTTPS-адресом, например `https://api.example.com/miniapp/`.
4. Проверьте конфиг и поднимите стек.

   ```sh
   npm run prod:config
   npm run prod:up
   ```

Архивы сборок лежат в `release/money-drops-dev.zip` и `release/money-drops-prod.zip`. Env-файлы с секретами храните локально.

## Команды стека

| Операция | Dev | Prod |
| --- | --- | --- |
| Валидация конфига | `npm run dev:config` | `npm run prod:config` |
| Статус | `npm run dev:status` | `npm run prod:status` |
| Логи | `npm run dev:logs` | `npm run prod:logs` |
| Остановка с сохранением volume | `npm run dev:down` | `npm run prod:down` |

## Проверки

```sh
npm test
npm run test:backend
npm run test:integration
npm run test:dev-browser
npm run test:prod-browser
npm run test:browser
```

Интеграционные тесты и `test:dev-browser` / `test:prod-browser` используют `DATABASE_URL` из dev env. Перед запуском поднимите dev PostgreSQL.

Для browser suite запустите отдельный Chrome с `--user-data-dir=<test-profile>`, `--remote-debugging-port=9237` и `--enable-unsafe-extension-debugging`. Если CDP слушает на другом адресе, задайте `MONEY_DROPS_DEBUG_URL`. Для `test:browser` запустите `npm run dev`. При необходимости переопределите стандартный адрес preview `http://127.0.0.1:8012` через `MONEY_DROPS_URL`.
