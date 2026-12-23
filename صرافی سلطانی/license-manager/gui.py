#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
مدیر لایسنس صرافی سلطانی — نسخهٔ گرافیکی دسکتاپ (Tkinter).

این برنامه وب نیست؛ یک پنجرهٔ بومی است و مستقل از برنامهٔ اصلی اجرا می‌شود.
کلید خصوصی فقط از فایل محلی خوانده می‌شود و هرگز داخل exe جاسازی نمی‌شود.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

try:
    import tkinter as tk
    from tkinter import filedialog, messagebox, simpledialog, ttk
except Exception as exc:  # noqa: BLE001
    print("Tkinter در دسترس نیست:", exc)
    raise SystemExit(1) from exc

try:
    import license_core as core
except Exception as exc:  # noqa: BLE001
    root = tk.Tk()
    root.withdraw()
    messagebox.showerror(
        "مدیر لایسنس صرافی سلطانی",
        "کتابخانهٔ cryptography نصب نیست یا هستهٔ لایسنس پیدا نشد.\n\n"
        "روی ویندوز فایل اجرایی آماده را اجرا کنید، یا در نسخهٔ متنی این دستور را بزنید:\n"
        "pip install cryptography\n\n" + str(exc),
    )
    raise SystemExit(1) from exc


FONT = ("Segoe UI", 10) if sys.platform.startswith("win") else ("Tahoma", 10)
FONT_BOLD = (FONT[0], FONT[1], "bold")
FONT_TITLE = (FONT[0], 20, "bold")
FONT_MONO = ("Consolas", 10) if sys.platform.startswith("win") else ("DejaVu Sans Mono", 10)


