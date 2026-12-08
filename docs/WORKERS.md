# Cloudflare Workers: спайк

Первый этап переноса «Пульса недели» с Python/SQLite на Cloudflare. Сделан рабочий каркас, а не полный паритет.

## Что уже работает

- Worker отдаёт статику из `web/` и `/health`.
- `POST /tg` — Telegram webhook с проверкой `X-Telegram-Bot-Api-Secret-Token`.
- `GET /setup?key=...` — устанавливает webhook.
- `GET /api/state` — проверка `initData` через Web Crypto, D1, пользователь, роль администратора из `ADMIN_IDS`.
- `POST /api/register` — имя, отдел, запрашиваемая роль.
- `/start` и `/myid` в боте; `/start` присылает кнопки разделов и ставит постоянную кнопку WebApp.
- Deep links `?s=report|pilots|tasks|dashboard|subscribe`.
- D1-схема всех таблиц уже лежит в `worker/schema.sql`.

## Чего пока нет

Записи, комментарии, отчёты 3+3, черновики, роли/подтверждение, cron-напоминания, календарь и Excel. Это следующие этапы; текущий спайк нужен, чтобы проверить авторизацию, D1, webhook и раздачу Mini App на реальном аккаунте.

## Локально

```sh
npm install
npx wrangler d1 execute weekly-pulse-db --local --file=worker/schema.sql
printf 'BOT_TOKEN=123:test\nSETUP_KEY=dev\n' > .dev.vars
npm run worker:dev
npm run worker:test
```

Проверка: `http://127.0.0.1:8787/health`.

## Деплой

1. В `wrangler.toml` поправьте `name` (уникальное имя Worker) и `database_id`.

```sh
npx wrangler login
npx wrangler d1 create weekly-pulse-db
# скопируйте database_id в wrangler.toml
npx wrangler d1 execute weekly-pulse-db --remote --file=worker/schema.sql
npx wrangler secret put BOT_TOKEN --config ./wrangler.toml
npx wrangler secret put SETUP_KEY --config ./wrangler.toml
npx wrangler deploy --config ./wrangler.toml
```

2. Установите webhook:

```sh
curl "https://<worker>.<subdomain>.workers.dev/setup?key=<SETUP_KEY>"
```

3. Проверьте:

```sh
curl https://<worker>.<subdomain>.workers.dev/health
```

4. Откройте Mini App по адресу Worker. Ваш ID `212724368` уже в `ADMIN_IDS`; роль администратора выдастся при первом запросе.

## Следующие этапы

1. Записи: CRUD, история, архив, комментарии.
2. Отчёты 3+3: черновики, сдача, проверка недели.
3. Пользователи: заявки, подтверждение ролей, срок отчётности.
4. Cron: напоминания по задачам и отчётам, уведомления.
5. Календарь `.ics` и Excel-экспорт.
6. Паритетные тесты и миграция данных из SQLite.

## Важно

- `worker/schema.sql` — общая схема; при изменении Python-схемы её нужно синхронизировать.
- Один Worker и одна D1; long polling больше нет, только webhook.
- `SETUP_KEY` — отдельный секрет, не равен токену бота.
- `BOT_USERNAME` в конфиге пока не используется; можно заполнить позже.

## Доступность в РФ

`*.workers.dev` в России нестабилен: с части сетей TLS-соединение зависает, хотя `dash.cloudflare.com` и `api.cloudflare.com` открываются. Проверка через check-host с российских узлов дала 200 на 3 из 5 узлов; с Mac в этой сети — таймаут.

Для продакшена нужен **свой домен** на Cloudflare:
1. Добавьте домен в Cloudflare (или купите `.ru`).
2. Workers → weekly-pulse → Settings → Domains & Routes → Add custom domain.
3. `https://pulse.example.ru` будет открываться без зависимости от `workers.dev`.

До этого спайк доступен не у всех операторов. Бот при этом может принимать webhook (Telegram ходит на Cloudflare), но Mini App у пользователя не откроется.

## Текущий деплой

- Worker: `weekly-pulse`, URL `https://weekly-pulse.<subdomain>.workers.dev`.
- D1: `weekly-pulse-db`, 14 таблиц.
- `SETUP_KEY` задан.
- `BOT_TOKEN` пока не задан — без него `/api/state` отвечает 401, `/setup` не поставит webhook.

После `wrangler secret put BOT_TOKEN` вызовите:

```sh
curl "https://weekly-pulse.<subdomain>.workers.dev/setup?key=<SETUP_KEY>"
```

Мини-приложение: `https://weekly-pulse.<subdomain>.workers.dev/`.
