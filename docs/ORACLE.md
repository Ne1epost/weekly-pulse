# Oracle Cloud Always Free

Цель: перенести текущее Python-приложение на бесплатную VM, без переписывания на Cloudflare. Получаем стабильный HTTPS-адрес и работу 24/7.

## Что важно знать

- Always Free ARM: с июня 2026 — **2 OCPU / 12 ГБ** (раньше было 4/24). Для бота этого с запасом.
- Карта нужна для верификации аккаунта; Always Free-ресурсы не должны тарифицироваться, но **не нажимайте Upgrade to Pay As You Go**.
- ARM-ёмкости часто нет: при создании VM можно получить `Out of host capacity`. Помогает смена availability domain, уменьшение до 1 OCPU / 6 ГБ или повторные попытки.
- Запасной вариант — AMD `VM.Standard.E2.1.Micro` (Always Free, 1/8 OCPU, 1 ГБ). Боту хватит, но будет медленнее.

## Шаг 1. Аккаунт и VM

1. Зарегистрируйтесь на [Oracle Cloud Free](https://www.oracle.com/cloud/free/), выберите домашний регион ближе к вам (например, Frankfurt или Amsterdam).
2. Подтвердите карту. Не переходите на Pay As You Go.
3. Compute → Instances → **Create instance**:
   - Image: **Ubuntu 24.04**;
   - Shape: **Ampere A1 Flex**, 2 OCPU / 12 ГБ (если нет — 1/6 или AMD micro);
   - Boot volume: 50 ГБ;
   - **Assign a public IPv4 address**;
   - SSH-ключ: загрузите свой публичный ключ.
4. После создания запишите **Public IP**.
5. В Networking → Security List добавьте ingress:
   - TCP 22 из вашего IP (SSH);
   - TCP 80 и 443 из `0.0.0.0/0`.

## Шаг 2. Домен

Нужен HTTPS-адрес. Два варианта:

**Свой домен (рекомендую):** A-запись `pulse.example.com` → Public IP. TTL 300.

**Без домена, для теста:** `pulse.<PUBLIC_IP>.nip.io` — например, `pulse.203.0.113.10.nip.io`. Caddy выпустит сертификат Let's Encrypt. Для постоянного рабочего адреса лучше купить домен.

Проверка:

```sh
dig +short pulse.example.com
```

Должен вернуться Public IP.

## Шаг 3. Установка

```sh
ssh -i ~/.ssh/your-key ubuntu@<PUBLIC_IP>
sudo apt update && sudo apt install -y git
git clone https://github.com/Ne1epost/weekly-pulse.git
cd weekly-pulse
sudo DOMAIN=pulse.example.com ADMIN_ID=212724368 ADMIN_NAME=Ne1epost ./deploy-vps.sh
```

Скрипт поставит Python, Caddy, создаст пользователя `pulse`, systemd-сервис, конфиг администратора и спросит `BOT_TOKEN`.

Проверка:

```sh
systemctl status weekly-pulse
journalctl -u weekly-pulse -n 30
journalctl -u caddy -n 30
curl -I https://pulse.example.com/
```

Первый сертификат Caddy выпускает 10–30 секунд. Если ошибка — проверьте DNS и порты 80/443.

## Шаг 4. Telegram

Снимите webhook, если он был:

```sh
curl "https://api.telegram.org/bot<TOKEN>/deleteWebhook"
```

В BotFather:
- `/setmenubutton` → URL `https://pulse.example.com/`;
- либо кнопка Mini App в боте.

Откройте приложение в Telegram; ваш ID уже администратор.

## Обновление

```sh
cd /opt/weekly-pulse
sudo git pull --ff-only
sudo systemctl restart weekly-pulse
```

## Бэкап

```sh
sudo -u pulse sqlite3 /var/lib/weekly-pulse/pulse.sqlite3 ".backup '/var/lib/weekly-pulse/pulse-backup.sqlite3'"
```

Скачать на Mac:

```sh
scp -i ~/.ssh/your-key ubuntu@<PUBLIC_IP>:/var/lib/weekly-pulse/pulse-backup.sqlite3 .
```

## Если появились списания

1. Billing → Cost Analysis: проверьте, что ресурсы в Always Free.
2. Остановите/удалите лишние VM, boot volumes, public IP.
3. Если Oracle всё равно выставляет счёт — не спорьте с биллингом, забирайте данные:

```sh
scp -i ~/.ssh/your-key ubuntu@<PUBLIC_IP>:/var/lib/weekly-pulse/pulse.sqlite3 .
```

И переходим на Cloudflare Workers (отдельный рефакторинг) либо на Fly.io.

## Если ARM-ёмкости нет

- Смените Availability Domain при создании.
- Попробуйте 1 OCPU / 6 ГБ.
- Создайте AMD `VM.Standard.E2.1.Micro` — приложение всё равно влезет.
- Скрипт не зависит от архитектуры: Python и SQLite работают и на ARM, и на AMD.