def base_dir() -> Path:
    """پوشهٔ ابزار: کنار exe در نسخهٔ بسته‌بندی‌شده، کنار gui.py در سورس."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


BASE = base_dir()
KEYS = BASE / "keys"
DEFAULT_KEY = KEYS / "private.pem"
DEFAULT_PUBLIC = KEYS / "public.pem"
DEFAULT_OUT = BASE / "licenses"
BACKUP_NAME = "private-key-backup.enc"


def open_folder(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    try:
        if sys.platform.startswith("win"):
            os.startfile(str(path))  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(path)])
        else:
            subprocess.Popen(["xdg-open", str(path)])
    except Exception:  # noqa: BLE001
        pass


def copy_text(root: tk.Misc, text: str) -> None:
    root.clipboard_clear()
    root.clipboard_append(text)
    root.update()


class LicenseManagerApp:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.key_path = tk.StringVar(value=str(DEFAULT_KEY))
        self.out_dir = tk.StringVar(value=str(DEFAULT_OUT))
        self.last_token = ""
        self.last_payload: dict = {}

        root.title("مدیر لایسنس صرافی سلطانی")
        root.geometry("980x720")
        root.minsize(860, 620)
        root.option_add("*Font", FONT)
        try:
            style = ttk.Style(root)
            if "clam" in style.theme_names():
                style.theme_use("clam")
            style.configure("TNotebook.Tab", padding=(18, 8), font=FONT_BOLD)
            style.configure("Treeview", rowheight=26, font=FONT)
            style.configure("Treeview.Heading", font=FONT_BOLD)
            style.configure("TButton", font=FONT, padding=(10, 6))
            style.configure("Accent.TButton", font=FONT_BOLD)
        except Exception:  # noqa: BLE001
            pass

        self._build_header()
        self.notebook = ttk.Notebook(root)
        self.notebook.pack(fill="both", expand=True, padx=14, pady=(0, 8))
        self._build_issue_tab()
        self._build_verify_tab()
        self._build_list_tab()
        self._build_key_tab()
        self._build_statusbar()
        self.refresh_status()
        self.refresh_list()

    # ------------------------------------------------------------------ UI
    def _build_header(self) -> None:
        header = tk.Frame(self.root, bg="#0f766e", height=86)
        header.pack(fill="x")
        header.pack_propagate(False)
        tk.Label(header, text="صرافی سلطانی", bg="#0f766e", fg="white", font=FONT_TITLE).pack(side="right", padx=24, pady=12)
        tk.Label(
            header, text="مدیر لایسنس آفلاین · نسخهٔ گرافیکی", bg="#0f766e", fg="#ccfbf1", font=FONT,
        ).pack(side="right", padx=4, pady=20)

    def _build_statusbar(self) -> None:
        self.status_var = tk.StringVar(value="")
        bar = tk.Label(self.root, textvariable=self.status_var, anchor="e", relief="sunken", bd=1, padx=12, pady=5)
        bar.pack(fill="x", side="bottom")

    def _field(self, parent: tk.Misc, row: int, label: str, var: tk.StringVar, *, ltr: bool = False, width: int = 46) -> tk.Entry:
        tk.Label(parent, text=label, anchor="e").grid(row=row, column=1, sticky="e", padx=(8, 12), pady=6)
        entry = tk.Entry(parent, textvariable=var, width=width, justify="left" if ltr else "right")
        if ltr:
            entry.configure(font=FONT_MONO)
        entry.grid(row=row, column=0, sticky="ew", padx=(0, 8), pady=6)
        return entry

    def _build_issue_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=16)
        self.notebook.add(tab, text="صدور لایسنس")
        tab.columnconfigure(0, weight=1)
        tab.columnconfigure(1, weight=0)

        form = ttk.LabelFrame(tab, text=" مشخصات لایسنس ", padding=12)
        form.grid(row=0, column=0, columnspan=3, sticky="ew")
        form.columnconfigure(0, weight=1)

        self.var_licensee = tk.StringVar()
        self.var_org = tk.StringVar()
        self.var_edition = tk.StringVar(value="pro")
        self.var_days = tk.StringVar(value="0")
        self.var_machine = tk.StringVar()
        self.var_note = tk.StringVar()

        self._field(form, 0, "نام دارنده / مشتری *", self.var_licensee)
        self._field(form, 1, "نام سازمان / شرکت", self.var_org)
        tk.Label(form, text="ویرایش", anchor="e").grid(row=2, column=1, sticky="e", padx=(8, 12), pady=6)
        edition = ttk.Combobox(form, textvariable=self.var_edition, values=("owner", "pro", "standard"), state="readonly", width=44)
        edition.grid(row=2, column=0, sticky="ew", padx=(0, 8), pady=6)
        self._field(form, 3, "مدت اعتبار (روز) — ۰ یعنی دائمی", self.var_days, ltr=True)
        self._field(form, 4, "کد دستگاه (اختیاری)", self.var_machine, ltr=True)
        self._field(form, 5, "یادداشت", self.var_note)

        buttons = ttk.Frame(tab)
        buttons.grid(row=1, column=0, columnspan=3, sticky="ew", pady=(14, 8))
        ttk.Button(buttons, text="صدور و ذخیره", style="Accent.TButton", command=self.issue).pack(side="right", padx=4)
        ttk.Button(buttons, text="پاک کردن فرم", command=self.clear_issue_form).pack(side="right", padx=4)
        ttk.Button(buttons, text="انتخاب پوشهٔ خروجی", command=self.choose_out).pack(side="left", padx=4)

        out_frame = ttk.LabelFrame(tab, text=" نتیجه ", padding=10)
        out_frame.grid(row=2, column=0, columnspan=3, sticky="nsew")
        tab.rowconfigure(2, weight=1)
        out_frame.columnconfigure(0, weight=1)
        out_frame.rowconfigure(0, weight=1)
        self.issue_result = tk.Text(out_frame, height=9, wrap="char", font=FONT_MONO, state="disabled")
        self.issue_result.grid(row=0, column=0, sticky="nsew")
        side = ttk.Frame(out_frame)
        side.grid(row=0, column=1, sticky="ns", padx=(10, 0))
        ttk.Button(side, text="کپی توکن", command=self.copy_last_token).pack(fill="x", pady=3)
        ttk.Button(side, text="باز کردن پوشهٔ لایسنس", command=lambda: open_folder(Path(self.out_dir.get()))).pack(fill="x", pady=3)
        ttk.Button(side, text="بررسی همین توکن", command=self.verify_last_token).pack(fill="x", pady=3)

    def _build_verify_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=16)
        self.notebook.add(tab, text="بررسی لایسنس")
        tab.columnconfigure(0, weight=1)
        tab.rowconfigure(1, weight=1)

        top = ttk.Frame(tab)
        top.grid(row=0, column=0, sticky="ew", pady=(0, 8))
        ttk.Button(top, text="انتخاب فایل لایسنس…", command=self.pick_license_file).pack(side="right", padx=4)
        ttk.Button(top, text="بررسی", style="Accent.TButton", command=self.verify_text).pack(side="right", padx=4)
        ttk.Button(top, text="پاک کردن", command=lambda: self._set_text(self.verify_input, "")).pack(side="left", padx=4)
        tk.Label(top, text="کد دستگاه (برای بررسی قید دستگاه، اختیاری):", anchor="e").pack(side="right", padx=(12, 4))
        self.var_check_device = tk.StringVar()
        tk.Entry(top, textvariable=self.var_check_device, width=26, justify="left", font=FONT_MONO).pack(side="right", padx=4)

        self.verify_input = tk.Text(tab, height=10, wrap="char", font=FONT_MONO)
        self.verify_input.grid(row=1, column=0, sticky="nsew")
        result_frame = ttk.LabelFrame(tab, text=" نتیجه ", padding=10)
        result_frame.grid(row=2, column=0, sticky="ew", pady=(10, 0))
        self.verify_result = tk.Text(result_frame, height=8, wrap="char", state="disabled", font=FONT)
        self.verify_result.pack(fill="both", expand=True)

    def _build_list_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=16)
        self.notebook.add(tab, text="فهرست لایسنس‌ها")
        tab.columnconfigure(0, weight=1)
        tab.rowconfigure(1, weight=1)

        top = ttk.Frame(tab)
        top.grid(row=0, column=0, sticky="ew", pady=(0, 8))
        ttk.Button(top, text="تازه‌سازی", command=self.refresh_list).pack(side="right", padx=4)
        ttk.Button(top, text="باز کردن پوشه", command=lambda: open_folder(Path(self.out_dir.get()))).pack(side="right", padx=4)
        ttk.Button(top, text="انتخاب پوشهٔ خروجی", command=self.choose_out).pack(side="left", padx=4)

        cols = ("id", "licensee", "org", "edition", "expires", "machine")
        self.tree = ttk.Treeview(tab, columns=cols, show="headings")
        heads = {
            "id": "شناسه", "licensee": "دارنده", "org": "سازمان", "edition": "ویرایش",
            "expires": "انقضا", "machine": "کد دستگاه",
        }
        widths = {"id": 165, "licensee": 180, "org": 140, "edition": 80, "expires": 120, "machine": 180}
        for col in cols:
            self.tree.heading(col, text=heads[col])
            self.tree.column(col, width=widths[col], anchor="center")
        self.tree.grid(row=1, column=0, sticky="nsew")
        scroll = ttk.Scrollbar(tab, orient="vertical", command=self.tree.yview)
        scroll.grid(row=1, column=1, sticky="ns")
        self.tree.configure(yscrollcommand=scroll.set)
        self.tree.bind("<Double-1>", self.open_selected_license)

    def _build_key_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=16)
        self.notebook.add(tab, text="کلید و پشتیبان")
        tab.columnconfigure(0, weight=1)

        box = ttk.LabelFrame(tab, text=" کلید امضا ", padding=12)
        box.grid(row=0, column=0, sticky="ew")
        box.columnconfigure(1, weight=1)

        tk.Label(box, text="مسیر کلید خصوصی:", anchor="e").grid(row=0, column=0, sticky="e", padx=(0, 10), pady=6)
        tk.Entry(box, textvariable=self.key_path, justify="left", font=FONT_MONO, state="readonly").grid(row=0, column=1, sticky="ew", pady=6)
        ttk.Button(box, text="انتخاب…", command=self.choose_key).grid(row=0, column=2, padx=(8, 0))
        self.key_status = tk.StringVar()
        tk.Label(box, textvariable=self.key_status, anchor="e", fg="#0f766e").grid(row=1, column=0, columnspan=3, sticky="e", pady=(4, 0))

        ttk.Separator(tab).grid(row=1, column=0, sticky="ew", pady=16)
        pub_box = ttk.LabelFrame(tab, text=" کلید عمومی برنامه (برای بررسی امضا) ", padding=12)
        pub_box.grid(row=2, column=0, sticky="ew")
        pub_box.columnconfigure(0, weight=1)
        self.public_text = tk.Text(pub_box, height=4, wrap="char", font=FONT_MONO, state="disabled")
        self.public_text.grid(row=0, column=0, sticky="ew")
        ttk.Button(pub_box, text="کپی کلید عمومی", command=self.copy_public).grid(row=0, column=1, padx=(8, 0), sticky="n")

        ttk.Separator(tab).grid(row=3, column=0, sticky="ew", pady=16)
        backup_box = ttk.LabelFrame(tab, text=" پشتیبان رمزگذاری‌شدهٔ کلید خصوصی ", padding=12)
        backup_box.grid(row=4, column=0, sticky="ew")
        tk.Label(
            backup_box,
            text=(
                "کلید خصوصی را با یک رمز قوی به شکل AES-256-GCM پشتیبان بگیرید. "
                "فایل پشتیبان را می‌توانید در گیت‌هاب هم بگذارید؛ بدون رمز قابل استفاده نیست.\n"
                "رمز را جدا از فایل و در جای امن نگه دارید؛ اگر رمز و فایل با هم گم شوند، کلید قابل بازیابی نیست."
            ),
            anchor="e", justify="right", wraplength=760,
        ).pack(fill="x", pady=(0, 10))
        actions = ttk.Frame(backup_box)
        actions.pack(fill="x")
        ttk.Button(actions, text="پشتیبان‌گیری با رمز…", command=self.backup_key).pack(side="right", padx=4)
        ttk.Button(actions, text="بازیابی از فایل پشتیبان…", command=self.restore_key).pack(side="right", padx=4)
        ttk.Button(actions, text="باز کردن پوشهٔ کلیدها", command=lambda: open_folder(KEYS)).pack(side="left", padx=4)

        ttk.Separator(tab).grid(row=5, column=0, sticky="ew", pady=16)
        owner_box = ttk.LabelFrame(tab, text=" کد owner (فعال‌سازی دائمی روی هر دستگاه) ", padding=12)
        owner_box.grid(row=6, column=0, sticky="ew")
        owner_box.columnconfigure(0, weight=1)
        self.owner_status = tk.StringVar()
        tk.Label(
            owner_box, textvariable=self.owner_status, anchor="e", justify="right", wraplength=760,
        ).pack(fill="x", pady=(0, 8))
        owner_actions = ttk.Frame(owner_box)
        owner_actions.pack(fill="x")
        ttk.Button(owner_actions, text="تغییر کد owner…", command=self.change_owner_code).pack(side="right", padx=4)
        ttk.Button(owner_actions, text="بررسی کد owner", command=self.check_owner_code).pack(side="right", padx=4)

    # -------------------------------------------------------------- actions
    def _set_text(self, widget: tk.Text, text: str) -> None:
        widget.configure(state="normal")
        widget.delete("1.0", "end")
        widget.insert("1.0", text)
        widget.configure(state="disabled")

    def _append_result(self, text: str) -> None:
        self.issue_result.configure(state="normal")
        self.issue_result.delete("1.0", "end")
        self.issue_result.insert("1.0", text)
        self.issue_result.configure(state="disabled")

    def refresh_status(self) -> None:
        key = Path(self.key_path.get())
        if key.exists():
            self.key_status.set(f"✓ کلید خصوصی موجود است: {key}")
            self.status_var.set("آمادهٔ صدور لایسنس")
        else:
            self.key_status.set("⚠ کلید خصوصی پیدا نشد؛ از تب «کلید و پشتیبان» بازیابی کنید.")
            self.status_var.set("کلید خصوصی موجود نیست")
        try:
            config = BASE.parent / "src" / "license" / "config.ts"
            if config.exists():
                m = re.search(r'OWNER_CODE_SHA256 = "([0-9a-f]{64})"', config.read_text(encoding="utf-8"))
                if m:
                    self.owner_status.set(
                        "هَش کد owner در برنامه ثبت است و با این ابزار یکی است."
                        if m.group(1) == core.OWNER_CODE_SHA256 else
                        "⚠ هَش کد owner با این ابزار فرق دارد؛ کد را دوباره بسازید و جایگزین کنید."
                    )
                else:
                    self.owner_status.set("⚠ ردیف OWNER_CODE_SHA256 در config.ts پیدا نشد.")
            else:
                self.owner_status.set(
                    "هَش کد owner در این ابزار ثبت است؛ برای تغییر، ابزار را کنار پروژه (در repo) اجرا کنید."
                )
        except Exception:  # noqa: BLE001
            self.owner_status.set("وضعیت کد owner قابل بررسی نیست.")
        try:
            selected = Path(self.key_path.get())
            public = core.public_spki_b64(
                core.load_private_key(selected).public_key() if selected.exists() else None
            )
        except Exception:  # noqa: BLE001
            public = "کلید عمومی در دسترس نیست"
        self._set_text(self.public_text, public)

    def clear_issue_form(self) -> None:
        for var in (self.var_licensee, self.var_org, self.var_machine, self.var_note):
            var.set("")
        self.var_edition.set("pro")
        self.var_days.set("0")
        self._append_result("")

    def choose_out(self) -> None:
        path = filedialog.askdirectory(title="پوشهٔ ذخیرهٔ لایسنس‌ها", initialdir=self.out_dir.get() or str(BASE))
        if path:
            self.out_dir.set(path)
            self.refresh_list()

    def choose_key(self) -> None:
        path = filedialog.askopenfilename(
            title="انتخاب کلید خصوصی ECDSA P-256",
            initialdir=str(KEYS),
            filetypes=[("PEM key", "*.pem"), ("All files", "*.*")],
        )
        if path:
            self.key_path.set(path)
            self.refresh_status()

    def issue(self) -> None:
        licensee = self.var_licensee.get().strip()
        if not licensee:
            messagebox.showwarning("نام دارنده", "نام دارندهٔ لایسنس را وارد کنید.")
            return
        try:
            days = int(self.var_days.get().strip() or "0")
        except ValueError:
            messagebox.showwarning("مدت اعتبار", "مدت اعتبار باید یک عدد صحیح باشد؛ ۰ یعنی دائمی.")
            return
        try:
            key = core.load_private_key(self.key_path.get())
            token, payload = core.issue_license(
                licensee,
                org=self.var_org.get(),
                edition=self.var_edition.get() or "pro",
                days=days,
                machine=self.var_machine.get(),
                note=self.var_note.get(),
                private_key=key,
            )
            token_file, json_file = core.write_license_files(token, payload, self.out_dir.get())
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("صدور لایسنس", str(exc))
            self.status_var.set("صدور انجام نشد")
            return

        self.last_token = token
        self.last_payload = payload
        text = (
            f"✔ لایسنس با موفقیت صادر شد.\n\n"
            f"شناسه      : {payload['id']}\n"
            f"دارنده     : {payload['licensee']}\n"
            f"سازمان     : {payload.get('org') or '—'}\n"
            f"ویرایش     : {payload.get('edition') or '—'}\n"
            f"انقضا      : {core.format_expiry(payload.get('expiresAt'))}\n"
            f"کد دستگاه  : {payload.get('machine') or 'بدون قید دستگاه'}\n\n"
            f"فایل متنی  : {token_file}\n"
            f"فایل JSON  : {json_file}\n\n"
            f"توکن (برای صفحهٔ فعال‌سازی):\n{token}"
        )
        self._append_result(text)
        self.refresh_list()
        self.status_var.set(f"لایسنس {payload['id']} صادر و ذخیره شد")

    def copy_last_token(self) -> None:
        if not self.last_token:
            messagebox.showinfo("کپی توکن", "اول یک لایسنس صادر کنید.")
            return
        copy_text(self.root, self.last_token)
        self.status_var.set("توکن در حافظه کپی شد")

    def verify_last_token(self) -> None:
        if not self.last_token:
            messagebox.showinfo("بررسی", "اول یک لایسنس صادر کنید.")
            return
        self._set_text(self.verify_input, self.last_token)
        self.notebook.select(1)
        self.verify_text()

    def pick_license_file(self) -> None:
        path = filedialog.askopenfilename(
            title="انتخاب فایل لایسنس",
            initialdir=self.out_dir.get() or str(BASE),
            filetypes=[("License", "*.txt *.json"), ("All files", "*.*")],
        )
        if not path:
            return
        try:
            self._set_text(self.verify_input, Path(path).read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("خواندن فایل", str(exc))

    def verify_text(self) -> None:
        text = self.verify_input.get("1.0", "end").strip()
        if not text:
            messagebox.showinfo("بررسی لایسنس", "متن لایسنس یا فایل آن را وارد کنید.")
            return
        if core.is_owner_code(text):
            owner = core.verify_owner_code(text)
            self._set_text(self.verify_result, (
                "✔ کد owner معتبر است — فعال‌سازی دائمی «بهترین نسخه» روی هر دستگاه.\n\n"
                f"شناسه      : {owner['id']}\n"
                f"دارنده     : {owner['licensee']}\n"
                f"ویرایش     : {owner['edition']}\n"
                f"انقضا      : دائمی\n"
                f"یادداشت    : {owner['note']}"
            ))
            self.status_var.set("کد owner معتبر — فعال‌سازی دائمی")
            return
        try:
            payload = core.verify_token(text, device_code=self.var_check_device.get().strip() or None)
        except Exception as exc:  # noqa: BLE001
            self._set_text(self.verify_result, "✖ " + str(exc))
            self.status_var.set("لایسنس معتبر نیست")
            return
        result = (
            "✔ امضای لایسنس معتبر است.\n\n"
            f"شناسه      : {payload.get('id')}\n"
            f"دارنده     : {payload.get('licensee')}\n"
            f"سازمان     : {payload.get('org') or '—'}\n"
            f"ویرایش     : {payload.get('edition') or '—'}\n"
            f"صادر       : {payload.get('issuedAt')}\n"
            f"انقضا      : {core.format_expiry(payload.get('expiresAt'))}\n"
            f"کد دستگاه  : {payload.get('machine') or 'بدون قید دستگاه'}\n"
            f"ویژگی‌ها   : {', '.join(payload.get('features') or [])}\n"
            f"یادداشت    : {payload.get('note') or '—'}"
        )
        self._set_text(self.verify_result, result)
        self.status_var.set("لایسنس معتبر است")

    def refresh_list(self) -> None:
        for item in self.tree.get_children():
            self.tree.delete(item)
        for row in reversed(core.read_registry(self.out_dir.get())):
            self.tree.insert(
                "", "end",
                values=(
                    row.get("id", ""), row.get("licensee", ""), row.get("org", "") or "—",
                    row.get("edition", "") or "—", core.format_expiry(row.get("expiresAt")),
                    row.get("machine", "") or "بدون قید",
                ),
                tags=(str(row.get("tokenFile", "")),),
            )

    def open_selected_license(self, _event=None) -> None:
        selected = self.tree.selection()
        if not selected:
            return
        tags = self.tree.item(selected[0], "tags")
        if not tags:
            return
        path = Path(str(tags[0]))
        if path.exists():
            try:
                if sys.platform.startswith("win"):
                    os.startfile(str(path))  # type: ignore[attr-defined]
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(path)])
                else:
                    subprocess.Popen(["xdg-open", str(path)])
            except Exception as exc:  # noqa: BLE001
                messagebox.showerror("باز کردن فایل", str(exc))
        else:
            messagebox.showinfo("فایل پیدا نشد", str(path))

    def copy_public(self) -> None:
        text = self.public_text.get("1.0", "end").strip()
        if text:
            copy_text(self.root, text)
            self.status_var.set("کلید عمومی کپی شد")

    def backup_key(self) -> None:
        key_path = Path(self.key_path.get())
        if not key_path.exists():
            messagebox.showerror("پشتیبان‌گیری", "کلید خصوصی پیدا نشد.")
            return
        first = simpledialog.askstring("رمز پشتیبان", "یک رمز قوی برای فایل پشتیبان وارد کنید:", show="*", parent=self.root)
        if not first:
            return
        second = simpledialog.askstring("تکرار رمز", "همان رمز را دوباره وارد کنید:", show="*", parent=self.root)
        if first != second:
            messagebox.showerror("رمز پشتیبان", "رمزها یکسان نیستند.")
            return
        default_name = f"private-key-backup-{datetime.now().strftime('%Y%m%d-%H%M')}.enc"
        path = filedialog.asksaveasfilename(
            title="ذخیرهٔ پشتیبان رمزگذاری‌شده",
            initialdir=str(KEYS),
            initialfile=default_name,
            defaultextension=".enc",
            filetypes=[("Encrypted backup", "*.enc"), ("All files", "*.*")],
        )
        if not path:
            return
        try:
            blob = core.backup_private_key(key_path.read_bytes(), first)
            Path(path).write_text(json.dumps(blob, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("پشتیبان‌گیری", str(exc))
            return
        self.status_var.set("پشتیبان رمزگذاری‌شده ذخیره شد")
        messagebox.showinfo(
            "پشتیبان‌گیری موفق",
            f"فایل پشتیبان ذخیره شد:\n{path}\n\n"
            "رمز آن را جدا از این فایل و در جای امن نگه دارید. بدون رمز، بازیابی ممکن نیست.",
        )

    def restore_key(self) -> None:
        path = filedialog.askopenfilename(
            title="انتخاب فایل پشتیبان کلید",
            initialdir=str(KEYS),
            filetypes=[("Encrypted backup", "*.enc *.json"), ("All files", "*.*")],
        )
        if not path:
            return
        passphrase = simpledialog.askstring("رمز پشتیبان", "رمز فایل پشتیبان را وارد کنید:", show="*", parent=self.root)
        if not passphrase:
            return
        try:
            pem = core.restore_private_key(Path(path).read_text(encoding="utf-8"), passphrase)
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("بازیابی کلید", str(exc))
            return
        target = Path(self.key_path.get())
        if target.exists() and not messagebox.askyesno(
            "جایگزینی کلید", f"کلید فعلی وجود دارد:\n{target}\n\nجایگزین شود؟"
        ):
            return
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(pem)
            try:
                os.chmod(target, 0o600)
            except Exception:  # noqa: BLE001
                pass
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("بازیابی کلید", str(exc))
            return
        self.refresh_status()
        messagebox.showinfo("بازیابی موفق", f"کلید خصوصی بازیابی شد:\n{target}")


    def check_owner_code(self) -> None:
        code = simpledialog.askstring(
            "بررسی کد owner", "کد owner را وارد کنید (فقط بررسی می‌شود؛ جایی ذخیره نمی‌شود):",
            show="*", parent=self.root,
        )
        if not code:
            return
        if core.is_owner_code(code):
            messagebox.showinfo("کد owner", "✔ معتبر است — با این کد، برنامه روی هر دستگاهی برای همیشه owner می‌شود.")
        else:
            messagebox.showerror("کد owner", "✖ کد owner معتبر نیست.")

    def change_owner_code(self) -> None:
        code = simpledialog.askstring(
            "تغییر کد owner", "کد owner تازه (حداقل ۸ نویسه) را وارد کنید:",
            show="*", parent=self.root,
        )
        if code is None:
            return
        code = code.strip()
        if len(code) < 8:
            messagebox.showwarning("تغییر کد owner", "کد باید حداقل ۸ نویسه باشد.")
            return
        new_hash = core.owner_code_hash(code)
        config = BASE.parent / "src" / "license" / "config.ts"
        if not config.exists():
            messagebox.showinfo(
                "تغییر کد owner",
                "فایل برنامه (config.ts) کنار این ابزار نیست.\n\n"
                f"این هَش تازه را در src/license/config.ts جایگزین OWNER_CODE_SHA256 کنید:\n\n{new_hash}",
            )
            return
        if not messagebox.askyesno(
            "تغییر کد owner",
            f"هَش جدید:\n{new_hash}\n\nدر فایل زیر جایگزین شود؟\n{config}",
        ):
            return
        try:
            updated = core.update_owner_hash_in_config(new_hash, config)
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("تغییر کد owner", str(exc))
            return
        self.refresh_status()
        messagebox.showinfo(
            "تغییر کد owner",
            f"به‌روزرسانی شد:\n{updated}\n\n"
            "برنامه را دوباره بسازید و به دستگاه‌ها برسانید؛ کد قبلی در نسخه‌های تازه دیگر کار نمی‌کند.",
        )


def main() -> None:
    root = tk.Tk()
    LicenseManagerApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
