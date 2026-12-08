import json
import os
import tempfile
import unittest
from pathlib import Path

import app


class ConfigTest(unittest.TestCase):
    def test_missing_file_returns_defaults(self):
        with tempfile.TemporaryDirectory() as folder:
            config = app.load_config(Path(folder) / "missing.json", "")
        self.assertEqual(config["timezone"], "Europe/Moscow")
        self.assertEqual(config["users"], {})

    def test_users_env_merges_and_overrides(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "config.json"
            path.write_text(json.dumps({
                "timezone": "Europe/Moscow",
                "users": {"1": {"name": "Старый", "role": "manager"}},
            }), encoding="utf-8")
            config = app.load_config(path, json.dumps({
                "1": {"name": "Новый", "role": "admin"},
                "2": {"name": "Второй", "role": "ceo"},
            }))
        self.assertEqual(config["users"]["1"]["role"], "admin")
        self.assertEqual(config["users"]["2"]["name"], "Второй")

    def test_users_env_must_be_object(self):
        with self.assertRaises(ValueError):
            app.load_config(None, '["not", "object"]')

    def test_fly_url_fallback(self):
        self.assertEqual(
            app.webapp_url({"FLY_APP_NAME": "weekly-pulse-demo"}),
            "https://weekly-pulse-demo.fly.dev",
        )

    def test_explicit_webapp_url_wins(self):
        self.assertEqual(
            app.webapp_url({"FLY_APP_NAME": "demo", "WEBAPP_URL": "https://pulse.example.com/"}),
            "https://pulse.example.com",
        )


if __name__ == "__main__":
    unittest.main()
