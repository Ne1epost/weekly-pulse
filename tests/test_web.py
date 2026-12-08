import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class WebShellTest(unittest.TestCase):
    def test_wide_mode_markup(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "web" / "style.css").read_text(encoding="utf-8")
        js = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        for marker in ("sidebar", "rotate", "wideBtn", "widebar", "rotateRetry"):
            self.assertIn(marker, html)
        for marker in ("kpi-grid", "wb-search", "week-strip", "wb-suggest", "report-submit"):
            self.assertIn(marker, css + js)
        for marker in ("enterWideMode", "requestFullscreen", "lockOrientation", "syncWide"):
            self.assertIn(marker, js)
        self.assertIn("body.wide", css)


if __name__ == "__main__":
    unittest.main()
