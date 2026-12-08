#!/usr/bin/env bash
# Пульс недели — запуск тестового стенда одной командой.
# Поднимает приложение, при необходимости — Cloudflare quick tunnel для HTTPS.
# Использование:
#   ./deploy.sh                 # всё интерактивно
#   BOT_TOKEN=... ./deploy.sh   # токен из окружения
#   WEBAPP_URL=https://... ./deploy.sh  # без туннеля, свой адрес
#   ./deploy.sh --check         # только проверить окружение
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8080}"
HOST="${HOST:-127.0.0.1}"
DB="${PULSE_DB:-pulse.sqlite3}"
CONFIG="${PULSE_CONFIG:-config.local.json}"
CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1

say() { printf '%s\n' "$*"; }
fail() { printf 'Ошибка: %s\n' "$*" >&2; exit 1; }

# Python 3.11+ (используется zoneinfo и современный синтаксис)
command -v python3 >/dev/null 2>&1 || fail "нужен python3 3.11+"
python3 - <<'PY' || fail "нужен Python 3.11 или новее"
import sys
raise SystemExit(0 if sys.version_info >= (3, 11) else 1)
PY
say "✓ Python $(python3 -c 'import platform; print(platform.python_version())')"

if [[ -f "$CONFIG" ]]; then
  say "✓ Конфиг: $CONFIG"
else
  [[ $CHECK_ONLY -eq 1 ]] && say "· Конфиг $CONFIG ещё не создан"
fi

if command -v cloudflared >/dev/null 2>&1; then
  say "✓ cloudflared $(cloudflared --version 2>/dev/null | awk '{print $3}')"
else
  say "· cloudflared не найден — понадобится, если не задан WEBAPP_URL"
fi

[[ $CHECK_ONLY -eq 1 ]] && exit 0

# Конфиг с администратором
if [[ ! -f "$CONFIG" ]]; then
  [[ -t 0 ]] || fail "$CONFIG не найден. Создайте его по config.example.json."
  read -r -p "Telegram ID администратора (узнать: @userinfobot): " ADMIN_ID
  read -r -p "Имя администратора: " ADMIN_NAME
  [[ -n "$ADMIN_ID" && -n "$ADMIN_NAME" ]] || fail "ID и имя обязательны"
  cat > "$CONFIG" <<JSON
{
  "timezone": "Europe/Moscow",
  "users": {
    "$ADMIN_ID": {"name": "$ADMIN_NAME", "role": "admin", "department": "Администрация"}
  }
}
JSON
  say "✓ Создан $CONFIG"
fi

if [[ -z "${BOT_TOKEN:-}" ]]; then
  [[ -t 0 ]] || fail "задайте BOT_TOKEN в окружении"
  read -r -s -p "BOT_TOKEN тестового бота: " BOT_TOKEN
  echo
fi
[[ -n "$BOT_TOKEN" ]] || fail "BOT_TOKEN пуст"

TUNNEL_PID=""
TUNNEL_LOG=""
cleanup() {
  if [[ -n "$TUNNEL_PID" ]]; then
    kill "$TUNNEL_PID" 2>/dev/null || true
  fi
  [[ -n "$TUNNEL_LOG" ]] && rm -f "$TUNNEL_LOG"
}
trap cleanup EXIT INT TERM

if [[ -z "${WEBAPP_URL:-}" ]]; then
  command -v cloudflared >/dev/null 2>&1 \
    || fail "нет cloudflared. Установите: brew install cloudflared, либо задайте WEBAPP_URL"
  TUNNEL_LOG="$(mktemp)"
  say "… Поднимаю Cloudflare tunnel"
  cloudflared tunnel --url "http://$HOST:$PORT" --no-autoupdate >"$TUNNEL_LOG" 2>&1 &
  TUNNEL_PID=$!
  for _ in $(seq 1 60); do
    WEBAPP_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -1 || true)"
    [[ -n "$WEBAPP_URL" ]] && break
    sleep 0.5
  done
  [[ -n "${WEBAPP_URL:-}" ]] || { cat "$TUNNEL_LOG" >&2; fail "не удалось получить адрес туннеля"; }
  say "✓ Адрес туннеля: $WEBAPP_URL"
else
  say "✓ Использую WEBAPP_URL из окружения: $WEBAPP_URL"
fi

# Telegram требует HTTPS и адрес без пути
python3 - "$WEBAPP_URL" <<'PY' || fail "WEBAPP_URL должен быть https://домен без пути"
import sys
from urllib.parse import urlsplit
url = sys.argv[1]
parts = urlsplit(url)
raise SystemExit(0 if parts.scheme == "https" and parts.hostname and not parts.path.strip("/")
                 and not parts.query and not parts.fragment else 1)
PY

cat <<EOF

────────────────────────────────────────────
  Пульс недели запускается
  Адрес:  $WEBAPP_URL
  База:   $DB
  Конфиг: $CONFIG

  1. Откройте бота в Telegram и отправьте /start.
  2. Нажмите «Открыть Пульс недели».
  3. На телефоне — кнопка ⛶, затем поверните телефон.
  4. На десктопе — широкое окно Telegram или ⛶.

  Остановить: Ctrl+C
────────────────────────────────────────────

EOF

WEBAPP_URL="$WEBAPP_URL" BOT_TOKEN="$BOT_TOKEN" PULSE_DB="$DB" PULSE_CONFIG="$CONFIG" \
  HOST="$HOST" PORT="$PORT" python3 app.py
