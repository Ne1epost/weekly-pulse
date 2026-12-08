import hashlib
import hmac
import json
import os
import tempfile
import time
import unittest
from datetime import datetime
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import app


def init_data(user_id, token="123:test", auth_date=None):
    fields = {
        "auth_date": str(int(time.time()) if auth_date is None else int(auth_date)),
        "user": json.dumps({"id": user_id}, ensure_ascii=False),
    }
    check = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    secret = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    digest = hmac.new(secret, check.encode(), hashlib.sha256).hexdigest()
    return urlencode({**fields, "hash": digest})


CONFIG = {
    "timezone": "Europe/Moscow",
    "users": {
        "1001": {"name": "Анна", "role": "admin", "department": "Администрация"},
        "1002": {"name": "Мария", "role": "manager", "department": "Розница"},
        "1003": {"name": "Олег", "role": "manager", "department": "Малый бизнес"},
        "1004": {"name": "Сергей", "role": "ceo", "department": "Правление"},
    },
}


class PulseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.pulse = app.Pulse(
            os.path.join(self.tmp.name, "pulse.sqlite3"),
            CONFIG,
            "123:test",
            "https://pulse.example.com",
        )
        self.sent = []
        self.pulse.send = lambda chat, text, button=False: self.sent.append((chat, text))

    def tearDown(self):
        self.tmp.cleanup()

    def connect(self, owner, chat):
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO chats VALUES(?,?)", (owner, chat))

    def task(self, owner="1002", **overrides):
        body = {"kind": "task", "title": "Задача", "due": "2026-12-30", "status": "По плану"}
        body.update(overrides)
        return self.pulse.save(owner, body)

    def pilot(self, owner="1002", **overrides):
        body = {
            "kind": "pilot", "title": "Пилот", "due": "2026-12-30", "status": "По плану",
            "goal": "Цель", "criteria": "Критерий", "stage": "Подготовка",
        }
        body.update(overrides)
        return self.pulse.save(owner, body)

    # ── авторизация ────────────────────────────────────────────

    def test_init_data_roundtrip(self):
        data = init_data(1002)
        self.assertEqual(app.telegram(data, "123:test", time.time()), "1002")

    def test_init_data_rejects_tampering(self):
        data = init_data(1002).replace("hash=", "hash=0")
        with self.assertRaises(app.ApiError) as ctx:
            app.telegram(data, "123:test", time.time())
        self.assertEqual(ctx.exception.status, 401)

    def test_init_data_rejects_expired_and_future(self):
        now = time.time()
        with self.assertRaises(app.ApiError):
            app.telegram(init_data(1002, auth_date=now - 90000), "123:test", now)
        with self.assertRaises(app.ApiError):
            app.telegram(init_data(1002, auth_date=now + 3600), "123:test", now)

    # ── права и валидация ──────────────────────────────────────

    def test_manager_cannot_create_order(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.save("1002", {
                "kind": "order", "title": "Поручение", "due": "2026-12-30",
                "status": "По плану", "ownerId": "1003",
            })
        self.assertEqual(ctx.exception.status, 403)

    def test_ceo_creates_order_for_manager(self):
        item_id = self.pulse.save("1004", {
            "kind": "order", "title": "Поручение", "due": "2026-12-30",
            "status": "По плану", "ownerId": "1002",
        })
        state = self.pulse.state("1002")
        self.assertEqual([item["title"] for item in state["items"]], ["Поручение"])
        self.assertEqual(state["items"][0]["id"], item_id)

    def test_ceo_cannot_edit_foreign_pilot(self):
        item_id = self.pilot("1002")
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.save("1004", {
                "id": item_id, "kind": "pilot", "title": "Новое", "due": "2026-12-30",
                "status": "По плану", "goal": "Цель", "criteria": "Критерий", "stage": "Подготовка",
            })
        self.assertEqual(ctx.exception.status, 403)

    def test_due_date_is_required(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.task(due="30.12.2026")
        self.assertEqual(ctx.exception.status, 400)

    def test_negative_actual_rejected(self):
        with self.assertRaises(app.ApiError):
            self.pilot(metric="Заказы", actual="-1", target="10")

    def test_pilot_completion_consistency(self):
        with self.assertRaises(app.ApiError):
            self.pilot(status="Завершён", stage="Проверка")

    # ── история и архив ────────────────────────────────────────

    def test_update_keeps_history(self):
        item_id = self.task(title="Первая")
        self.pulse.save("1002", {
            "id": item_id, "kind": "task", "title": "Вторая", "due": "2026-12-30",
            "status": "Под риском", "note": "изменилось",
        })
        item = self.pulse.state("1002")["items"][0]
        self.assertEqual(item["title"], "Вторая")
        self.assertEqual(len(item["history"]), 2)
        self.assertEqual(item["history"][0]["title"], "Вторая")

    def test_delete_requires_comment_and_hides_from_active(self):
        item_id = self.task()
        with self.assertRaises(app.ApiError):
            self.pulse.delete_task("1002", {"id": item_id, "comment": " "})
        self.pulse.delete_task("1002", {"id": item_id, "comment": "дубль"})
        state = self.pulse.state("1002")
        self.assertEqual(state["items"], [])
        self.assertEqual(len(state["archived"]), 1)
        self.assertEqual(state["archived"][0]["deletion"]["comment"], "дубль")

    def test_manager_cannot_delete_foreign_task(self):
        item_id = self.task("1003")
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.delete_task("1002", {"id": item_id, "comment": "чужое"})
        self.assertEqual(ctx.exception.status, 403)

    def test_deleted_task_is_hidden_from_ceo(self):
        item_id = self.task()
        self.pulse.delete_task("1002", {"id": item_id, "comment": "дубль"})
        self.assertEqual(self.pulse.state("1004")["items"], [])

    # ── роли ───────────────────────────────────────────────────

    def test_last_admin_cannot_demote_self(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.assign_role("1001", {"id": "1001", "role": "ceo"})
        self.assertEqual(ctx.exception.status, 409)

    def test_role_can_change_when_another_admin_exists(self):
        self.pulse.assign_role("1001", {"id": "1002", "role": "admin"})
        self.pulse.assign_role("1001", {"id": "1001", "role": "ceo"})
        self.assertEqual(self.pulse.state("1001")["user"]["role"], "ceo")

    # ── отчётность ─────────────────────────────────────────────

    def test_report_submit_is_idempotent(self):
        week = self.pulse.week_start()
        self.pulse.submit_report("1002", {"week": week})
        first = self.pulse.state("1002")["reporting"]["participants"][0]["submitted_at"]
        self.pulse.submit_report("1002", {"week": week})
        second = self.pulse.state("1002")["reporting"]["participants"][0]["submitted_at"]
        self.assertEqual(first, second)

    def test_submit_stores_3_3(self):
        week = self.pulse.week_start()
        notes = {"done": ["Закрыли пилот", "Наняли двоих", "Согласовали бюджет"],
                 "next": ["Запустить доставку", "Проверить SLA", "Подготовить отчёт"]}
        self.pulse.submit_report("1002", {"week": week, "notes": notes})
        participant = self.pulse.state("1002")["reporting"]["participants"][0]
        self.assertEqual(participant["notes"], notes)

    def test_ceo_sees_3_3_of_managers(self):
        week = self.pulse.week_start()
        notes = {"done": ["A", "B", "C"], "next": ["D", "E", "F"]}
        self.pulse.submit_report("1002", {"week": week, "notes": notes})
        participants = self.pulse.state("1004")["reporting"]["participants"]
        person = next(item for item in participants if item["name"] == "Мария")
        self.assertEqual(person["notes"], notes)
        other = next(item for item in participants if item["name"] == "Олег")
        self.assertIsNone(other["notes"])

    def test_submit_requires_all_six_notes(self):
        week = self.pulse.week_start()
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.submit_report("1002", {
                "week": week, "notes": {"done": ["A", "B"], "next": ["D", "E", "F"]},
            })
        self.assertEqual(ctx.exception.status, 400)
        with self.assertRaises(app.ApiError):
            self.pulse.submit_report("1002", {
                "week": week, "notes": {"done": ["A", "", "C"], "next": ["D", "E", "F"]},
            })

    def test_note_length_limited(self):
        week = self.pulse.week_start()
        with self.assertRaises(app.ApiError):
            self.pulse.submit_report("1002", {
                "week": week,
                "notes": {"done": ["x" * 301, "B", "C"], "next": ["D", "E", "F"]},
            })

    def test_resubmit_updates_notes_and_keeps_time(self):
        week = self.pulse.week_start()
        self.pulse.submit_report("1002", {
            "week": week, "notes": {"done": ["A", "B", "C"], "next": ["D", "E", "F"]},
        })
        first = self.pulse.state("1002")["reporting"]["participants"][0]["submitted_at"]
        second_notes = {"done": ["A2", "B2", "C2"], "next": ["D2", "E2", "F2"]}
        self.pulse.submit_report("1002", {"week": week, "notes": second_notes})
        state = self.pulse.state("1002")["reporting"]["participants"][0]
        self.assertEqual(state["submitted_at"], first)
        self.assertEqual(state["notes"], second_notes)

    def test_report_week_mismatch_rejected(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.submit_report("1002", {"week": "2000-01-03"})
        self.assertEqual(ctx.exception.status, 409)

    def test_only_manager_submits_report(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.submit_report("1004", {"week": self.pulse.week_start()})
        self.assertEqual(ctx.exception.status, 403)

    def test_admin_sees_all_managers_in_reporting(self):
        state = self.pulse.state("1001")
        names = {person["name"] for person in state["reporting"]["participants"]}
        self.assertEqual(names, {"Мария", "Олег"})

    # ── напоминания ────────────────────────────────────────────

    def test_reminder_sent_once_per_milestone(self):
        now = self.pulse.today().replace(hour=10, minute=0, second=0, microsecond=0)
        due = now.date().isoformat()
        item_id = self.task(due=due)
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO chats VALUES(?,?)", ("1002", 500))
        self.pulse.remind(now)
        self.pulse.remind(now)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("Сегодня срок", self.sent[0][1])
        self.assertTrue(item_id)

    # ── связь задач с пилотами ─────────────────────────────────

    def test_task_links_to_pilot(self):
        pilot_id = self.pilot(title="Пилот-Альфа")
        task_id = self.task(title="Задача", pilotId=pilot_id)
        state = self.pulse.state("1002")
        task = next(item for item in state["items"] if item["id"] == task_id)
        self.assertEqual(task["pilot"], {"id": pilot_id, "title": "Пилот-Альфа"})

    def test_task_rejects_foreign_pilot(self):
        pilot_id = self.pilot("1003")
        with self.assertRaises(app.ApiError) as ctx:
            self.task("1002", pilotId=pilot_id)
        self.assertEqual(ctx.exception.status, 400)

    def test_task_rejects_non_pilot(self):
        other_task = self.task(title="Не пилот")
        with self.assertRaises(app.ApiError):
            self.task(title="Задача", pilotId=other_task)

    def test_task_can_be_unlinked(self):
        pilot_id = self.pilot()
        task_id = self.task(pilotId=pilot_id)
        self.pulse.save("1002", {
            "id": task_id, "kind": "task", "title": "Задача", "due": "2026-12-30",
            "status": "По плану", "pilotId": "",
        })
        state = self.pulse.state("1002")
        task = next(item for item in state["items"] if item["id"] == task_id)
        self.assertNotIn("pilot", task)

    def test_task_update_without_pilot_keeps_link(self):
        pilot_id = self.pilot()
        task_id = self.task(pilotId=pilot_id)
        self.pulse.save("1002", {
            "id": task_id, "kind": "task", "title": "Задача", "due": "2026-12-30",
            "status": "Под риском",
        })
        state = self.pulse.state("1002")
        task = next(item for item in state["items"] if item["id"] == task_id)
        self.assertEqual(task["pilot"]["id"], pilot_id)

    def test_export_contains_pilot_column(self):
        import io
        import zipfile
        pilot_id = self.pilot(title="Пилот-Уникальный")
        self.task(title="Задача", pilotId=pilot_id)
        payload = self.pulse.export("1002", {})
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            sheet = archive.read("xl/worksheets/sheet1.xml")
        self.assertIn("Пилот-Уникальный".encode(), sheet)

    # ── комментарии ────────────────────────────────────────────

    def test_comment_appears_in_state(self):
        task_id = self.task(title="С комментарием")
        self.pulse.add_comment("1002", {"itemId": task_id, "text": "Беру в работу"})
        state = self.pulse.state("1002")
        item = next(entry for entry in state["items"] if entry["id"] == task_id)
        self.assertEqual(item["comments"][0]["text"], "Беру в работу")
        self.assertEqual(item["comments"][0]["author"], "Мария")

    def test_comment_can_be_edited_by_author(self):
        task_id = self.task()
        self.pulse.add_comment("1002", {"itemId": task_id, "text": "Черновик"})
        comment_id = self.pulse.state("1002")["items"][0]["comments"][0]["id"]
        self.pulse.edit_comment("1002", {"id": comment_id, "text": "Финальный текст"})
        comment = self.pulse.state("1002")["items"][0]["comments"][0]
        self.assertEqual(comment["text"], "Финальный текст")
        self.assertEqual(comment["author_id"], "1002")

    def test_comment_cannot_be_edited_by_other(self):
        task_id = self.task()
        self.pulse.add_comment("1002", {"itemId": task_id, "text": "Чужой"})
        comment_id = self.pulse.state("1002")["items"][0]["comments"][0]["id"]
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.edit_comment("1004", {"id": comment_id, "text": "Правка"})
        self.assertEqual(ctx.exception.status, 403)

    def test_admin_can_delete_any_comment(self):
        task_id = self.task()
        self.pulse.add_comment("1002", {"itemId": task_id, "text": "На удаление"})
        comment_id = self.pulse.state("1002")["items"][0]["comments"][0]["id"]
        self.pulse.delete_comment("1001", {"id": comment_id})
        self.assertEqual(self.pulse.state("1002")["items"][0]["comments"], [])

    def test_manager_cannot_delete_foreign_comment(self):
        task_id = self.task("1003")
        self.pulse.add_comment("1003", {"itemId": task_id, "text": "Чужой"})
        comment_id = self.pulse.state("1003")["items"][0]["comments"][0]["id"]
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.delete_comment("1002", {"id": comment_id})
        self.assertEqual(ctx.exception.status, 403)

    def test_comment_edit_length_limited(self):
        task_id = self.task()
        self.pulse.add_comment("1002", {"itemId": task_id, "text": "Текст"})
        comment_id = self.pulse.state("1002")["items"][0]["comments"][0]["id"]
        with self.assertRaises(app.ApiError):
            self.pulse.edit_comment("1002", {"id": comment_id, "text": "x" * 501})

    def test_manager_cannot_comment_foreign_item(self):
        task_id = self.task("1003")
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.add_comment("1002", {"itemId": task_id, "text": "чужое"})
        self.assertEqual(ctx.exception.status, 403)

    def test_comment_notifies_owner(self):
        self.connect("1002", 501)
        task_id = self.task(title="Задача с вопросом")
        self.pulse.add_comment("1004", {"itemId": task_id, "text": "Уточните, пожалуйста, срок"})
        messages = [text for chat, text in self.sent if chat == 501]
        self.assertTrue(any("Новый комментарий" in text and "Уточните" in text for text in messages))

    def test_comment_rejected_for_deleted_task(self):
        task_id = self.task()
        self.pulse.delete_task("1002", {"id": task_id, "comment": "дубль"})
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.add_comment("1002", {"itemId": task_id, "text": "поздно"})
        self.assertEqual(ctx.exception.status, 409)

    def test_comment_length_limited(self):
        task_id = self.task()
        with self.assertRaises(app.ApiError):
            self.pulse.add_comment("1002", {"itemId": task_id, "text": "x" * 501})
        with self.assertRaises(app.ApiError):
            self.pulse.add_comment("1002", {"itemId": task_id, "text": "   "})

    # ── черновики 3+3 ──────────────────────────────────────────

    def test_draft_saved_and_visible(self):
        week = self.pulse.week_start()
        notes = {"done": ["A", "", ""], "next": ["", "B", ""]}
        self.pulse.save_draft("1002", {"week": week, "notes": notes})
        participant = self.pulse.state("1002")["reporting"]["participants"][0]
        self.assertEqual(participant["draft"], notes)

    def test_submit_clears_draft(self):
        week = self.pulse.week_start()
        draft = {"done": ["A", "", ""], "next": ["", "B", ""]}
        final = {"done": ["A", "B", "C"], "next": ["D", "E", "F"]}
        self.pulse.save_draft("1002", {"week": week, "notes": draft})
        self.pulse.submit_report("1002", {"week": week, "notes": final})
        participant = self.pulse.state("1002")["reporting"]["participants"][0]
        self.assertIsNone(participant["draft"])
        self.assertEqual(participant["notes"], final)

    def test_only_manager_saves_draft(self):
        week = self.pulse.week_start()
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.save_draft("1004", {
                "week": week, "notes": {"done": ["A", "B", "C"], "next": ["D", "E", "F"]},
            })
        self.assertEqual(ctx.exception.status, 403)

    def test_draft_validation(self):
        week = self.pulse.week_start()
        with self.assertRaises(app.ApiError):
            self.pulse.save_draft("1002", {
                "week": week, "notes": {"done": ["A", "B"], "next": ["D", "E", "F"]},
            })
        with self.assertRaises(app.ApiError):
            self.pulse.save_draft("1002", {
                "week": week,
                "notes": {"done": ["x" * 301, "B", "C"], "next": ["D", "E", "F"]},
            })

    def test_draft_week_mismatch(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.save_draft("1002", {
                "week": "2000-01-03", "notes": {"done": ["A", "B", "C"], "next": ["D", "E", "F"]},
            })
        self.assertEqual(ctx.exception.status, 409)

    # ── уведомления ────────────────────────────────────────────

    def test_registration_notifies_admins(self):
        self.connect("1001", 900)
        self.pulse.register("1005", {"name": "Новый", "department": "Отдел", "role": "manager"})
        messages = [text for chat, text in self.sent if chat == 900]
        self.assertTrue(any("Новая заявка" in text and "Новый" in text for text in messages))

    def test_new_order_notifies_manager(self):
        self.connect("1002", 501)
        self.pulse.save("1004", {
            "kind": "order", "title": "Срочное поручение", "due": "2026-12-30",
            "status": "По плану", "ownerId": "1002",
        })
        messages = [text for chat, text in self.sent if chat == 501]
        self.assertTrue(any("Новое поручение" in text and "Срочное поручение" in text for text in messages))

    def test_order_notification_is_not_repeated_on_update(self):
        self.connect("1002", 501)
        item_id = self.pulse.save("1004", {
            "kind": "order", "title": "Поручение", "due": "2026-12-30",
            "status": "По плану", "ownerId": "1002",
        })
        self.sent.clear()
        self.pulse.save("1002", {
            "id": item_id, "kind": "order", "title": "Поручение", "due": "2026-12-31",
            "status": "Под риском", "note": "сдвинули срок",
        })
        self.assertEqual(self.sent, [])

    def test_order_without_chat_sends_nothing(self):
        self.pulse.save("1004", {
            "kind": "order", "title": "Без чата", "due": "2026-12-30",
            "status": "По плану", "ownerId": "1003",
        })
        self.assertEqual(self.sent, [])

    def test_report_reminders_are_deduplicated(self):
        week = self.pulse.week_start()
        today = self.pulse.today().date()
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO reporting_weeks VALUES(?,?)", (week, today.isoformat()))
        self.connect("1002", 501)
        self.connect("1003", 502)
        now = self.pulse.today().replace(hour=10, minute=0, second=0, microsecond=0)
        self.pulse.remind(now)
        self.pulse.remind(now)
        messages = [(chat, text) for chat, text in self.sent if "Срок отчётности" in text]
        self.assertEqual(len(messages), 2)
        self.assertEqual({chat for chat, _ in messages}, {501, 502})

    def test_report_reminder_skips_submitted(self):
        week = self.pulse.week_start()
        today = self.pulse.today().date()
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO reporting_weeks VALUES(?,?)", (week, today.isoformat()))
        self.connect("1002", 501)
        self.connect("1003", 502)
        self.pulse.submit_report("1003", {"week": week})
        now = self.pulse.today().replace(hour=10, minute=0, second=0, microsecond=0)
        self.pulse.remind(now)
        self.assertEqual([chat for chat, _ in self.sent], [501])

    def test_reschedule_clears_report_reminders(self):
        from datetime import timedelta
        week = self.pulse.week_start()
        today = self.pulse.today().date()
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO reporting_weeks VALUES(?,?)", (week, today.isoformat()))
        self.connect("1002", 501)
        now = self.pulse.today().replace(hour=10, minute=0, second=0, microsecond=0)
        self.pulse.remind(now)
        self.pulse.notify_reporting("1001", {
            "action": "reschedule", "due": (today + timedelta(days=1)).isoformat(), "week": week,
        })
        with self.pulse.db() as db:
            count = db.execute("SELECT COUNT(*) FROM report_reminders WHERE week=?", (week,)).fetchone()[0]
        self.assertEqual(count, 0)

    def test_notification_failure_does_not_break_requests(self):
        self.connect("1001", 900)
        self.connect("1002", 501)

        def boom(*args, **kwargs):
            raise RuntimeError("no network")

        self.pulse.send = boom
        self.pulse.register("1005", {"name": "Новый", "department": "Отдел", "role": "manager"})
        item_id = self.pulse.save("1004", {
            "kind": "order", "title": "Поручение", "due": "2026-12-30",
            "status": "По плану", "ownerId": "1002",
        })
        self.assertTrue(item_id)

    # ── календарь ──────────────────────────────────────────────

    def test_calendar_contains_item(self):
        self.task(title="Сдать отчёт, проверить; всё")
        payload = self.pulse.calendar("1002")
        self.assertTrue(payload.startswith("BEGIN:VCALENDAR"))
        self.assertIn("DTSTART;VALUE=DATE:20261230", payload)
        self.assertIn("Сдать отчёт\\, проверить\\; всё", payload)
        self.assertIn("TRIGGER:-P1D", payload)

    def test_calendar_can_filter_one_item(self):
        first = self.task(title="Первая запись")
        self.task(title="Вторая запись")
        payload = self.pulse.calendar("1002", first)
        self.assertIn("Первая запись", payload)
        self.assertNotIn("Вторая запись", payload)

    def test_calendar_includes_report_deadline_for_manager(self):
        week = self.pulse.week_start()
        today = self.pulse.today().date().isoformat()
        with self.pulse.db() as db:
            db.execute("INSERT OR REPLACE INTO reporting_weeks VALUES(?,?)", (week, today))
        payload = self.pulse.calendar("1002")
        self.assertIn("Сдать отчёт", payload)
        self.assertIn("pulse-report-", payload)

    def test_calendar_subscription_token(self):
        result = self.pulse.calendar_token("1002")
        self.assertTrue(result["url"].startswith("https://pulse.example.com/calendar/"))
        self.assertTrue(result["url"].endswith(".ics"))
        feed = self.pulse.calendar_by_token(result["token"])
        self.assertTrue(feed.startswith("BEGIN:VCALENDAR"))
        self.assertIn("X-WR-CALNAME", feed)

    def test_calendar_token_regeneration_invalidates_old(self):
        first = self.pulse.calendar_token("1002")
        second = self.pulse.calendar_token("1002")
        self.assertNotEqual(first["token"], second["token"])
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.calendar_by_token(first["token"])
        self.assertEqual(ctx.exception.status, 404)
        self.assertTrue(self.pulse.calendar_by_token(second["token"]).startswith("BEGIN:VCALENDAR"))

    def test_calendar_token_requires_role(self):
        self.pulse.register("1005", {"name": "Без роли", "department": "Отдел", "role": "manager"})
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.calendar_token("1005")
        self.assertEqual(ctx.exception.status, 403)

    def test_calendar_feed_by_unknown_token(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.calendar_by_token("x" * 32)
        self.assertEqual(ctx.exception.status, 404)

    def test_calendar_requires_confirmed_role(self):
        self.pulse.register("1005", {"name": "Без роли", "department": "Отдел", "role": "manager"})
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.calendar("1005")
        self.assertEqual(ctx.exception.status, 403)

    # ── экспорт ────────────────────────────────────────────────

    def test_export_returns_xlsx_package(self):
        self.task(title="Экспортируемая")
        payload = self.pulse.export("1002", {})
        self.assertTrue(payload.startswith(b"PK"))


if __name__ == "__main__":
    unittest.main()


class DirectorAndAdminTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.pulse = app.Pulse(
            os.path.join(self.tmp.name, "pulse.sqlite3"),
            CONFIG,
            "123:test",
            "https://pulse.example.com",
        )
        self.pulse.send = lambda chat, text, button=False: None

    def tearDown(self):
        self.tmp.cleanup()

    def task(self, owner="1002", **overrides):
        body = {"kind": "task", "title": "Задача", "due": "2026-12-30", "status": "По плану"}
        body.update(overrides)
        return self.pulse.save(owner, body)

    def test_director_can_create_and_submit(self):
        self.pulse.assign_role("1001", {"id": "1002", "role": "director"})
        self.task("1002")
        state = self.pulse.state("1002")
        self.assertTrue(any(item["title"] == "Задача" for item in state["items"]))
        state = self.pulse.state("1002")
        week = state["reporting"]["week"]
        self.pulse.submit_report("1002", {
            "week": week,
            "notes": {
                "done": ["A", "B", "C"],
                "next": ["D", "E", "F"],
            },
        })
        state = self.pulse.state("1002")
        self.assertTrue(state["reporting"]["participants"][0]["submitted_at"])

    def test_registration_only_allows_managers_and_directors(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.register("1005", {"name": "Новый", "department": "Отдел", "role": "ceo"})
        self.assertEqual(ctx.exception.status, 400)
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.register("1005", {"name": "Новый", "department": "Отдел", "role": "admin"})
        self.assertEqual(ctx.exception.status, 400)
        self.pulse.register("1005", {"name": "Новый", "department": "Отдел", "role": "director"})
        self.assertEqual(self.pulse.state("1005")["user"]["requested_role"], "director")

    def test_admin_deletes_participant_and_records(self):
        self.task("1002")
        self.pulse.delete_user("1001", {"id": "1002"})
        self.assertIsNone(self.pulse.state("1002")["user"])
        self.assertNotIn("1002", [user["id"] for user in self.pulse.state("1001")["users"]])

    def test_admin_cannot_delete_self(self):
        with self.assertRaises(app.ApiError) as ctx:
            self.pulse.delete_user("1001", {"id": "1001"})
        self.assertEqual(ctx.exception.status, 409)
