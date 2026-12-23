#!/usr/bin/env python3
"""آزمون‌های هستهٔ پایتونی مدیر لایسنس.

این آزمون‌ها هرگز به کلید خصوصی واقعی پروژه وابسته نیستند: در `setUpClass`
یک جفت‌کلید آزمایشی موقت ساخته می‌شود. به همین دلیل هم روی CI (که
`keys/private.pem` در مخزن نیست) و هم روی دستگاه توسعه کامل اجرا می‌شوند.

اجرا:
    python -m unittest -v test_core.py
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

import license_core as core


def _pem_public(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )


class LicenseCoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # کلید آزمایشی موقت؛ هیچ‌وقت از کلید واقعی پروژه استفاده نمی‌شود
        # و هیچ فایلی در keys/ واقعی نوشته یا خوانده نمی‌شود.
        cls.tmp = tempfile.TemporaryDirectory(prefix="sarafi-license-test-")
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.workdir = Path(cls.tmp.name)
        cls.key = ec.generate_private_key(ec.SECP256R1())
        cls.pem_bytes = cls.key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        cls.public = cls.key.public_key()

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

        # دستکاری متن لایسنس (بدنهٔ payload)
        parts = token.split(".")
        i = len(parts[1]) // 2
        flipped = "B" if parts[1][i] == "A" else "A"
        tampered_body = f"{parts[0]}.{parts[1][:i]}{flipped}{parts[1][i + 1:]}.{parts[2]}"
        with self.assertRaises(core.LicenseError):
            core.verify_token(tampered_body, public_key=self.public)

        # دستکاری امضا: کاراکتر آخرِ b64url فقط ۲ بیت معنادار دارد،
        # پس جایگزینی باید با «Q» (مقدار ۱۶) انجام شود تا همیشه تغییر کند.
        last = "Q" if token[-1] == "A" else "A"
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

    def test_missing_private_key_raises_clear_error(self) -> None:
        absent = self.workdir / "no-such-key.pem"
        with self.assertRaises(core.LicenseError):
            core.load_private_key(absent)

    def test_encrypted_backup_roundtrip(self) -> None:
        blob = core.backup_private_key(self.pem_bytes, "Strong-Pass-123")
        self.assertEqual(blob["format"], core.BACKUP_FORMAT)
        self.assertEqual(core.restore_private_key(blob, "Strong-Pass-123"), self.pem_bytes)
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

    def test_owner_code_matches_app_config(self) -> None:
        """هَش کد owner باید در همهٔ ابزارها یکی باشد (config.ts، cli.mjs، ps1)."""
        config = core.HERE.parent / "src" / "license" / "config.ts"
        self.assertTrue(config.exists(), f"config.ts پیدا نشد: {config}")
        text = config.read_text(encoding="utf-8")
        m = re.search(r'OWNER_CODE_SHA256 = "([0-9a-f]{64})"', text)
        c = re.search(r'OWNER_CODE_CONTEXT = "([^"]+)"', text)
        self.assertIsNotNone(m, "OWNER_CODE_SHA256 در config.ts نیست")
        self.assertIsNotNone(c, "OWNER_CODE_CONTEXT در config.ts نیست")
        self.assertEqual(m.group(1), core.OWNER_CODE_SHA256)
        self.assertEqual(c.group(1), core.OWNER_CODE_CONTEXT)

        cli = (core.HERE / "cli.mjs").read_text(encoding="utf-8")
        self.assertIn(f'const OWNER_CODE_SHA256 = "{core.OWNER_CODE_SHA256}"', cli)
        self.assertIn(f'const OWNER_CODE_CONTEXT = "{core.OWNER_CODE_CONTEXT}"', cli)

        ps1_path = core.HERE / "Sarafi-License-Manager.ps1"
        self.assertTrue(ps1_path.exists(), "Sarafi-License-Manager.ps1 نیست")
        # پاورشل ۵.۱ فایل بدون BOM را با کدپیج سیستم می‌خواند و فارسی خراب می‌شود
        self.assertTrue(
            ps1_path.read_bytes().startswith(b"\xef\xbb\xbf"),
            "Sarafi-License-Manager.ps1 باید UTF-8 با BOM باشد",
        )
        ps1 = ps1_path.read_text(encoding="utf-8-sig")
        self.assertIn(f'$Script:OwnerHash = "{core.OWNER_CODE_SHA256}"', ps1)
        self.assertIn(f'$Script:OwnerContext = "{core.OWNER_CODE_CONTEXT}"', ps1)

    def test_owner_code_verification(self) -> None:
        code = "unit-test-owner-code"
        h = core.owner_code_hash(code)
        self.assertRegex(h, r"^[0-9a-f]{64}$")
        self.assertEqual(core.owner_code_hash(f"  {code}  "), h)
        self.assertTrue(core.is_owner_code(code, expected_hash=h))
        self.assertFalse(core.is_owner_code("other-code", expected_hash=h))
        self.assertFalse(core.is_owner_code("", expected_hash=h))
        # کد واقعی هرگز در تست نیست؛ با هَش پیش‌فرض باید رد شود
        self.assertFalse(core.is_owner_code(code))
        payload = core.verify_owner_code(code, expected_hash=h)
        self.assertEqual(payload["edition"], "owner")
        self.assertEqual(payload["id"], "OWNER")
        self.assertIsNone(payload["expiresAt"])
        with self.assertRaises(core.LicenseError):
            core.verify_owner_code("bad", expected_hash=h)

    def test_update_owner_hash_in_config(self) -> None:
        src = core.HERE.parent / "src" / "license" / "config.ts"
        with tempfile.TemporaryDirectory() as tmp:
            cp = Path(tmp) / "config.ts"
            shutil.copy(src, cp)
            core.update_owner_hash_in_config("a" * 64, config_path=cp)
            self.assertIn('OWNER_CODE_SHA256 = "' + "a" * 64 + '"', cp.read_text(encoding="utf-8"))
            with self.assertRaises(core.LicenseError):
                core.update_owner_hash_in_config("b" * 64, config_path=Path(tmp) / "missing.ts")

    @unittest.skipUnless(os.name == "nt" and shutil.which("powershell"), "آزمون PowerShell فقط روی ویندوز")
    def test_powershell_native_gui(self) -> None:
        """خودآزمون GUI بومی ویندوز + تبادل دوطرفه با پایتون روی کلید آزمایشی."""
        ps1 = core.HERE / "Sarafi-License-Manager.ps1"
        base = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps1)]
        with tempfile.TemporaryDirectory() as tmp:
            keydir = Path(tmp) / "keys"
            keydir.mkdir()
            (keydir / "private.pem").write_bytes(self.pem_bytes)
            (keydir / "public.pem").write_bytes(_pem_public(self.public))

            # ۱) خودآزمون + بررسی توکن صادرهٔ پایتون توسط پاورشل
            py_token, _ = core.issue_license("از-پایتون", private_key=self.key)
            py_file = Path(tmp) / "py-token.txt"
            py_file.write_text(py_token + "\n", encoding="utf-8")
            r1 = subprocess.run(
                base + ["-SelfTest", "-KeyDir", str(keydir), "-VerifyFile", str(py_file)],
                capture_output=True, encoding="utf-8", errors="replace", timeout=180,
            )
            self.assertEqual(r1.returncode, 0, r1.stdout + r1.stderr)
            self.assertIn("SELFTEST OK", r1.stdout)

            # ۲) توکن صادرهٔ پاورشل را پایتون بررسی می‌کند
            ps_file = Path(tmp) / "ps-token.txt"
            r2 = subprocess.run(
                base + ["-SelfTest", "-KeyDir", str(keydir), "-IssueFile", str(ps_file)],
                capture_output=True, encoding="utf-8", errors="replace", timeout=180,
            )
            self.assertEqual(r2.returncode, 0, r2.stdout + r2.stderr)
            checked = core.verify_token(ps_file.read_text(encoding="utf-8"), public_key=self.public)
            self.assertEqual(checked["licensee"], "تست-پاورشل")
            self.assertIsNone(checked["expiresAt"])
            self.assertEqual(checked["product"], core.PRODUCT)

            # ۳) ساخت پنجره و منطق فرم‌ها بدون باز کردن پنجره (UIProbe)
            r3 = subprocess.run(
                base + ["-UiProbe", "-KeyDir", str(keydir)],
                capture_output=True, encoding="utf-8", errors="replace", timeout=180,
            )
            self.assertEqual(r3.returncode, 0, r3.stdout + r3.stderr)
            self.assertIn("UIPROBE OK", r3.stdout)

    @unittest.skipUnless(importlib.util.find_spec("tkinter"), "tkinter نصب نیست")
    def test_gui_module_imports(self) -> None:
        import gui  # noqa: PLC0415

        self.assertTrue(hasattr(gui, "LicenseManagerApp"))
        self.assertTrue(hasattr(gui, "main"))

    @unittest.skipUnless(shutil.which("node"), "Node.js برای آزمون سازگاری نصب نیست")
    def test_node_cli_accepts_python_token_and_vice_versa(self) -> None:
        """سازگاری دوطرفه با CLI واقعی نود — روی یک کپی موقت با کلید آزمایشی.

        کلید واقعی پروژه و پوشهٔ licenses/ اصلی هرگز دست نمی‌خورند.
        """
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            shutil.copy2(core.HERE / "cli.mjs", work / "cli.mjs")
            keys = work / "keys"
            keys.mkdir()
            (keys / "private.pem").write_bytes(self.pem_bytes)
            (keys / "public.pem").write_bytes(_pem_public(self.public))

            # ۱) پایتون امضا می‌کند، CLI واقعی نود بررسی می‌کند
            token, _ = core.issue_license("سازگاری", private_key=self.key)
            lic = work / "license.txt"
            lic.write_text(token + "\n", encoding="utf-8")
            result = subprocess.run(
                ["node", "cli.mjs", "verify", str(lic)],
                cwd=work, stdin=subprocess.DEVNULL,
                capture_output=True, encoding="utf-8", errors="replace", timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("سازگاری", result.stdout)

            # ۲) CLI واقعی نود صادر می‌کند، پایتون بررسی می‌کند
            issued = subprocess.run(
                ["node", "cli.mjs", "issue", "از نود", "0", "", "صرافی"],
                cwd=work, stdin=subprocess.DEVNULL,
                capture_output=True, encoding="utf-8", errors="replace", timeout=60,
            )
            self.assertEqual(issued.returncode, 0, issued.stderr + issued.stdout)
            checked = core.verify_token(issued.stdout.strip(), public_key=self.public)
            self.assertEqual(checked["licensee"], "از نود")


if __name__ == "__main__":
    unittest.main(verbosity=2)
