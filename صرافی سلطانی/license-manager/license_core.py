#!/usr/bin/env python3
"""
هستهٔ مشترک مدیر لایسنس صرافی سلطانی (Python).

همان قالب توکنی را تولید می‌کند که `cli.mjs` و برنامهٔ اصلی می‌فهمند:
    v1.<base64url(payload JSON)>.<base64url(ECDSA P-256 signature, IEEE-P1363)>

کلید خصوصی فقط روی دستگاه مدیر خوانده می‌شود؛ هیچ نسخه‌ای از آن داخل
برنامهٔ صرافی یا فایل اجرایی این ابزار قرار نمی‌گیرد.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

PRODUCT = "sarafi-soltani"
LICENSE_VERSION = 1
BACKUP_FORMAT = "sarafi-license-key-backup-v1"
BACKUP_AAD = b"sarafi-license-key-backup-v1"
BACKUP_N = 2 ** 15
BACKUP_R = 8
BACKUP_P = 1

# کد owner — فعال‌سازی دائمی «بهترین نسخه» روی هر دستگاه.
# فقط هَش آن اینجا می‌ماند؛ خود کد هرگز در مخزن نیست و باید با
# `src/license/config.ts` برنامه یکی باشد (تست خودکار همین را می‌سنجد).
OWNER_CODE_CONTEXT = "sarafi-owner-v1"
OWNER_CODE_SHA256 = "b68f9f71e2095ae43b424e0fcedd08332e0ded0959b7e170ee69234d5e0839ce"

HERE = Path(__file__).resolve().parent
KEYS = HERE / "keys"
PRIVATE_PEM = KEYS / "private.pem"
PUBLIC_PEM = KEYS / "public.pem"
PUBLIC_SPKI = KEYS / "public.spki.b64"
OUT = HERE / "licenses"
REGISTRY = OUT / "registry.json"


class LicenseError(Exception):
    """خطای قابل‌نمایش برای کاربر."""


# --------------------------------------------------------------------------
# Base64 / DER helpers
# --------------------------------------------------------------------------
def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def b64url_decode(text: str) -> bytes:
    s = str(text or "").strip().replace("-", "+").replace("_", "/")
    s += "=" * (-len(s) % 4)
    try:
        return base64.b64decode(s, validate=False)
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("متن Base64 لایسنس معتبر نیست") from exc


def _der_read_len(data: bytes, offset: int) -> tuple[int, int]:
    if offset >= len(data):
        raise LicenseError("امضای DER ناقص است")
    first = data[offset]
    offset += 1
    if first < 0x80:
        return first, offset
    count = first & 0x7F
    if count == 0 or offset + count > len(data):
        raise LicenseError("طول DER نامعتبر است")
    return int.from_bytes(data[offset:offset + count], "big"), offset + count


def _der_read_int(data: bytes, offset: int) -> tuple[int, int]:
    if offset >= len(data) or data[offset] != 0x02:
        raise LicenseError("ساختار امضای DER نامعتبر است")
    length, offset = _der_read_len(data, offset + 1)
    raw = data[offset:offset + length]
    if len(raw) != length or not raw:
        raise LicenseError("عدد امضای DER ناقص است")
    return int.from_bytes(raw, "big"), offset + length


def der_to_p1363(der: bytes) -> bytes:
    """امضای DER (خروجی پیش‌فرض cryptography) را به قالب خام WebCrypto می‌برد."""
    if not der or der[0] != 0x30:
        raise LicenseError("امضای DER باید با SEQUENCE شروع شود")
    length, offset = _der_read_len(der, 1)
    end = offset + length
    if end > len(der):
        raise LicenseError("طول امضای DER نامعتبر است")
    r, offset = _der_read_int(der, offset)
    s, offset = _der_read_int(der, offset)
    if offset != end:
        raise LicenseError("دنبالهٔ امضای DER نامعتبر است")
    if r.bit_length() > 256 or s.bit_length() > 256:
        raise LicenseError("امضا برای منحنی P-256 بزرگ است")
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def _der_int(value: int) -> bytes:
    raw = value.to_bytes(max(1, (value.bit_length() + 7) // 8), "big")
    if raw[0] & 0x80:
        raw = b"\x00" + raw
    return b"\x02" + bytes([len(raw)]) + raw


def p1363_to_der(signature: bytes) -> bytes:
    if len(signature) != 64:
        raise LicenseError("طول امضای ECDSA باید ۶۴ بایت باشد")
    body = _der_int(int.from_bytes(signature[:32], "big")) + _der_int(int.from_bytes(signature[32:], "big"))
    if len(body) >= 0x80:
        raise LicenseError("امضای DER خیلی بزرگ است")
    return b"\x30" + bytes([len(body)]) + body


# --------------------------------------------------------------------------
# Key loading / public key
# --------------------------------------------------------------------------
def load_private_key(path: str | os.PathLike[str] | None = None) -> ec.EllipticCurvePrivateKey:
    pem_path = Path(path) if path else PRIVATE_PEM
    if not pem_path.exists():
        raise LicenseError(
            f"کلید خصوصی پیدا نشد: {pem_path}\n"
            "اگر نسخهٔ پشتیبان رمزگذاری‌شده را دارید، از تب «کلید و پشتیبان» بازیابی کنید."
        )
    try:
        key = serialization.load_pem_private_key(pem_path.read_bytes(), password=None)
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("فایل کلید خصوصی خوانده نشد یا قالب آن معتبر نیست") from exc
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise LicenseError("کلید خصوصی باید ECDSA P-256 باشد")
    return key


def load_public_key(path: str | os.PathLike[str] | None = None) -> ec.EllipticCurvePublicKey:
    pem_path = Path(path) if path else PUBLIC_PEM
    if not pem_path.exists():
        # اگر کلید خصوصی هست، کلید عمومی را از آن می‌سازیم (بدون ذخیره).
        return load_private_key().public_key()
    try:
        key = serialization.load_pem_public_key(pem_path.read_bytes())
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("فایل کلید عمومی معتبر نیست") from exc
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise LicenseError("کلید عمومی باید ECDSA P-256 باشد")
    return key


def public_spki_b64(public_key: ec.EllipticCurvePublicKey | None = None) -> str:
    key = public_key or load_public_key()
    der = key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return base64.b64encode(der).decode("ascii")


# --------------------------------------------------------------------------
# Token creation / verification
# --------------------------------------------------------------------------
def iso_now(moment: datetime | None = None) -> str:
    dt = moment or datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _base36(value: int) -> str:
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
    if value <= 0:
        return "0"
    out = ""
    while value:
        value, rem = divmod(value, 36)
        out = alphabet[rem] + out
    return out


def _new_id() -> str:
    return f"LIC-{_base36(int(time.time() * 1000)).upper()}-{secrets.token_hex(2).upper()}"


def issue_license(
    licensee: str,
    *,
    org: str = "",
    edition: str = "pro",
    days: int = 0,
    machine: str = "",
    note: str = "",
    features: list[str] | None = None,
    private_key: ec.EllipticCurvePrivateKey | None = None,
    issued_at: datetime | None = None,
) -> tuple[str, dict[str, Any]]:
    """توکن امضاشده و payload را برمی‌گرداند."""
    licensee = str(licensee or "").strip()
    if not licensee:
        raise LicenseError("نام دارندهٔ لایسنس الزامی است")
    try:
        days = int(days or 0)
    except (TypeError, ValueError) as exc:
        raise LicenseError("مدت اعتبار باید عدد باشد") from exc
    if days < 0:
        raise LicenseError("مدت اعتبار نمی‌تواند منفی باشد")
    issued = datetime.now(timezone.utc) if issued_at is None else issued_at
    payload: dict[str, Any] = {
        "v": LICENSE_VERSION,
        "product": PRODUCT,
        "id": _new_id(),
        "licensee": licensee,
        "org": str(org or "").strip(),
        "edition": str(edition or "pro").strip(),
        "issuedAt": iso_now(issued),
        "expiresAt": iso_now(issued + timedelta(days=days)) if days > 0 else None,
        "machine": str(machine or "").strip() or None,
        "features": list(features or ["app"]),
        "note": str(note or "").strip(),
    }
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    key = private_key or load_private_key()
    der = key.sign(body, ec.ECDSA(hashes.SHA256()))
    signature = der_to_p1363(der)
    token = f"v1.{b64url_encode(body)}.{b64url_encode(signature)}"
    return token, payload


def normalize_token(text: str) -> tuple[bytes, bytes]:
    raw = str(text or "").strip()
    if not raw:
        raise LicenseError("متن لایسنس خالی است")
    if raw.startswith("{"):
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise LicenseError("فایل JSON لایسنس معتبر نیست") from exc
        if doc.get("token"):
            return normalize_token(str(doc["token"]))
        if doc.get("payload") and doc.get("signature"):
            body = json.dumps(doc["payload"], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            return body, b64url_decode(str(doc["signature"]))
        raise LicenseError("فایل JSON لایسنس، فیلد token یا payload/signature ندارد")
    compact = re.sub(r"\s+", "", raw)
    parts = compact.split(".")
    if len(parts) != 3 or parts[0] != "v1":
        raise LicenseError("قالب لایسنس شناخته نشد؛ فایل .license.txt یا توکن v1 را وارد کنید")
    return b64url_decode(parts[1]), b64url_decode(parts[2])


def _expiry_moment(value: str) -> datetime:
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError as exc:
        raise LicenseError("تاریخ انقضای لایسنس معتبر نیست") from exc
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def verify_token(
    text: str,
    *,
    public_key: ec.EllipticCurvePublicKey | None = None,
    device_code: str | None = None,
) -> dict[str, Any]:
    body, signature = normalize_token(text)
    key = public_key or load_public_key()
    try:
        key.verify(p1363_to_der(signature), body, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature as exc:
        raise LicenseError("امضای لایسنس معتبر نیست") from exc
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("بررسی امضای لایسنس ممکن نشد") from exc
    try:
        payload = json.loads(body.decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("محتوای لایسنس JSON معتبر نیست") from exc
    if int(payload.get("v") or 0) != LICENSE_VERSION:
        raise LicenseError("نسخهٔ لایسنس پشتیبانی نمی‌شود")
    if payload.get("product") != PRODUCT:
        raise LicenseError("این لایسنس برای برنامهٔ دیگری صادر شده است")
    if not payload.get("id") or not payload.get("licensee"):
        raise LicenseError("اطلاعات لایسنس ناقص است")
    expires = payload.get("expiresAt")
    if expires and _expiry_moment(expires) <= datetime.now(timezone.utc):
        raise LicenseError("مدت لایسنس پایان یافته است")
    machine = payload.get("machine")
    if machine and device_code and str(machine).strip() != str(device_code).strip():
        raise LicenseError("این لایسنس برای دستگاه دیگری صادر شده است")
    return payload


# --------------------------------------------------------------------------
# Output files / registry
# --------------------------------------------------------------------------
def safe_filename(name: str, limit: int = 40) -> str:
    value = re.sub(r"[^\w\u0600-\u06FF-]+", "-", str(name or "").strip(), flags=re.UNICODE)
    return value.strip("-_")[:limit] or "license"


def write_license_files(
    token: str,
    payload: dict[str, Any],
    out_dir: str | os.PathLike[str] | None = None,
) -> tuple[Path, Path]:
    target = Path(out_dir) if out_dir else OUT
    target.mkdir(parents=True, exist_ok=True)
    base = f"{payload.get('id', 'LIC')}-{safe_filename(str(payload.get('licensee', '')))}"
    token_file = target / f"{base}.license.txt"
    json_file = target / f"{base}.license.json"
    token_file.write_text(token.strip() + "\n", encoding="utf-8")
    json_file.write_text(
        json.dumps({"token": token, "payload": payload}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    registry_path = target / "registry.json"
    try:
        registry = json.loads(registry_path.read_text(encoding="utf-8")) if registry_path.exists() else []
    except Exception:  # noqa: BLE001
        registry = []
    if not isinstance(registry, list):
        registry = []
    registry.append({**payload, "tokenFile": str(token_file), "jsonFile": str(json_file)})
    registry_path.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return token_file, json_file


def read_registry(out_dir: str | os.PathLike[str] | None = None) -> list[dict[str, Any]]:
    path = (Path(out_dir) if out_dir else OUT) / "registry.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:  # noqa: BLE001
        return []


# --------------------------------------------------------------------------
# Encrypted key backup (portable between Python GUI and Node scripts)
# --------------------------------------------------------------------------
def _backup_key(passphrase: str, salt: bytes) -> bytes:
    if len(str(passphrase or "")) < 8:
        raise LicenseError("رمز پشتیبان باید حداقل ۸ نویسه باشد")
    return Scrypt(salt=salt, length=32, n=BACKUP_N, r=BACKUP_R, p=BACKUP_P).derive(
        str(passphrase).encode("utf-8")
    )


# --------------------------------------------------------------------------
# کد owner
# --------------------------------------------------------------------------
def owner_code_hash(code: str) -> str:
    """هَش SHA-256 از «context|کد» — همان محاسبه‌ای که برنامه انجام می‌دهد."""
    normalized = str(code or "").strip()
    return hashlib.sha256(f"{OWNER_CODE_CONTEXT}|{normalized}".encode("utf-8")).hexdigest()


def is_owner_code(text: str, expected_hash: str | None = None) -> bool:
    """آیا متن واردشده همان کد owner است؟ (با فاصله‌های ابتدا/انتها کاری ندارد)"""
    normalized = str(text or "").strip()
    if not normalized:
        return False
    return owner_code_hash(normalized) == (expected_hash or OWNER_CODE_SHA256)


def owner_payload(issued_at: datetime | None = None) -> dict[str, Any]:
    """بار مصنوعی لایسنس owner — امضا ندارد؛ فقط با کد owner ساخته می‌شود."""
    return {
        "v": LICENSE_VERSION,
        "product": PRODUCT,
        "id": "OWNER",
        "licensee": "مالک سیستم",
        "org": "صرافی سلطانی",
        "edition": "owner",
        "issuedAt": iso_now(issued_at),
        "expiresAt": None,
        "machine": None,
        "features": ["owner", "all"],
        "note": "فعال‌سازی دائمی با کد owner",
    }


def verify_owner_code(text: str, expected_hash: str | None = None) -> dict[str, Any]:
    """کد owner را بررسی می‌کند؛ در صورت نادرستی LicenseError می‌دهد."""
    if not is_owner_code(text, expected_hash):
        raise LicenseError("کد owner معتبر نیست")
    return owner_payload()


def update_owner_hash_in_config(new_hash: str, config_path: Path | None = None) -> Path:
    """هَش کد owner را در src/license/config.ts برنامه جایگزین می‌کند."""
    path = Path(config_path) if config_path else HERE.parent / "src" / "license" / "config.ts"
    if not path.exists():
        raise LicenseError(f"فایل تنظیمات لایسنس پیدا نشد: {path}")
    text = path.read_text(encoding="utf-8")
    pattern = r'OWNER_CODE_SHA256 = "[0-9a-f]{64}"'
    if not re.search(pattern, text):
        raise LicenseError("ردیف OWNER_CODE_SHA256 در config.ts پیدا نشد")
    updated = re.sub(pattern, f'OWNER_CODE_SHA256 = "{new_hash}"', text, count=1)
    if updated == text:
        raise LicenseError("مقدار هَش قبلی بود؛ تغییری اعمال نشد")
    path.write_text(updated, encoding="utf-8")
    return path



def backup_private_key(pem_bytes: bytes, passphrase: str) -> dict[str, Any]:
    if not pem_bytes:
        raise LicenseError("محتوای کلید خصوصی خالی است")
    # اطمینان از اینکه فایل واقعاً یک کلید P-256 است، قبل از پشتیبان‌گیری.
    key = serialization.load_pem_private_key(pem_bytes, password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise LicenseError("کلید خصوصی باید ECDSA P-256 باشد")
    salt = os.urandom(16)
    nonce = os.urandom(12)
    derived = _backup_key(passphrase, salt)
    data = AESGCM(derived).encrypt(nonce, pem_bytes, BACKUP_AAD)
    return {
        "format": BACKUP_FORMAT,
        "kdf": "scrypt",
        "n": BACKUP_N,
        "r": BACKUP_R,
        "p": BACKUP_P,
        "salt": base64.b64encode(salt).decode("ascii"),
        "nonce": base64.b64encode(nonce).decode("ascii"),
        "data": base64.b64encode(data).decode("ascii"),
        "createdAt": iso_now(),
    }


def restore_private_key(blob: dict[str, Any] | str, passphrase: str) -> bytes:
    try:
        doc = json.loads(blob) if isinstance(blob, str) else dict(blob)
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("فایل پشتیبان کلید JSON معتبر نیست") from exc
    if doc.get("format") != BACKUP_FORMAT or doc.get("kdf") != "scrypt":
        raise LicenseError("قالب فایل پشتیبان کلید پشتیبانی نمی‌شود")
    try:
        n = int(doc.get("n") or BACKUP_N)
        r = int(doc.get("r") or BACKUP_R)
        p = int(doc.get("p") or BACKUP_P)
        if n < 2 ** 12 or n > 2 ** 20 or r < 1 or p < 1:
            raise ValueError("scrypt parameters")
        salt = base64.b64decode(doc["salt"])
        nonce = base64.b64decode(doc["nonce"])
        data = base64.b64decode(doc["data"])
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("فایل پشتیبان کلید کامل یا معتبر نیست") from exc
    derived = Scrypt(salt=salt, length=32, n=n, r=r, p=p).derive(str(passphrase).encode("utf-8"))
    try:
        pem = AESGCM(derived).decrypt(nonce, data, BACKUP_AAD)
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("رمز پشتیبان نادرست است یا فایل آسیب دیده") from exc
    try:
        key = serialization.load_pem_private_key(pem, password=None)
    except Exception as exc:  # noqa: BLE001
        raise LicenseError("محتوای بازیابی‌شده کلید خصوصی معتبر نیست") from exc
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise LicenseError("کلید بازیابی‌شده ECDSA P-256 نیست")
    return pem


def format_expiry(value: str | None) -> str:
    if not value:
        return "دائمی"
    try:
        return _expiry_moment(value).astimezone().strftime("%Y-%m-%d %H:%M")
    except Exception:  # noqa: BLE001
        return str(value)
