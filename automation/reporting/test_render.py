"""Local, synthetic end-to-end report smoke test. Never contacts a live system."""
import io
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from PIL import Image
from docx import Document
import fitz

from worker import render


class RenderTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("soffice"), "LibreOffice required for PDF smoke test")
    def test_word_pdf_photos_and_overflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            image = Image.new("RGB", (160, 100), (22, 64, 111))
            logo = root / "synthetic-logo.png"
            image.save(logo)
            data = io.BytesIO()
            image.save(data, format="PNG")
            raw = data.getvalue()
            brand = {
                "club_id": "synthetic-club", "club_name": "Synthetic Test Club",
                "hierarchy": "Synthetic District", "international_logo": str(logo),
                "district_logo": str(logo), "chair": "Test Chair",
                "secretary": "Test Secretary", "president": "Test President",
            }
            snapshot = {
                "club_id": "synthetic-club", "read_at": "2026-12-21T09:00:00+05:30",
                "source": "SYNTHETIC TEST FIXTURE ONLY", "members": [{"status": "active"}],
                "crm": [{"id": "crm-001", "club_id": "synthetic-club",
                         "title": "Synthetic linked service", "date": "2026-08-01",
                         "lions_report_id": "TEST-001",
                         "photos": ["fixture://photo-1", "fixture://photo-1"]}],
                "portal": [],
            }
            for i in range(1, 32):
                p = {
                    "club_id": "synthetic-club", "service_activity_id": f"TEST-{i:03}",
                    "title": f"Synthetic service {i}", "end_date": "2026-08-01",
                    "status": "Draft" if i == 31 else "Reported",
                    "report_complete": i != 31, "people_served": 10,
                    "total_volunteers": 2, "total_volunteer_hours": 4,
                }
                if i == 1:
                    p["activity_id"] = "crm-001"
                snapshot["portal"].append(p)
            count = []
            def load(url):
                count.append(url)
                return io.BytesIO(raw)
            result = render(snapshot, brand, "2026-07-01", "2027-06-30", root, load)
            self.assertEqual(result["records"], 31)
            self.assertEqual(result["reported"], 30)
            self.assertEqual(result["totals"]["People served (known subtotal)"], "300")
            self.assertEqual(result["photos"], 1)
            self.assertEqual(count, ["fixture://photo-1"])
            pack = Document(root / "44-form-pack.docx")
            self.assertEqual(len(pack.inline_shapes), 1)
            self.assertTrue((root / "supplementary-activities.docx").exists())
            subprocess.run(
                ["soffice", f"-env:UserInstallation=file://{root / 'lo-profile'}",
                 "--headless", "--convert-to", "pdf", "--outdir", str(root),
                 *(str(p) for p in root.glob("*.docx"))],
                check=True, capture_output=True, timeout=180,
            )
            with fitz.open(root / "44-form-pack.pdf") as pdf:
                self.assertEqual(len(pdf), 44)
                for page in pdf:
                    self.assertAlmostEqual(page.rect.width, 595.28, delta=1)
                    self.assertAlmostEqual(page.rect.height, 841.89, delta=1)
            with fitz.open(root / "master-report.pdf") as pdf:
                self.assertGreaterEqual(len(pdf), 2)
                self.assertIn("TEST-031", "".join(page.get_text() for page in pdf))


if __name__ == "__main__":
    unittest.main()
