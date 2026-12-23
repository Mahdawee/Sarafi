#!/usr/bin/env python3
"""آزمون‌های هستهٔ گرافیکی/پایتونی مدیر لایسنس.

اجرا:
    python -m unittest -v test_core.py
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import license_core as core


class LicenseCoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.key = core.load_private_key()
        cls.public = core.load_public_key()

    def test_issue_and_verify_roundtrip(self) -> None:
        token, payload = core.issue_license(
            "مشتری آزمایشی", org="صرافی سلطانی", edition="pro", days=30,
            machine="ABCDE-12345-FGHIJ-67890", note="آزمون", private_key=self.key,
        )
        self.assertEqual(token.count("."), 2)
        self.assertTrue(token.startswith("v1."))
        self.assertEqual(payload["product"], core.PRODUCT)
        checked = core.verify_token(token, public_key=self.public, device_code="ABCDE-12345-FGHIJ-67890")
        self.assertEqual(checked["licensee"], "مشتری آزمایشی")
        self.assertEqual(checked["org"], "صرافی سلطانی")

    def test_tampered_token_is_rejected(self) -> None:
        token, _ = core.issue_license("مشتری", private_key=self.key)
        last = "A" if token[-1] != "A" else "B"
        with self.assertRaises(core.LicenseError):
            core.verify_token(token[:-1] + last, public_key=self.public)

    def test_expired_and_wrong_device_are_rejected(self) -> None:
        old = datetime.now(timezone.utc) - timedelta(days=10)
        token, _ = core.issue_license("منقضی", days=1, issued_at=old, private_key=self.key)
        with self.assertRaises(core.LicenseError):
            core.verify_token(token, public_key=self.public)
        token, _ = core.issue_license("دستگاه", days=30, machine="AAAAA-BBBBB-CCCCC-DDDDD", private_key=self.key)
        with self.assertRaises(core.LicenseError):
            core.verify_token(token, public_key=self.public, device_code="ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ")
        self.assertEqual(
            core.verify_token(token, public_key=self.public, device_code="AAAAA-BBBBB-CCCCC-DDDDD")["licensee"],
            "دستگاه",
        )

    def test_permanent_license_has_no_expiry(self) -> None:
        token, payload = core.issue_license("دائمی", days=0, private_key=self.key)
        self.assertIsNone(payload["expiresAt"])
        self.assertEqual(core.verify_token(token, public_key=self.public)["licensee"], "دائمی")

    def test_json_license_input(self) -> None:
        token, payload = core.issue_license("JSON", private_key=self.key)
        checked = core.verify_token(
            json.dumps({"token": token, "payload": payload}, ensure_ascii=False),
            public_key=self.public,
        )
        self.assertEqual(checked["licensee"], "JSON")

    def test_encrypted_backup_roundtrip(self) -> None:
        pem = core.PRIVATE_PEM.read_bytes()
        blob = core.backup_private_key(pem, "Strong-Pass-123")
        self.assertEqual(blob["format"], core.BACKUP_FORMAT)
        self.assertEqual(core.restore_private_key(blob, "Strong-Pass-123"), pem)
        with self.assertRaises(core.LicenseError):
            core.restore_private_key(blob, "wrong-pass")

    def test_write_license_and_registry(self) -> None:
        token, payload = core.issue_license("پرونده", private_key=self.key)
        with tempfile.TemporaryDirectory() as tmp:
            txt, js = core.write_license_files(token, payload, tmp)
            self.assertTrue(txt.exists())
            self.assertTrue(js.exists())
            self.assertIn(token, txt.read_text(encoding="utf-8"))
            registry = core.read_registry(tmp)
            self.assertEqual(registry[-1]["id"], payload["id"])
            self.assertEqual(registry[-1]["licensee"], "پرونده")

    @unittest.skipUnless(shutil.which("node"), "Node.js برای آزمون سازگاری نصب نیست")
    def test_node_cli_accepts_python_token_and_vice_versa(self) -> None:
        token, _ = core.issue_license("سازگاری", private_key=self.key)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "license.txt"
            path.write_text(token + "\n", encoding="utf-8")
            result = subprocess.run(
                ["node", "cli.mjs", "verify", str(path)],
                cwd=core.HERE, capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("سازگاری", result.stdout)

        issued = subprocess.run(
            ["node", "cli.mjs", "issue", "از نود", "0", "", "صرافی"],
            cwd=core.HERE, capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(issued.returncode, 0, issued.stderr)
        self.assertEqual(core.verify_token(issued.stdout.strip(), public_key=self.public)["licensee"], "از نود")


if __name__ == "__main__":
    unittest.main(verbosity=2)
