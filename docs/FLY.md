# Деплой на Fly.io

Fly.io подходит: приложение живёт одним Python-процессом, long polling работает без webhook, SQLite лежит на постоянном volume, HTTPS даётся автоматически.

## Сколько стоит

Актуально на декабрь 2026, проверяйте [прайс](https://fly.io/pricing/) и [Free plan](https://docs.fly.io/about/free-plan):

- **Free plan**: $1 кредита без карты (живёт 7 дней) или **$5 использования в месяц с картой**.
- `shared-cpu-1x · 256MB` — **$2.19/мес**;
- volume 1 GB — **$0.15/мес**;
- итого около **$2.34/мес**, укладывается в $5.
- Если выйти за $5, организация автоматически перейдёт на Pay As You Go и месяц будет billed целиком по обычным ставкам. Следите за Billing.

Без карты 24/7 не получится: $1 хватает только на неделю.

## Что уже в репозитории

- `Dockerfile` — Python 3.13 slim, только `app.py`, `excel_export.py` и `web/`.
- `fly.toml` — один Machine, без авто-стопа, health-check `/`, volume `pulse_data` в `/data`.
- Поддержка `FLY_APP_NAME`: если `WEBAPP_URL` не задан, адрес берётся как `https://<app>.fly.dev`.
- Поддержка `PULSE_USERS`: JSON с администраторами через секрет, без файла конфига.

## Первый деплой

```sh
brew install flyctl          # macOS
fly auth signup              # или fly auth login
```

1. Придумайте уникальное имя приложения и поправьте `app` в `fly.toml`:

```toml
app = "weekly-pulse-<ваш-суффикс>"
```

2. Создайте приложение и диск:

```sh
fly apps create weekly-pulse-<ваш-суффикс>
fly volumes create pulse_data --region ams --size 1
```

3. Секреты (JSON в одинарных кавычках):

```sh
fly secrets set \
  BOT_TOKEN="123456789:AA..." \
  PULSE_USERS='{"212724368":{"name":"Ne1epost","role":"admin","department":"Администратор"}}'
```

4. Деплой **одного** Machine (важно для long polling и SQLite):

```sh
fly deploy --ha=false
```

5. Проверка:

```sh
fly status
fly logs
curl -I https://weekly-pulse-<ваш-суффикс>.fly.dev/
```

6. В Telegram: снять webhook, если был, и открыть Mini App по адресу приложения.

## Обновление

```sh
git pull
fly deploy --ha=false
```

## Данные и бэкапы

- SQLite: `/data/pulse.sqlite3` на volume `pulse_data`.
- Volume переживает рестарты и деплои; Machine не должен масштабироваться больше одного.
- Снапшоты: `fly volumes snapshots list pulse_data`.
- Ручная копия: `fly ssh console -C "cp /data/pulse.sqlite3 /data/pulse-backup.sqlite3"`, затем скачать через `fly sftp get /data/pulse-backup.sqlite3 ./pulse-backup.sqlite3` (если команда недоступна в вашей версии flyctl — используйте снапшоты).

## Ограничения

- Один Machine: SQLite и long polling не любят несколько экземпляров.
- Free plan: 3 Machine, 5 GB на volume, 1 участник.
- Если нужен свой домен: `fly certs add pulse.example.com`, DNS, затем `fly secrets set WEBAPP_URL=https://pulse.example.com`.
- Health-check бьёт `/`; приложение отвечает 200.
