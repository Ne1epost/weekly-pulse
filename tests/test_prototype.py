import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PrototypeTest(unittest.TestCase):
    def setUp(self):
        self.html = (ROOT / "prototype.html").read_text(encoding="utf-8")

    def test_prototype_covers_key_screens(self):
        for marker in ("Моя неделя", "Пилоты", "Дашборд", "Отдел", "Комментарии",
                       "Черновик", "Календарь", "Подписка на календарь", "Pulse Dark"):
            self.assertIn(marker, self.html)

    def test_prototype_is_self_contained(self):
        self.assertNotIn("<script src=", self.html)
        self.assertNotIn('rel="stylesheet"', self.html)
        self.assertNotIn("<img ", self.html)


if __name__ == "__main__":
    unittest.main()
