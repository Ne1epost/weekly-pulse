import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PrototypeTest(unittest.TestCase):
    def setUp(self):
        self.html = (ROOT / "prototype.html").read_text(encoding="utf-8")

    def test_prototype_covers_key_screens(self):
        for marker in ("Моя неделя", "Пилоты", "Дашборд", "Отдел", "Комментарии",
                       "Черновик", "Календарь", "Подписка на календарь", "Pulse Dark",
                       "Меню бота", "На весь экран", "Cloudflare", "Начальник управления", "Мои статусы", "Завершённые"):
            self.assertIn(marker, self.html)

    def test_desktop_prototype_layout(self):
        html = (ROOT / "prototype-desktop.html").read_text(encoding="utf-8")
        for marker in ("Дашборд", "Требует внимания", "Пилоты", "Сайдбар", "Liquid glass",
                       "На весь экран", "Бот-меню"):
            self.assertIn(marker, html)
        self.assertNotIn("<script src=", html)

    def test_prototype_is_self_contained(self):
        self.assertNotIn("<script src=", self.html)
        self.assertNotIn('rel="stylesheet"', self.html)
        self.assertNotIn("<img ", self.html)


if __name__ == "__main__":
    unittest.main()
