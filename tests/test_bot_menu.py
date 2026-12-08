import tempfile
import unittest
from pathlib import Path

from app import Pulse


class BotMenuTest(unittest.TestCase):
    def make_pulse(self, users):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        config = {"timezone": "Europe/Moscow", "users": users}
        return Pulse(Path(folder.name) / "pulse.sqlite3", config, "123:test", "https://pulse.example.com")

    def test_manager_start_has_report_and_menu_button(self):
        pulse = self.make_pulse({
            "1002": {"name": "Мария", "role": "manager", "department": "Розница"},
        })
        calls = []

        def fake_bot(method, **payload):
            calls.append((method, payload))
            return {"ok": True, "result": True}

        pulse.bot = fake_bot
        pulse.on_message({
            "chat": {"id": 555, "type": "private"},
            "from": {"id": "1002"},
            "text": "/start",
        })

        menu = next(payload for method, payload in calls if method == "setChatMenuButton")
        self.assertEqual(menu["menu_button"]["type"], "web_app")
        self.assertEqual(menu["menu_button"]["web_app"]["url"], "https://pulse.example.com")

        sent = next(payload for method, payload in calls if method == "sendMessage")
        buttons = sent["reply_markup"]["inline_keyboard"]
        labels = [button["text"] for row in buttons for button in row]
        self.assertTrue(any("отчёт" in label.lower() for label in labels))
        self.assertTrue(any("Пилоты" in label for label in labels))
        self.assertTrue(any(button["web_app"]["url"].endswith("?s=report") for row in buttons for button in row))

    def test_ceo_start_has_dashboard(self):
        pulse = self.make_pulse({
            "1004": {"name": "Сергей", "role": "ceo", "department": "Правление"},
        })
        calls = []
        pulse.bot = lambda method, **payload: (calls.append((method, payload)) or {"ok": True, "result": True})
        pulse.on_message({
            "chat": {"id": 777, "type": "private"},
            "from": {"id": "1004"},
            "text": "/app",
        })
        sent = next(payload for method, payload in calls if method == "sendMessage")
        labels = [button["text"] for row in sent["reply_markup"]["inline_keyboard"] for button in row]
        self.assertTrue(any("Дашборд" in label for label in labels))
        self.assertFalse(any("сдать отчёт" in label.lower() for label in labels))


if __name__ == "__main__":
    unittest.main()
