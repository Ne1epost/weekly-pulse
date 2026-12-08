import hashlib
import hmac
import json
import logging
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, parse_qsl, urlsplit
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from excel_export import workbook

ROOT = Path(__file__).resolve().parent
STATUSES = ("По плану", "Под риском", "Заблокирован", "Завершён")
STAGES = ("Подготовка", "Проверка", "Подведение итогов", "Завершён")
KINDS = ("task", "pilot", "order")
ROLES = ("manager", "director", "ceo", "admin")
REGISTER_ROLES = ("manager", "director")
MANAGER_ROLES = ("manager", "director")
ROLE_NAMES = {"manager": "Начальник отдела", "director": "Начальник управления",
              "ceo": "CEO", "admin": "Администратор"}
KIND_NAMES = {"task": "Задача", "pilot": "Пилот", "order": "Поручение"}


def ics_escape(value):
    return (str(value).replace("\\", "\\\\").replace(";", "\\;")
            .replace(",", "\\,").replace("\r", "").replace("\n", "\\n"))


def ics_fold(line):
    raw = line.encode("utf-8")
    if len(raw) <= 75:
        return line
    chunks = []
    position = 0
    while position < len(raw):
        limit = 75 if position == 0 else 74
        end = min(position + limit, len(raw))
        while end > position:
            try:
                text = raw[position:end].decode("utf-8")
                break
            except UnicodeDecodeError:
                end -= 1
        chunks.append(("" if position == 0 else " ") + text)
        position = end
    return "\r\n".join(chunks)


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def telegram(data, token, now):
    try:
        pairs = parse_qsl(data, strict_parsing=True, max_num_fields=32)
        fields = dict(pairs)
        if len(pairs) != len(fields):
            raise ValueError()
        received = fields.pop("hash")
        check = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
        secret = hmac.digest(b"WebAppData", token.encode(), hashlib.sha256)
        expected = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(received, expected):
            raise ValueError()
        if not -60 <= now - int(fields["auth_date"]) <= 86400:
            raise ValueError()
        return str(json.loads(fields["user"])["id"])
    except (ValueError, KeyError, TypeError):
        raise ApiError(401, "Откройте приложение заново через бота.") from None


