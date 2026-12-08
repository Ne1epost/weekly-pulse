# Деплой «Пульса недели»

Приложение — один Python-процесс: HTTP-сервер Mini App, long polling бота и планировщик напоминаний. Ему нужны Python 3.11+, публичный HTTPS-адрес и токен бота.

## Быстрый тестовый стенд

```sh
cd weekly-pulse
./deploy.sh
```

Скрипт:

1. проверяет Python 3.11+ и `cloudflared`;
2. создаёт `config.local.json` и спрашивает Telegram ID администратора;
3. просит токен бота (ввод скрыт);
4. поднимает Cloudflare quick tunnel на `127.0.0.1:8080`;
5. запускает приложение и печатает адрес.

Остановка — `Ctrl+C`; туннель закроется вместе с процессом.

Если адрес уже есть:

```sh
WEBAPP_URL="https://pulse.example.com" BOT_TOKEN="..." ./deploy.sh
```

Проверка окружения без запуска:

```sh
./deploy.sh --check
```

На Windows удобнее запускать вручную: `python app.py` с переменными окружения `WEBAPP_URL` и `BOT_TOKEN`, а туннель — отдельным процессом `cloudflared tunnel --url http://127.0.0.1:8080`.

## Telegram

1. `@BotFather` → `/newbot` → токен.
2. Свой ID: `@userinfobot`, затем впишите его в `config.local.json` с ролью `admin`.
3. Если у бота был webhook — снимите его, иначе long polling не получит сообщения:

```sh
curl "https://api.telegram.org/bot$BOT_TOKEN/deleteWebhook"
```

4. Запустите приложение, откройте бота, `/start`, кнопка «Открыть Пульс недели».
5. Один процесс на токен. Второй экземпляр начнёт «съедать» апдейты.

## Постоянный адрес

Quick tunnel меняет адрес при каждом перезапуске. Для стабильного стенда — именованный Cloudflare Tunnel:

```sh
cloudflared tunnel login
cloudflared tunnel create pulse
cloudflared tunnel route dns pulse pulse.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: pulse
credentials-file: /Users/you/.cloudflared/<UUID>.json

ingress:
  - hostname: pulse.example.com
    service: http://127.0.0.1:8080
  - service: http_status:404
```

Запуск: `cloudflared tunnel run pulse`, приложение — с `WEBAPP_URL=https://pulse.example.com`.

## VPS: systemd + Caddy

Схема: приложение на `127.0.0.1:8080`, Caddy выдаёт HTTPS и проксирует.

`/etc/systemd/system/weekly-pulse.service`:

```ini
[Unit]
Description=Weekly Pulse
After=network-online.target
Wants=network-online.target

[Service]
User=pulse
WorkingDirectory=/opt/weekly-pulse
Environment=WEBAPP_URL=https://pulse.example.com
Environment=PULSE_DB=/var/lib/weekly-pulse/pulse.sqlite3
EnvironmentFile=/etc/weekly-pulse.env
ExecStart=/usr/bin/python3 app.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`/etc/weekly-pulse.env` (права `600`):

```sh
BOT_TOKEN=123456789:AA...
```

`/etc/caddy/Caddyfile`:

```caddyfile
pulse.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

```sh
sudo mkdir -p /var/lib/weekly-pulse
sudo useradd -r -s /usr/sbin/nologin pulse || true
sudo chown -R pulse:pulse /var/lib/weekly-pulse
sudo systemctl daemon-reload
sudo systemctl enable --now weekly-pulse
sudo systemctl reload caddy
```

Проверка: `curl -I https://pulse.example.com/` → 200, затем бот и Mini App.

## Обслуживание

- База — один файл SQLite (`PULSE_DB`). Бэкап: `sqlite3 pulse.sqlite3 ".backup 'backup.sqlite3'"`.
- Обновление: `git pull`, `sudo systemctl restart weekly-pulse`.
- Логи: `journalctl -u weekly-pulse -f`.
- Токен — только в переменной окружения, не в git.
- `config.local.json` и `*.sqlite3` уже в `.gitignore`.

## Почему не Cloudflare Workers

В репозитории «Санта» бот работает на Workers: JavaScript, D1, webhook. «Пульс» — Python-процесс с SQLite, long polling и фоновым планировщиком. Для Workers его пришлось бы переписать на JS/TS, заменить SQLite на D1, long polling — на webhook, планировщик — на Cron Triggers. Это отдельный проект, а не смена платформы деплоя.
