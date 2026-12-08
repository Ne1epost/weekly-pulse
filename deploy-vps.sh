#!/usr/bin/env bash
# Установка Weekly Pulse на Ubuntu VPS (Oracle Cloud Always Free).
# Запускать на сервере: sudo DOMAIN=pulse.example.com ADMIN_ID=212724368 ADMIN_NAME=Ne1epost ./deploy-vps.sh
set -euo pipefail

DOMAIN="${DOMAIN:-}"
ADMIN_ID="${ADMIN_ID:-}"
ADMIN_NAME="${ADMIN_NAME:-Администратор}"
APP_DIR="${APP_DIR:-/opt/weekly-pulse}"
DATA_DIR="${DATA_DIR:-/var/lib/weekly-pulse}"
SERVICE_USER="${SERVICE_USER:-pulse}"
REPO_URL="${REPO_URL:-https://github.com/Ne1epost/weekly-pulse.git}"
BOT_TOKEN="${BOT_TOKEN:-}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf 'Ошибка: %s\n' "$*" >&2; exit 1; }

[[ "${EUID}" -eq 0 ]] || fail "запустите через sudo"

if [[ -z "$DOMAIN" ]]; then
  read -rp "Домен (например pulse.example.com): " DOMAIN
fi
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%/}"
[[ "$DOMAIN" =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]] || fail "некорректный домен: $DOMAIN"

if [[ -z "$ADMIN_ID" ]]; then
  read -rp "Telegram ID администратора: " ADMIN_ID
fi
[[ "$ADMIN_ID" =~ ^[0-9]+$ ]] || fail "Telegram ID должен быть числом"
if [[ -z "$ADMIN_NAME" ]]; then
  read -rp "Имя администратора: " ADMIN_NAME
fi

command -v python3 >/dev/null || fail "python3 не найден"
python3 - <<'PY' || fail "нужен Python 3.11+"
import sys
raise SystemExit(0 if sys.version_info >= (3, 11) else 1)
PY

say "Устанавливаю пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 git caddy sqlite3 ca-certificates

say "Создаю пользователя и каталоги"
id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
mkdir -p "$APP_DIR" "$DATA_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"

say "Разворачиваю код"
if [[ -f "$APP_DIR/app.py" ]]; then
  if [[ -d "$APP_DIR/.git" ]]; then
    git -C "$APP_DIR" pull --ff-only || true
  fi
else
  git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi
[[ -f "$APP_DIR/app.py" ]] || fail "app.py не найден в $APP_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"

say "Пишу конфиг администратора"
if [[ -f "$APP_DIR/config.local.json" ]]; then
  cp "$APP_DIR/config.local.json" "$APP_DIR/config.local.json.bak"
fi
python3 - "$APP_DIR/config.local.json" "$ADMIN_ID" "$ADMIN_NAME" <<'PY'
import json, sys
path, admin_id, admin_name = sys.argv[1:4]
config = {"timezone": "Europe/Moscow", "users": {}}
try:
    with open(path, encoding="utf-8") as handle:
        config = json.load(handle)
except Exception:
    pass
config.setdefault("users", {})[admin_id] = {
    "name": admin_name,
    "role": "admin",
    "department": "Администрация",
}
with open(path, "w", encoding="utf-8") as handle:
    json.dump(config, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
chown "$SERVICE_USER:$SERVICE_USER" "$APP_DIR/config.local.json"

if [[ -z "$BOT_TOKEN" ]]; then
  read -rsp "BOT_TOKEN (ввод не отображается): " BOT_TOKEN
  printf '\n'
fi
[[ -n "$BOT_TOKEN" ]] || fail "BOT_TOKEN не задан"

say "Пишу /etc/weekly-pulse.env"
umask 077
cat > /etc/weekly-pulse.env <<ENV
BOT_TOKEN=$BOT_TOKEN
WEBAPP_URL=https://$DOMAIN
PULSE_DB=$DATA_DIR/pulse.sqlite3
PULSE_CONFIG=$APP_DIR/config.local.json
HOST=127.0.0.1
PORT=8080
ENV
chown root:root /etc/weekly-pulse.env
chmod 600 /etc/weekly-pulse.env

say "Настраиваю systemd"
cat > /etc/systemd/system/weekly-pulse.service <<UNIT
[Unit]
Description=Weekly Pulse
After=network-online.target
Wants=network-online.target

[Service]
User=$SERVICE_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=/etc/weekly-pulse.env
ExecStart=/usr/bin/python3 app.py
Restart=always
RestartSec=3
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

say "Настраиваю Caddy"
if [[ -f /etc/caddy/Caddyfile ]]; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"
fi
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8080
}
CADDY

if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null || true
  ufw allow 443/tcp >/dev/null || true
fi

systemctl daemon-reload
systemctl enable --now weekly-pulse
systemctl enable --now caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy

sleep 2
say "Готово"
systemctl --no-pager --lines=0 status weekly-pulse || true
printf '\nПроверка: curl -I https://%s/\n' "$DOMAIN"
printf 'Первый запуск Caddy может занять 10–30 секунд, пока выпускается сертификат.\n'
printf 'Если сертификат не выпускается — проверьте A-запись %s и порты 80/443.\n' "$DOMAIN"