class Pulse:
    def __init__(self, database, config, token, url):
        self.database = database
        self.zone = ZoneInfo(config["timezone"])
        self.token = token
        self.url = url
        self.offset = 0
        with self.db() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL,
                    requested_role TEXT NOT NULL, role TEXT
                );
                CREATE TABLE IF NOT EXISTS items (
                    id INTEGER PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL,
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS history (
                    id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
                    at TEXT NOT NULL, payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS task_deletions (
                    item_id INTEGER PRIMARY KEY REFERENCES items(id),
                    actor_id TEXT NOT NULL REFERENCES users(id),
                    at TEXT NOT NULL, comment TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chats (
                    owner TEXT PRIMARY KEY, chat INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reporting (
                    id INTEGER PRIMARY KEY CHECK (id = 1), due TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reporting_weeks (
                    week TEXT PRIMARY KEY, due TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS report_submissions (
                    week TEXT NOT NULL, owner TEXT NOT NULL REFERENCES users(id),
                    submitted_at TEXT NOT NULL, PRIMARY KEY (week, owner)
                );
                CREATE TABLE IF NOT EXISTS report_notes (
                    week TEXT NOT NULL, owner TEXT NOT NULL, slot TEXT NOT NULL,
                    position INTEGER NOT NULL, text TEXT NOT NULL,
                    PRIMARY KEY (week, owner, slot, position)
                );
                CREATE TABLE IF NOT EXISTS report_drafts (
                    week TEXT NOT NULL, owner TEXT NOT NULL, slot TEXT NOT NULL,
                    position INTEGER NOT NULL, text TEXT NOT NULL,
                    PRIMARY KEY (week, owner, slot, position)
                );
                CREATE TABLE IF NOT EXISTS calendar_tokens (
                    token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id),
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS comments (
                    id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id),
                    author_id TEXT NOT NULL REFERENCES users(id), at TEXT NOT NULL, text TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reminders (
                    item_id INTEGER NOT NULL, due TEXT NOT NULL, milestone TEXT NOT NULL,
                    PRIMARY KEY (item_id, due, milestone)
                );
                CREATE TABLE IF NOT EXISTS report_reminders (
                    week TEXT NOT NULL, owner TEXT NOT NULL, milestone TEXT NOT NULL, at TEXT NOT NULL,
                    PRIMARY KEY (week, owner, milestone)
                );
            """)

            for uid, entry in config.get("users", {}).items():
                role = entry["role"]
                if role not in ROLES:
                    raise ValueError(f"Недопустимая роль пользователя {uid}")
                db.execute("INSERT OR IGNORE INTO users VALUES(?,?,?,?,?)",
                           (uid, entry["name"], entry.get("department", ""), role, role))

            # Adopt the previous single deadline once, for the current reporting week.
            db.execute("INSERT OR IGNORE INTO reporting_weeks SELECT ?, due FROM reporting",
                       (self.week_start(),))
            db.execute("DELETE FROM reporting")

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.database)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def today(self):
        return datetime.now(self.zone)

    def week_start(self, now=None):
        day = (now or self.today()).date()
        return (day - timedelta(days=day.weekday())).isoformat()

    def chat_for(self, owner):
        with self.db() as db:
            row = db.execute("SELECT chat FROM chats WHERE owner=?", (owner,)).fetchone()
        return row["chat"] if row else None

    def notify(self, chat, text):
        if chat is None:
            return False
        try:
            self.send(chat, text, button=True)
            return True
        except Exception as error:
            logging.warning("Ошибка уведомления (%s)", type(error).__name__)
            return False

    def reporting_status(self, db, user, week):
        deadline = db.execute("SELECT due FROM reporting_weeks WHERE week=?", (week,)).fetchone()
        scope = "users.id=?" if user["role"] in MANAGER_ROLES else (
            "(users.role IN ('manager', 'director') OR report_submissions.owner IS NOT NULL)")
        parameters = (week, user["id"]) if user["role"] in MANAGER_ROLES else (week,)
        rows = db.execute("""
            SELECT users.id, users.name, users.department, report_submissions.submitted_at,
                   chats.chat IS NOT NULL AS bot_connected
            FROM users LEFT JOIN report_submissions
                ON report_submissions.owner=users.id AND report_submissions.week=?
            LEFT JOIN chats ON chats.owner=users.id
            WHERE """ + scope + " ORDER BY users.department, users.name", parameters)
        notes = {}
        for entry in db.execute(
                "SELECT owner, slot, position, text FROM report_notes WHERE week=?", (week,)):
            bucket = notes.setdefault(entry["owner"], {"done": [], "next": []})
            bucket[entry["slot"]].append((entry["position"], entry["text"]))
        for bucket in notes.values():
            for slot in ("done", "next"):
                bucket[slot] = [text for _, text in sorted(bucket[slot])]
        drafts = {}
        for entry in db.execute(
                "SELECT owner, slot, position, text FROM report_drafts WHERE week=?", (week,)):
            bucket = drafts.setdefault(entry["owner"], {"done": [], "next": []})
            bucket[entry["slot"]].append((entry["position"], entry["text"]))
        for bucket in drafts.values():
            for slot in ("done", "next"):
                bucket[slot] = [text for _, text in sorted(bucket[slot])]
        participants = []
        for row in rows:
            person = dict(row)
            person["notes"] = notes.get(person["id"])
            person["draft"] = drafts.get(person["id"])
            participants.append(person)
        return {"week": week, "due": deadline["due"] if deadline else None,
                "participants": participants}

    def prepare_notes(self, notes):
        if not isinstance(notes, dict):
            raise ApiError(400, "Заполните 3 результата и 3 задачи на неделю.")
        prepared = {}
        for slot in ("done", "next"):
            values = notes.get(slot)
            if not isinstance(values, list) or len(values) != 3:
                raise ApiError(400, "Заполните 3 результата и 3 задачи на неделю.")
            cleaned = []
            for value in values:
                if not isinstance(value, str) or not 1 <= len(value.strip()) <= 300:
                    raise ApiError(400, "Каждый пункт отчёта — до 300 символов.")
                cleaned.append(value.strip())
            prepared[slot] = cleaned
        return prepared

    def submit_report(self, user_id, body):
        now = self.today()
        week = self.week_start(now)
        if body.get("week") != week:
            raise ApiError(409, "Неделя сменилась. Обновите кабинет и проверьте отчёт.")
        notes = body.get("notes")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in MANAGER_ROLES:
                raise ApiError(403, "Отчёт сдаёт руководитель.")
            prepared = self.prepare_notes(notes) if notes is not None else None
            db.execute("INSERT OR IGNORE INTO report_submissions VALUES(?,?,?)",
                       (week, user_id, now.isoformat(timespec="seconds")))
            if prepared is not None:
                db.execute("DELETE FROM report_notes WHERE week=? AND owner=?", (week, user_id))
                for slot in ("done", "next"):
                    for position, text in enumerate(prepared[slot], 1):
                        db.execute("INSERT INTO report_notes VALUES(?,?,?,?,?)",
                                   (week, user_id, slot, position, text))
                db.execute("DELETE FROM report_drafts WHERE week=? AND owner=?", (week, user_id))

    def register(self, user_id, body):
        name = body.get("name")
        department = body.get("department")
        requested = body.get("role")
        if (not isinstance(name, str) or not 1 <= len(name.strip()) <= 100 or
                not isinstance(department, str) or not 1 <= len(department.strip()) <= 120 or
                requested not in REGISTER_ROLES):
            raise ApiError(400, "Укажите имя, подразделение и роль.")
        with self.db() as db:
            result = db.execute("INSERT OR IGNORE INTO users VALUES(?,?,?,?,NULL)",
                                (user_id, name.strip(), department.strip(), requested))
            if not result.rowcount:
                raise ApiError(409, "Профиль уже зарегистрирован.")
            admins = db.execute("""
                SELECT chats.chat FROM users JOIN chats ON chats.owner = users.id
                WHERE users.role = 'admin'
            """).fetchall()
        label = ROLE_NAMES.get(requested, requested)
        for admin in admins:
            self.notify(admin["chat"],
                        f"🆕 Новая заявка на доступ\n{name.strip()} · {department.strip()}\n"
                        f"Просит роль: {label}.\nПодтвердите в «Ещё» → «Пользователи».")

    def assign_role(self, admin_id, body):
        target = body.get("id")
        role = body.get("role")
        if not isinstance(target, str) or role not in ROLES:
            raise ApiError(400, "Укажите пользователя и роль.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            admin = db.execute("SELECT role FROM users WHERE id=?", (admin_id,)).fetchone()
            if not admin or admin["role"] != "admin":
                raise ApiError(403, "Требуется роль администратора.")
            if target == admin_id and role != "admin":
                count = db.execute("SELECT COUNT(*) FROM users WHERE role='admin'").fetchone()[0]
                if count == 1:
                    raise ApiError(409, "Сначала назначьте другого администратора.")
            result = db.execute("UPDATE users SET role=? WHERE id=?", (role, target))
            if not result.rowcount:
                raise ApiError(404, "Пользователь не найден.")

    def delete_user(self, admin_id, body):
        target = body.get("id")
        if not isinstance(target, str) or not target:
            raise ApiError(400, "Укажите участника.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            admin = db.execute("SELECT role FROM users WHERE id=?", (admin_id,)).fetchone()
            if not admin or admin["role"] != "admin":
                raise ApiError(403, "Требуется роль администратора.")
            if target == admin_id:
                raise ApiError(409, "Нельзя удалить самого себя.")
            target_row = db.execute("SELECT role FROM users WHERE id=?", (target,)).fetchone()
            if not target_row:
                raise ApiError(404, "Участник не найден.")
            if target_row["role"] == "admin":
                count = db.execute("SELECT COUNT(*) FROM users WHERE role='admin'").fetchone()[0]
                if count <= 1:
                    raise ApiError(409, "Нельзя удалить последнего администратора.")
            item_ids = [row["id"] for row in db.execute("SELECT id FROM items WHERE owner=?", (target,))]
            for item_id in item_ids:
                db.execute("DELETE FROM history WHERE item_id=?", (item_id,))
                db.execute("DELETE FROM comments WHERE item_id=?", (item_id,))
                db.execute("DELETE FROM task_deletions WHERE item_id=?", (item_id,))
                db.execute("DELETE FROM reminders WHERE item_id=?", (item_id,))
                db.execute("DELETE FROM items WHERE id=?", (item_id,))
            db.execute("DELETE FROM comments WHERE author_id=?", (target,))
            db.execute("DELETE FROM report_notes WHERE owner=?", (target,))
            db.execute("DELETE FROM report_drafts WHERE owner=?", (target,))
            db.execute("DELETE FROM report_submissions WHERE owner=?", (target,))
            db.execute("DELETE FROM report_reminders WHERE owner=?", (target,))
            db.execute("DELETE FROM calendar_tokens WHERE owner=?", (target,))
            db.execute("DELETE FROM chats WHERE owner=?", (target,))
            db.execute("DELETE FROM users WHERE id=?", (target,))
        return {"ok": True}

    def state(self, user_id):
        with self.db() as db:
            users = {row["id"]: dict(row) for row in db.execute("SELECT * FROM users")}
            user = users.get(user_id)
            if not user or not user["role"]:
                return {"user": user, "items": [], "managers": []}
            query = """
                SELECT items.*, task_deletions.actor_id, task_deletions.at AS deleted_at,
                       task_deletions.comment AS deletion_comment
                FROM items LEFT JOIN task_deletions ON task_deletions.item_id=items.id
            """
            scope = {"ceo": "WHERE task_deletions.item_id IS NULL",
                     "admin": "", "manager": "WHERE items.owner=?",
                     "director": "WHERE items.owner=?"}
            parameters = (user_id,) if user["role"] in MANAGER_ROLES else ()
            rows = db.execute(query + scope[user["role"]] + " ORDER BY items.id DESC",
                              parameters).fetchall()
            reporting = self.reporting_status(db, user, self.week_start())
            pilot_titles = {
                row["id"]: json.loads(row["payload"]).get("title", "")
                for row in db.execute("SELECT id, payload FROM items WHERE kind='pilot'")
            }
            items = []
            archived = []
            for row in rows:
                history = db.execute(
                    "SELECT at, payload FROM history WHERE item_id=? ORDER BY id DESC",
                    (row["id"],),
                )
                comments = db.execute("""
                    SELECT comments.id, comments.at, comments.text, comments.author_id,
                           users.name AS author
                    FROM comments JOIN users ON users.id = comments.author_id
                    WHERE comments.item_id=? ORDER BY comments.id
                """, (row["id"],)).fetchall()
                item = {
                    **json.loads(row["payload"]), "id": row["id"], "kind": row["kind"],
                    "owner": users.get(row["owner"], {}).get("name", row["owner"]),
                    "department": users.get(row["owner"], {}).get("department", ""),
                    "history": [{"at": entry["at"], **json.loads(entry["payload"])}
                                for entry in history],
                    "comments": [dict(entry) for entry in comments],
                }
                pilot_id = item.get("pilot_id")
                if pilot_id in pilot_titles:
                    item["pilot"] = {"id": pilot_id, "title": pilot_titles[pilot_id]}
                if row["deleted_at"]:
                    actor = row["actor_id"]
                    item["deletion"] = {"at": row["deleted_at"], "comment": row["deletion_comment"],
                                        "actor": users.get(actor, {}).get("name", actor)}
                    archived.append(item)
                else:
                    items.append(item)
        result = {"user": user, "items": items, "archived": archived, "managers": [],
                  "reporting_due": reporting["due"], "reporting": reporting,
                  "today": self.today().date().isoformat()}
        if user["role"] == "ceo":
            result["managers"] = [entry for entry in users.values() if entry["role"] in MANAGER_ROLES]
        if user["role"] == "admin":
            result["users"] = list(users.values())
        return result

    def calendar_token(self, user_id, body=None):
        with self.db() as db:
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in ROLES:
                raise ApiError(403, "Требуется подтверждённая роль.")
            token = secrets.token_urlsafe(24)
            db.execute("DELETE FROM calendar_tokens WHERE owner=?", (user_id,))
            db.execute("INSERT INTO calendar_tokens VALUES(?,?,?)",
                       (token, user_id, self.today().isoformat(timespec="seconds")))
        return {"url": f"{self.url}/calendar/{token}.ics", "token": token}

    def calendar_by_token(self, token):
        if not isinstance(token, str) or len(token) < 20:
            raise ApiError(404, "Календарь не найден.")
        with self.db() as db:
            row = db.execute("SELECT owner FROM calendar_tokens WHERE token=?",
                             (token,)).fetchone()
        if not row:
            raise ApiError(404, "Календарь не найден.")
        return self.calendar(row["owner"])

    def calendar(self, user_id, item_id=None):
        state = self.state(user_id)
        user = state["user"]
        if not user or not user["role"]:
            raise ApiError(403, "Требуется подтверждённая роль.")
        if item_id is not None and (type(item_id) is not int or item_id <= 0):
            raise ApiError(400, "Некорректная запись.")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        events = []

        def add_event(uid, due, summary, description):
            start = date.fromisoformat(due)
            end = start + timedelta(days=1)
            events.append([
                "BEGIN:VEVENT",
                f"UID:{uid}@weekly-pulse",
                f"DTSTAMP:{stamp}",
                f"DTSTART;VALUE=DATE:{start.strftime('%Y%m%d')}",
                f"DTEND;VALUE=DATE:{end.strftime('%Y%m%d')}",
                f"SUMMARY:{ics_escape(summary)}",
                f"DESCRIPTION:{ics_escape(description)}",
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                "DESCRIPTION:Напоминание «Пульс недели»",
                "TRIGGER:-P1D",
                "END:VALARM",
                "END:VEVENT",
            ])

        for item in state["items"]:
            if item_id is not None and item["id"] != item_id:
                continue
            due = item.get("due")
            if not due:
                continue
            try:
                date.fromisoformat(due)
            except ValueError:
                continue
            parts = [KIND_NAMES.get(item["kind"], item["kind"]), item.get("status", "")]
            if item.get("department"):
                parts.append(item["department"])
            if item.get("pilot"):
                parts.append("Пилот: " + item["pilot"]["title"])
            add_event(f"pulse-{item['id']}", due, item.get("title", "Запись"),
                      " · ".join(part for part in parts if part))

        if item_id is None:
            report = state.get("reporting") or {}
            if report.get("due") and user["role"] in MANAGER_ROLES:
                add_event(f"pulse-report-{report['week']}", report["due"],
                          "Сдать отчёт «Пульс недели»",
                          f"Неделя с {report['week']} · 3 результата и 3 задачи")

        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Weekly Pulse//RU",
                 "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Пульс недели"]
        for event in events:
            lines.extend(event)
        lines.append("END:VCALENDAR")
        return "\r\n".join(ics_fold(line) for line in lines) + "\r\n"

    def export(self, user_id, body):
        state = self.state(user_id)
        user = state["user"]
        if not user or not user["role"]:
            raise ApiError(403, "Требуется подтверждённая роль.")
        department = body.get("department", "")
        kind = body.get("kind", "")
        start, end = body.get("start", ""), body.get("end", "")
        if not isinstance(department, str) or (kind and kind not in KINDS):
            raise ApiError(400, "Проверьте фильтры выгрузки.")
        if department and user["role"] not in ("admin", "ceo"):
            raise ApiError(403, "Выгрузка доступна только по вашим записям.")
        for bound in (start, end):
            try:
                if not isinstance(bound, str) or (bound and date.fromisoformat(bound).isoformat() != bound):
                    raise ValueError()
            except ValueError:
                raise ApiError(400, "Укажите корректные даты периода.") from None
        if start and end and start > end:
            raise ApiError(400, "Начало периода должно быть раньше окончания или совпадать с ним.")

        names = {"task": "Задача", "pilot": "Пилот", "order": "Поручение"}
        rows = [("Тип", "Пилот", "Название", "Подразделение", "Ответственный", "Статус", "Срок",
                 "Последнее обновление", "Этап", "Цель пилота", "Критерии успешности",
                 "Показатель", "Факт", "Целевое значение", "Комментарий")]
        for item in state["items"]:
            if (kind and item["kind"] != kind) or (department and item["department"] != department):
                continue
            revision = next((entry for entry in item["history"]
                             if (not start or start <= entry["at"][:10])
                             and (not end or entry["at"][:10] <= end)), None)
            if revision is None:
                continue
            rows.append((names[item["kind"]], (item.get("pilot") or {}).get("title", ""),
                         revision["title"], item["department"],
                         item["owner"], revision["status"], revision["due"], revision["at"],
                         revision.get("stage", ""), revision.get("goal", ""),
                         revision.get("criteria", ""), revision.get("metric", ""),
                         revision.get("actual", ""), revision.get("target", ""), revision["note"]))
        return workbook(rows)

    def delete_task(self, user_id, body):
        item_id = body.get("id")
        comment = body.get("comment")
        if type(item_id) is not int or not isinstance(comment, str) or not 1 <= len(comment.strip()) <= 500:
            raise ApiError(400, "Укажите задачу и комментарий от 1 до 500 символов.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in ("admin", "manager", "director"):
                raise ApiError(403, "Недостаточно прав для удаления задачи.")
            item = db.execute("SELECT owner, kind FROM items WHERE id=?", (item_id,)).fetchone()
            if not item:
                raise ApiError(404, "Задача не найдена.")
            if user["role"] in MANAGER_ROLES and item["owner"] != user_id:
                raise ApiError(403, "Можно удалять только задачи своего кабинета.")
            if item["kind"] != "task":
                raise ApiError(400, "Удаление доступно только для задач.")
            db.execute("INSERT OR IGNORE INTO task_deletions VALUES(?,?,?,?)",
                       (item_id, user_id, self.today().isoformat(timespec="seconds"), comment.strip()))

    def save(self, user_id, body):
        if not isinstance(body, dict):
            raise ApiError(400, "Ожидается объект JSON.")
        item_id = body.get("id")
        kind = body.get("kind")
        if kind not in KINDS or (item_id is not None and type(item_id) is not int):
            raise ApiError(400, "Проверьте тип записи.")

        def field(name, limit, required=True):
            value = body.get(name, "")
            if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
                raise ApiError(400, "Заполните обязательные поля и проверьте длину текста.")
            return value.strip()

        created_order = False
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in ("manager", "director", "ceo"):
                raise ApiError(403, "Недостаточно прав для изменения записей.")
            role = user["role"]
            if item_id is not None:
                row = db.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
                if not row:
                    raise ApiError(404, "Запись не найдена.")
                if role not in MANAGER_ROLES or row["owner"] != user_id:
                    raise ApiError(403, "Запись доступна только её руководителю.")
                if row["kind"] != kind:
                    raise ApiError(400, "Тип существующей записи изменить нельзя.")
                if db.execute("SELECT 1 FROM task_deletions WHERE item_id=?", (item_id,)).fetchone():
                    raise ApiError(409, "Задача удалена.")
                owner = row["owner"]
            elif role == "ceo" and kind == "order":
                owner = field("ownerId", 32)
                assigned = db.execute("SELECT role FROM users WHERE id=?", (owner,)).fetchone()
                if not assigned or assigned["role"] not in MANAGER_ROLES:
                    raise ApiError(400, "Выберите руководителя.")
            elif role in MANAGER_ROLES and kind != "order":
                owner = user_id
            else:
                raise ApiError(403, "Недостаточно прав для создания записи.")

            payload = {
                "title": field("title", 160), "due": field("due", 10),
                "status": field("status", 30), "note": field("note", 500, required=False),
            }
            try:
                if date.fromisoformat(payload["due"]).isoformat() != payload["due"]:
                    raise ValueError()
            except ValueError:
                raise ApiError(400, "Укажите срок реализации в календаре.") from None
            if payload["status"] not in STATUSES:
                raise ApiError(400, "Выберите статус.")
            if kind == "task":
                if "pilotId" in body:
                    raw = body.get("pilotId")
                    if raw in (None, "", "null"):
                        payload.pop("pilot_id", None)
                    else:
                        try:
                            pilot_id = int(raw)
                        except (TypeError, ValueError):
                            raise ApiError(400, "Выберите пилот из списка.") from None
                        pilot = db.execute("SELECT owner, kind FROM items WHERE id=?",
                                           (pilot_id,)).fetchone()
                        if not pilot or pilot["kind"] != "pilot" or pilot["owner"] != owner:
                            raise ApiError(400, "Пилот не найден в вашем кабинете.")
                        payload["pilot_id"] = pilot_id
                elif item_id is not None:
                    previous_pilot = json.loads(row["payload"]).get("pilot_id")
                    if previous_pilot:
                        payload["pilot_id"] = previous_pilot
            if kind == "pilot":
                payload.update(goal=field("goal", 300), criteria=field("criteria", 700),
                               stage=field("stage", 40))
                metric = field("metric", 120, required=False)
                actual = field("actual", 9, required=False)
                target = field("target", 9, required=False)
                if metric or actual or target:
                    if not (metric and actual.isascii() and actual.isdecimal() and
                            target.isascii() and target.isdecimal() and int(target) > 0):
                        raise ApiError(400, "Укажите название показателя, факт и цель больше нуля.")
                    payload.update(metric=metric, actual=int(actual), target=int(target))
                if (payload["stage"] not in STAGES or
                        (payload["stage"] == STAGES[-1]) != (payload["status"] == STATUSES[-1])):
                    raise ApiError(400, "Для завершённого пилота завершите и этап, и статус.")
            encoded = json.dumps(payload, ensure_ascii=False)
            if item_id is None:
                item_id = db.execute("INSERT INTO items(owner, kind, payload) VALUES(?,?,?)",
                                     (owner, kind, encoded)).lastrowid
                created_order = role == "ceo" and kind == "order"
            elif row["payload"] == encoded:
                return item_id
            else:
                db.execute("UPDATE items SET payload=? WHERE id=?", (encoded, item_id))
            db.execute("INSERT INTO history(item_id, at, payload) VALUES(?,?,?)",
                       (item_id, self.today().isoformat(timespec="seconds"), encoded))
        if created_order:
            self.notify(self.chat_for(owner),
                        f"📋 Новое поручение\n{payload['title']}\nСрок: {payload['due']}.\n"
                        "Откройте «Пульс недели» → «Ещё» → «Поручения».")
        return item_id

    def prepare_draft(self, notes):
        if not isinstance(notes, dict):
            raise ApiError(400, "Заполните черновик отчёта.")
        prepared = {}
        for slot in ("done", "next"):
            values = notes.get(slot)
            if not isinstance(values, list) or len(values) != 3:
                raise ApiError(400, "В черновике должно быть по три строки.")
            cleaned = []
            for value in values:
                if not isinstance(value, str) or len(value.strip()) > 300:
                    raise ApiError(400, "Каждый пункт отчёта — до 300 символов.")
                cleaned.append(value.strip())
            prepared[slot] = cleaned
        return prepared

    def save_draft(self, user_id, body):
        week = self.week_start()
        if body.get("week") != week:
            raise ApiError(409, "Неделя сменилась. Обновите кабинет.")
        prepared = self.prepare_draft(body.get("notes"))
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in MANAGER_ROLES:
                raise ApiError(403, "Черновик отчёта сохраняет руководитель.")
            db.execute("DELETE FROM report_drafts WHERE week=? AND owner=?", (week, user_id))
            for slot in ("done", "next"):
                for position, text in enumerate(prepared[slot], 1):
                    db.execute("INSERT INTO report_drafts VALUES(?,?,?,?,?)",
                               (week, user_id, slot, position, text))
        return {"ok": True}

    def edit_comment(self, user_id, body):
        comment_id = body.get("id")
        text = body.get("text")
        if (type(comment_id) is not int or not isinstance(text, str)
                or not 1 <= len(text.strip()) <= 500):
            raise ApiError(400, "Напишите комментарий до 500 символов.")
        with self.db() as db:
            comment = db.execute("SELECT author_id FROM comments WHERE id=?",
                                 (comment_id,)).fetchone()
            if not comment:
                raise ApiError(404, "Комментарий не найден.")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in ROLES:
                raise ApiError(403, "Требуется подтверждённый профиль.")
            if comment["author_id"] != user_id:
                raise ApiError(403, "Редактировать можно только свои комментарии.")
            db.execute("UPDATE comments SET text=? WHERE id=?", (text.strip(), comment_id))
        return {"ok": True}

    def delete_comment(self, user_id, body):
        comment_id = body.get("id")
        if type(comment_id) is not int:
            raise ApiError(400, "Не понял, какой комментарий удалить.")
        with self.db() as db:
            comment = db.execute("SELECT author_id FROM comments WHERE id=?",
                                 (comment_id,)).fetchone()
            if not comment:
                raise ApiError(404, "Комментарий не найден.")
            user = db.execute("SELECT role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user or user["role"] not in ROLES:
                raise ApiError(403, "Требуется подтверждённый профиль.")
            if comment["author_id"] != user_id and user["role"] != "admin":
                raise ApiError(403, "Удалять чужие комментарии может только администратор.")
            db.execute("DELETE FROM comments WHERE id=?", (comment_id,))
        return {"ok": True}

    def add_comment(self, user_id, body):
        item_id = body.get("itemId")
        text = body.get("text")
        if (type(item_id) is not int or not isinstance(text, str)
                or not 1 <= len(text.strip()) <= 500):
            raise ApiError(400, "Напишите комментарий до 500 символов.")
        with self.db() as db:
            author = db.execute("SELECT name, role FROM users WHERE id=?", (user_id,)).fetchone()
            if not author or author["role"] not in ROLES:
                raise ApiError(403, "Требуется подтверждённый профиль.")
            item = db.execute("SELECT owner, kind, payload FROM items WHERE id=?",
                              (item_id,)).fetchone()
            if not item:
                raise ApiError(404, "Запись не найдена.")
            if author["role"] in MANAGER_ROLES and item["owner"] != user_id:
                raise ApiError(403, "Комментировать можно только свои записи.")
            if db.execute("SELECT 1 FROM task_deletions WHERE item_id=?", (item_id,)).fetchone():
                raise ApiError(409, "Задача удалена.")
            db.execute("INSERT INTO comments(item_id, author_id, at, text) VALUES(?,?,?,?)",
                       (item_id, user_id, self.today().isoformat(timespec="seconds"),
                        text.strip()))
        if item["owner"] != user_id:
            title = json.loads(item["payload"]).get("title", "запись")
            self.notify(self.chat_for(item["owner"]),
                        f"💬 Новый комментарий\n{author['name']}: {text.strip()[:200]}\n"
                        f"Запись: {title}")
        return {"ok": True}

    def notify_reporting(self, admin_id, body):
        action = body.get("action")
        due = body.get("due")
        if action not in ("reschedule", "remind"):
            raise ApiError(400, "Выберите действие.")
        if action == "reschedule":
            try:
                if date.fromisoformat(due).isoformat() != due:
                    raise ValueError()
            except (TypeError, ValueError):
                raise ApiError(400, "Укажите дату отчётности.") from None

        week = self.week_start()
        if body.get("week") != week:
            raise ApiError(409, "Неделя сменилась. Обновите раздел отчётности.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            admin = db.execute("SELECT role FROM users WHERE id=?", (admin_id,)).fetchone()
            if not admin or admin["role"] != "admin":
                raise ApiError(403, "Требуется роль администратора.")
            previous = db.execute("SELECT due FROM reporting_weeks WHERE week=?", (week,)).fetchone()
            current = previous["due"] if previous else None
            if action == "reschedule":
                if current == due:
                    return {"changed": False}
                db.execute("INSERT INTO reporting_weeks VALUES(?,?) "
                           "ON CONFLICT(week) DO UPDATE SET due=excluded.due", (week, due))
                db.execute("DELETE FROM report_reminders WHERE week=?", (week,))
                text = (f"Срок отчётности изменён: {current} → {due}." if current
                        else f"Назначен срок отчётности: {due}.")
            else:
                text = "Администратор просит заполнить отчётность."
                due = current
                if due:
                    text += f" Срок: {due}."
            recipients = db.execute("""
                SELECT chats.chat FROM users LEFT JOIN chats ON chats.owner=users.id
                WHERE users.role IN ('manager', 'director') AND (? OR NOT EXISTS (
                    SELECT 1 FROM report_submissions WHERE week=? AND owner=users.id
                ))
            """, (action == "reschedule", week)).fetchall()

        text += f"\nОтчётная неделя с {week}."
        if action == "remind":
            text += "\nПроверьте статусы и нажмите «Сдать отчёт» в кабинете."
        result = {"changed": action == "reschedule", "sent": 0, "failed": 0, "unreachable": 0}
        for recipient in recipients:
            if recipient["chat"] is None:
                result["unreachable"] += 1
                continue
            try:
                self.send(recipient["chat"], text, button=True)
                result["sent"] += 1
            except Exception as error:
                logging.warning("Ошибка рассылки отчётности (%s): %s", type(error).__name__, error)
                result["failed"] += 1
        return result

    def send_summary(self, user_id, chat):
        state = self.state(user_id)
        if not state["user"] or state["user"]["role"] != "ceo":
            self.send(chat, "Команда доступна CEO.")
            return
        pilots = [item for item in state["items"]
                  if item["kind"] == "pilot" and item["status"] != "Завершён"]
        people = state["reporting"]["participants"]
        submitted = sum(bool(person["submitted_at"]) for person in people)
        reporting = f"Отчётность за неделю: {submitted} из {len(people)} руководителей сдали."
        if not pilots:
            self.send(chat, "Активных пилотов сейчас нет.\n" + reporting, button=True)
            return
        today = self.today().date().isoformat()
        counts = {status: sum(item["status"] == status for item in pilots)
                  for status in STATUSES[:-1]}
        lines = [f"Пульс недели · активные пилоты ({len(pilots)})",
                 f"🔴 Заблокировано: {counts['Заблокирован']} · "
                 f"🟠 Под риском: {counts['Под риском']} · "
                 f"🟢 По плану: {counts['По плану']}", ""]
        priorities = {"Заблокирован": 0, "Под риском": 1, "По плану": 2}
        icons = {"Заблокирован": "🔴", "Под риском": "🟠", "По плану": "🟢"}
        for item in sorted(pilots, key=lambda item: (
                priorities[item["status"]], item["due"], item["title"]))[:8]:
            overdue = " · просрочен" if item["due"] < today else ""
            title = " ".join(item["title"].split())[:100]
            department = " ".join(item["department"].split())[:50]
            lines.append(f"{icons[item['status']]} {title}"
                         + (f" · {department}" if department else ""))
            lines.append(f"{item['stage']} · до {item['due']}{overdue}")
        if len(pilots) > 8:
            lines.append(f"Ещё {len(pilots) - 8} — в Mini App.")
        lines.extend(["", reporting])
        self.send(chat, "\n".join(lines), button=True)

    def bot(self, method, **payload):
        request = Request(f"https://api.telegram.org/bot{self.token}/{method}",
                          data=json.dumps(payload).encode(),
                          headers={"Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=35 if method == "getUpdates" else 8) as response:
                result = json.load(response)
        except HTTPError as error:
            description = ""
            try:
                body = json.loads(error.read().decode("utf-8", errors="replace"))
                description = body.get("description", "")
            except Exception:
                pass
            raise RuntimeError(description or f"HTTP {error.code}") from None
        if not result["ok"]:
            raise RuntimeError(result.get("description") or "Telegram API rejected the request")
        return result["result"]

    def app_button(self, text, screen=""):
        url = self.url + (f"?s={screen}" if screen else "")
        return {"text": text, "web_app": {"url": url}}

    def start_keyboard(self, role=None):
        rows = [[self.app_button("📊 Открыть Пульс недели")]]
        if role in ("ceo", "admin"):
            rows.append([self.app_button("📈 Дашборд", "dashboard"), self.app_button("🎯 Пилоты", "pilots")])
        else:
            rows.append([self.app_button("✍️ Сдать отчёт", "report"), self.app_button("🎯 Пилоты", "pilots")])
        rows.append([self.app_button("📌 Задачи", "tasks"), self.app_button("📋 Поручения", "orders")])
        rows.append([self.app_button("📅 Календарь", "subscribe")])
        return {"inline_keyboard": rows}

    def set_chat_menu(self, chat_id):
        try:
            self.bot("setChatMenuButton", chat_id=chat_id, menu_button={
                "type": "web_app", "text": "Пульс недели", "web_app": {"url": self.url},
            })
        except Exception as error:
            logging.warning("Не удалось обновить меню чата (%s)", type(error).__name__)

    def setup_commands(self):
        try:
            self.bot("setMyCommands", commands=[
                {"command": "app", "description": "Открыть Пульс недели"},
                {"command": "start", "description": "Начать"},
                {"command": "summary", "description": "Сводка для CEO"},
            ])
        except Exception as error:
            logging.warning("Не удалось обновить меню команд (%s)", type(error).__name__)

    def send(self, chat, text, button=False, keyboard=None):
        markup = {}
        if keyboard is not None:
            markup["reply_markup"] = keyboard
        elif button:
            markup["reply_markup"] = {"inline_keyboard": [[
                {"text": "Открыть Пульс недели", "web_app": {"url": self.url}}
            ]]}
        try:
            self.bot("sendMessage", chat_id=chat, text=text, **markup)
        except RuntimeError as error:
            # Если Telegram не принимает web_app-кнопку (например, домен ещё не
            # привязан в BotFather), доставляем хотя бы текст без клавиатуры.
            if not markup:
                raise
            logging.warning("Кнопка отклонена, повторяю без клавиатуры (%s)", error)
            self.bot("sendMessage", chat_id=chat, text=text)

    def poll(self):
        while True:
            try:
                updates = self.bot("getUpdates", offset=self.offset, timeout=25,
                                   allowed_updates=["message"])
                for update in updates:
                    try:
                        self.on_message(update.get("message", {}))
                    except Exception as error:
                        logging.warning("Ошибка обработки команды (%s)", type(error).__name__)
                    self.offset = update["update_id"] + 1
            except Exception as error:
                logging.warning("Ошибка опроса Telegram (%s)", type(error).__name__)
                time.sleep(5)

    def on_message(self, message):
        chat = message.get("chat", {})
        text = message.get("text", "").split()
        if chat.get("type") != "private" or not text:
            return
        command = text[0].split("@")[0]
        owner = str(message.get("from", {}).get("id"))
        if command == "/summary":
            self.send_summary(owner, chat["id"])
            return
        if command not in ("/start", "/app"):
            return
        with self.db() as db:
            db.execute("INSERT OR REPLACE INTO chats VALUES(?,?)", (owner, chat["id"]))
            row = db.execute("SELECT role FROM users WHERE id=?", (owner,)).fetchone()
        role = row["role"] if row else None
        self.set_chat_menu(chat["id"])
        hint = "Выберите раздел — откроется сразу в нужном месте." if role else "Заполните заявку в приложении — администратор подтвердит роль."
        self.send(chat["id"],
                  f"👋 Пульс недели · проекты, задачи и сроки\nВаш Telegram ID: {owner}\n\n{hint}",
                  keyboard=self.start_keyboard(role))

    def remind(self, now):
        if now.hour < 9:
            return
        with self.db() as db:
            rows = db.execute("""
                SELECT items.*, chats.chat FROM items JOIN chats USING(owner)
                JOIN users ON users.id = items.owner WHERE users.role IN ('manager', 'director')
                AND NOT EXISTS (SELECT 1 FROM task_deletions WHERE item_id=items.id)
            """).fetchall()
        for row in rows:
            entry = json.loads(row["payload"])
            days = (date.fromisoformat(entry["due"]) - now.date()).days
            if days > 1 or entry["status"] == "Завершён":
                continue
            milestone = {1: "Завтра срок", 0: "Сегодня срок"}.get(days, "Срок прошёл")
            try:
                with self.db() as db:
                    db.execute("BEGIN IMMEDIATE")
                    current = db.execute("""
                        SELECT payload FROM items WHERE id=?
                        AND NOT EXISTS (SELECT 1 FROM task_deletions WHERE item_id=items.id)
                    """,
                                         (row["id"],)).fetchone()
                    if not current or current["payload"] != row["payload"]:
                        continue
                    inserted = db.execute("INSERT OR IGNORE INTO reminders VALUES(?,?,?)",
                                          (row["id"], entry["due"], milestone))
                    if inserted.rowcount:
                        self.send(row["chat"],
                                  f"{milestone}\n{entry['title']}\nСрок: {entry['due']}",
                                  button=True)
            except Exception as error:
                logging.warning("Ошибка напоминания для записи %s (%s)",
                                row["id"], type(error).__name__)
        self.remind_reports(now)

    def remind_reports(self, now):
        week = self.week_start(now)
        with self.db() as db:
            row = db.execute("SELECT due FROM reporting_weeks WHERE week=?", (week,)).fetchone()
            if not row:
                return
            due = date.fromisoformat(row["due"])
            days = (due - now.date()).days
            if days > 1 or days < -1:
                return
            milestone = {1: "Завтра срок отчёта", 0: "Сегодня срок отчёта",
                         -1: "Срок отчёта прошёл"}[days]
            recipients = db.execute("""
                SELECT users.id, chats.chat FROM users JOIN chats ON chats.owner = users.id
                WHERE users.role IN ('manager', 'director') AND NOT EXISTS (
                    SELECT 1 FROM report_submissions WHERE week=? AND owner = users.id
                )
            """, (week,)).fetchall()
            pending = []
            for person in recipients:
                inserted = db.execute(
                    "INSERT OR IGNORE INTO report_reminders VALUES(?,?,?,?)",
                    (week, person["id"], milestone, now.isoformat(timespec="seconds")),
                )
                if inserted.rowcount:
                    pending.append(person["chat"])
        for chat in pending:
            self.notify(chat, f"📊 {milestone}\nСрок отчётности: {row['due']}.\n"
                              "Проверьте задачи и пилоты и нажмите «Сдать отчёт» в приложении.")

    def scheduler(self):
        while True:
            try:
                self.remind(self.today())
            except Exception:
                logging.exception("Ошибка проверки сроков")
            time.sleep(60)


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, payload, content_type="application/json; charset=utf-8",
                attachment=None):
        if isinstance(payload, dict):
            payload = json.dumps(payload, ensure_ascii=False).encode()
        elif isinstance(payload, str):
            payload = payload.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        if attachment:
            self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(payload)

    def handle_request(self):
        path = urlsplit(self.path).path
        files = {
            "/": ("index.html", "text/html"),
            "/app.js": ("app.js", "text/javascript"),
            "/style.css": ("style.css", "text/css"),
        }
        try:
            if self.command == "GET" and path in files:
                name, content_type = files[path]
                return self.respond(200, (ROOT / "web" / name).read_bytes(),
                                    content_type + "; charset=utf-8")
            if (self.command == "GET" and path.startswith("/calendar/")
                    and path.endswith(".ics")):
                token = path[len("/calendar/"):-4]
                payload = self.server.pulse.calendar_by_token(token)
                return self.respond(200, payload, "text/calendar; charset=utf-8")
            if self.command == "GET" and path == "/api/calendar":
                pulse = self.server.pulse
                user_id = telegram(self.headers.get("X-Telegram-Init-Data", ""),
                                   pulse.token, time.time())
                raw = parse_qs(urlsplit(self.path).query).get("item", [""])[0]
                item_id = int(raw) if raw.isdigit() else None
                payload = pulse.calendar(user_id, item_id)
                return self.respond(200, payload, "text/calendar; charset=utf-8",
                                    attachment="weekly-pulse.ics")
            actions = {"/api/items": Pulse.save, "/api/items/delete": Pulse.delete_task,
                       "/api/comments": Pulse.add_comment,
                       "/api/calendar/token": Pulse.calendar_token,
                       "/api/comments/edit": Pulse.edit_comment,
                       "/api/comments/delete": Pulse.delete_comment,
                       "/api/reporting/draft": Pulse.save_draft,
                       "/api/register": Pulse.register,
                       "/api/roles": Pulse.assign_role,
                       "/api/users/delete": Pulse.delete_user,
                       "/api/reporting": Pulse.notify_reporting, "/api/reporting/submit": Pulse.submit_report, "/api/export": Pulse.export}
            if not ((self.command == "GET" and path == "/api/state") or
                    (self.command == "POST" and path in actions)):
                raise ApiError(404, "Страница не найдена.")
            pulse = self.server.pulse
            user_id = telegram(self.headers.get("X-Telegram-Init-Data", ""),
                               pulse.token, time.time())
            if self.command == "GET":
                return self.respond(200, pulse.state(user_id))
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 16384:
                    raise ValueError()
                body = json.loads(self.rfile.read(size))
            except ValueError:
                raise ApiError(400, "Некорректный запрос.") from None
            if not isinstance(body, dict):
                raise ApiError(400, "Ожидается объект JSON.")
            result = actions[path](pulse, user_id, body)
            if path == "/api/export":
                return self.respond(200, result,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    attachment="weekly-pulse.xlsx")
            if path == "/api/items":
                result = {"id": result}
            self.respond(200, result if result is not None else {"ok": True})
        except ApiError as error:
            self.respond(error.status, {"error": str(error)})
        except Exception:
            logging.exception("Ошибка HTTP")
            self.respond(500, {"error": "Ошибка сервера."})

    do_GET = handle_request
    do_POST = handle_request


def load_config(path=None, users_json=None):
    config_path = Path(path) if path else ROOT / "config.local.json"
    if config_path.exists():
        config = json.loads(config_path.read_text(encoding="utf-8"))
    else:
        config = {"timezone": "Europe/Moscow", "users": {}}
    config.setdefault("timezone", "Europe/Moscow")
    config.setdefault("users", {})
    raw = users_json if users_json is not None else os.environ.get("PULSE_USERS", "")
    if raw and raw.strip():
        extra = json.loads(raw)
        if not isinstance(extra, dict):
            raise ValueError("PULSE_USERS должен быть JSON-объектом")
        config["users"].update(extra)
    return config


def webapp_url(env=None):
    env = env or os.environ
    url = (env.get("WEBAPP_URL") or "").rstrip("/")
    if not url and env.get("FLY_APP_NAME"):
        url = f"https://{env['FLY_APP_NAME']}.fly.dev"
    return url


def main():
    config = load_config(os.environ.get("PULSE_CONFIG"), os.environ.get("PULSE_USERS"))
    url = webapp_url(os.environ)
    parsed = urlsplit(url)
    if not url or parsed.scheme != "https" or not parsed.hostname or parsed.path or parsed.query or parsed.fragment:
        raise SystemExit("WEBAPP_URL должен содержать HTTPS-адрес приложения в корне домена.")
    token = os.environ.get("BOT_TOKEN", "")
    if not token:
        raise SystemExit("BOT_TOKEN не задан.")
    pulse = Pulse(os.environ.get("PULSE_DB", ROOT / "pulse.sqlite3"), config,
                  token, url)
    pulse.setup_commands()
    server = ThreadingHTTPServer((os.environ.get("HOST", "127.0.0.1"),
                                  int(os.environ.get("PORT", "8080"))), Handler)
    server.pulse = pulse
    for worker in (pulse.poll, pulse.scheduler):
        threading.Thread(target=worker, daemon=True).start()
    logging.info("HTTP-сервер запущен на %s:%s", *server.server_address)
    server.serve_forever()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
