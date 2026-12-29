/* نمای ناظران — فقط خواندنی.
 * اسکریپت کلاسیک است تا روی file:// (دوبار کلیک) هم اجرا شود.
 * قالب داده: format "sarafi-supervisor-v1"، KDF = PBKDF2-SHA256، رمزنگاری = AES-GCM.
 * مجموع‌ها همیشه به تفکیک ارز محاسبه می‌شوند؛ هرگز ارزهای مختلف با هم جمع نمی‌شوند.
 */
(function () {
  "use strict";

  var DATA_URL = "data/balances.enc.json";
  var EPS = 0.00001;
  var enc = new TextEncoder();
  var dec = new TextDecoder();

  var state = null; // داده‌ی رمزگشایی‌شده، فقط در حافظه‌ی همین تب
  var meta = null;  // متادیتای رمزگذاری (بدون داده‌ی خوانا)

  function $(id) { return document.getElementById(id); }

  function show(view) {
    ["view-unlock", "view-list", "view-detail"].forEach(function (v) {
      $(v).hidden = v !== view;
    });
    $("lock").hidden = view === "view-unlock";
    if (view === "view-unlock") $("pass").focus();
  }

  function fromB64(s) {
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function fa(n) { return Number(n).toLocaleString("fa-IR"); }

  // برای جستجو: ارقام فارسی/عربی به لاتین، حروف کوچک، و حذف فاصله‌های اضافی
  function norm(s) {
    return String(s)
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/\u064A/g, "\u06CC").replace(/\u0643/g, "\u06A9")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function fmt(n) {
    return Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function curLabel(c) {
    var code = c.code && c.code.length <= 8 ? " (" + c.code + ")" : "";
    return c.name + code;
  }

  function curOf(code) {
    for (var i = 0; i < state.currencies.length; i++) {
      if (state.currencies[i].code === code) return state.currencies[i];
    }
    return { code: code, name: code, symbol: "" };
  }

  function dirClass(amount) {
    if (amount > EPS) return "pos";
    if (amount < -EPS) return "neg";
    return "zero";
  }

  function dirText(amount) {
    if (amount > EPS) return "بنام · مشتری بدهکار است";
    if (amount < -EPS) return "جمع · مشتری طلبکار است";
    return "صفر";
  }

  // رمزگشایی: PBKDF2 → کلید AES-GCM → باز کردن. رمز غلط خطای AES-GCM می‌دهد.
  async function decrypt(doc, passphrase) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("insecure");
    }
    var baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    var key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: fromB64(doc.kdf.salt), iterations: doc.kdf.iterations, hash: doc.kdf.hash },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
    var plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(doc.cipher.iv) }, key, fromB64(doc.data));
    return JSON.parse(dec.decode(plain));
  }

  /* ---------- نمای فهرست ---------- */

  function fillCurrencyFilter() {
    var sel = $("ccyFilter");
    sel.replaceChildren();
    sel.append(el("option", "", "همه‌ی ارزها"));
    sel.firstChild.value = "";
    state.currencies.forEach(function (c) {
      var o = el("option", "", curLabel(c));
      o.value = c.code;
      sel.append(o);
    });
  }

  function renderTotals() {
    var box = $("ccyTotals");
    box.replaceChildren();
    box.append(el("span", "stat-label", "مجموع به تفکیک ارز"));
    state.currencies.forEach(function (c) {
      var pos = 0, neg = 0;
      state.customers.forEach(function (cu) {
        cu.balances.forEach(function (b) {
          if (b.code !== c.code) return;
          if (b.amount > 0) pos += b.amount; else neg += b.amount;
        });
      });
      if (Math.abs(pos) < EPS && Math.abs(neg) < EPS) return;
      var row = el("div", "ccy-row");
      row.append(el("span", "", curLabel(c)));
      var v = el("span", "ltr");
      v.append(el("span", "pos", "بنام " + fmt(pos)), document.createTextNode("  "), el("span", "neg", "جمع " + fmt(neg)));
      row.append(v);
      box.append(row);
    });
  }

  function renderStats() {
    var active = state.customers.filter(function (c) {
      return c.balances.some(function (b) { return Math.abs(b.amount) > EPS; });
    }).length;
    $("statCustomers").textContent = fa(state.customers.length);
    $("statActive").textContent = fa(active) + " مشتری با بیلانس";
    $("statCurrencies").textContent = fa(state.currencies.length);
    renderTotals();
  }

  function renderList() {
    var q = norm($("search").value);
    var onlyActive = $("onlyActive").checked;
    var onlyTemp = $("onlyTemp").checked;
    var ccy = $("ccyFilter").value;
    var rows = $("rows");
    rows.replaceChildren();

    var list = state.customers.filter(function (c) {
      if (q && norm(c.name).indexOf(q) === -1 && norm(c.account).indexOf(q) === -1) return false;
      var bals = c.balances.filter(function (b) { return !ccy || b.code === ccy; });
      if (onlyActive && !bals.some(function (b) { return Math.abs(b.amount) > EPS; })) return false;
      if (onlyTemp && !c.temporary) return false;
      return true;
    });

    $("count").textContent = fa(list.length) + " مشتری";
    $("empty").hidden = list.length > 0;

    list.forEach(function (c) {
      var tr = el("tr");
      tr.tabIndex = 0;
      tr.setAttribute("role", "link");
      var go = function () { location.hash = "#customer/" + encodeURIComponent(c.account); };
      tr.addEventListener("click", go);
      tr.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });

      tr.append(el("td", "ltr", c.account));
      var nameCell = el("td");
      nameCell.append(el("span", "cust-name", c.name));
      if (c.temporary) nameCell.append(document.createTextNode(" "), el("span", "tag", "متفرقه"));
      tr.append(nameCell);

      var tdBal = el("td");
      var chips = el("div", "chips");
      var shown = c.balances.filter(function (b) { return !ccy || b.code === ccy; });
      if (!shown.length) chips.append(el("span", "chip zero", "بدون بیلانس"));
      shown.forEach(function (b) {
        var cur = curOf(b.code);
        chips.append(el("span", "chip " + dirClass(b.amount), cur.name + ": " + fmt(b.amount)));
      });
      tdBal.append(chips);
      tr.append(tdBal);

      tr.append(el("td", "go", "‹"));
      rows.append(tr);
    });
  }

  /* ---------- نمای جزئیات ---------- */

  function renderDetail(account) {
    var c = null;
    for (var i = 0; i < state.customers.length; i++) {
      if (String(state.customers[i].account) === String(account)) { c = state.customers[i]; break; }
    }
    if (!c) { location.hash = "#list"; return; }

    $("detName").textContent = c.name;
    $("detTag").hidden = !c.temporary;
    $("detAccount").textContent = c.account;
    document.title = c.name + " · نمای بیلانس";

    var cards = $("detCards");
    cards.replaceChildren();
    var maxAbs = 0;
    var rowsData = state.currencies.map(function (cur) {
      var f = null;
      for (var j = 0; j < c.balances.length; j++) if (c.balances[j].code === cur.code) f = c.balances[j];
      var amount = f ? f.amount : 0;
      if (Math.abs(amount) > maxAbs) maxAbs = Math.abs(amount);
      return { cur: cur, amount: amount };
    });

    rowsData.forEach(function (r) {
      var cls = dirClass(r.amount);
      var card = el("div", "glass ccy-card " + cls);
      card.append(el("div", "ccy-name", r.cur.name));
      if (r.cur.code && r.cur.code.length <= 8) card.append(el("div", "ccy-code", r.cur.code));
      card.append(el("div", "ccy-amount ltr", fmt(r.amount)));
      card.append(el("div", "ccy-dir", dirText(r.amount)));
      var bar = el("div", "bar");
      var fill = el("span");
      fill.style.width = (maxAbs ? Math.round((Math.abs(r.amount) / maxAbs) * 100) : 0) + "%";
      bar.append(fill);
      card.append(bar);
      cards.append(card);
    });
    show("view-detail");
  }

  /* ---------- مسیریابی و قفل ---------- */

  function route() {
    if (!state) { show("view-unlock"); return; }
    var m = location.hash.match(/^#customer\/(.+)$/);
    if (m) { renderDetail(decodeURIComponent(m[1])); return; }
    renderStats();
    renderList();
    show("view-list");
    document.title = "نمای بیلانس مشتریان · صرافی سلطانی";
  }

  function lock() {
    state = null;
    $("pass").value = "";
    $("search").value = "";
    $("onlyActive").checked = false;
    $("onlyTemp").checked = false;
    $("ccyFilter").value = "";
    $("rows").replaceChildren();
    $("ccyTotals").replaceChildren();
    $("detCards").replaceChildren();
    history.replaceState(null, "", location.pathname + location.search);
    document.title = "نمای بیلانس مشتریان · صرافی سلطانی";
    show("view-unlock");
  }

  function setBusy(on) {
    $("unlockBtn").classList.toggle("loading", on);
    $("unlockBtn").disabled = on;
  }

  /* ---------- بارگذاری داده ---------- */

  async function loadMeta() {
    var doc = null;
    if (location.protocol === "file:") {
      // نسخه‌ی اسکریپتی (کار با file:// هم)
      if (!window.SARAFI_DATA) {
        throw new Error("داده پیدا نشد. فایل data/balances.enc.js باید کنار این صفحه باشد.");
      }
      doc = window.SARAFI_DATA;
    } else {
      // روی وب همیشه JSON تازه خوانده می‌شود. نسخهٔ <script> کش مرورگر و GitHub Pages
      // (تا ۱۰ دقیقه) را نگه می‌دارد و داده‌های قدیمی را نشان می‌دهد؛ پس فقط پشتیبان است.
      try {
        var res = await fetch(DATA_URL + "?t=" + Date.now(), { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        doc = await res.json();
      } catch (err) {
        if (!window.SARAFI_DATA) throw new Error("فایل داده پیدا نشد");
        doc = window.SARAFI_DATA;
      }
    }
    if (!doc || doc.format !== "sarafi-supervisor-v1") throw new Error("قالب داده ناشناخته است");
    meta = doc;
    if (doc.sample) $("sampleBadge").hidden = false;
    refreshFreshness();
    setInterval(refreshFreshness, 30000);
  }

  // تازگی داده: اگر برنامه‌ی صرافی بسته یا ارسال متوقف شده باشد، ناظر هشدار می‌بیند.
  function refreshFreshness() {
    if (!meta || !meta.updated_at) return;
    var t = new Date(meta.updated_at).getTime();
    if (isNaN(t)) return;
    var mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    var label;
    if (mins < 1) label = "همین الان";
    else if (mins < 60) label = mins + " دقیقه پیش";
    else if (mins < 60 * 24) label = Math.round(mins / 60) + " ساعت پیش";
    else label = Math.round(mins / 1440) + " روز پیش";
    var pill = $("updated");
    pill.textContent = "آخرین به‌روزرسانی: " + label;
    pill.classList.toggle("stale", mins >= 15);
    pill.title = new Date(meta.updated_at).toLocaleString("fa-AF");
  }

  /* ---------- رویدادها ---------- */

  $("unlockForm").addEventListener("submit", async function (e) {
    e.preventDefault();
    $("unlockError").hidden = true;
    var pass = $("pass").value;
    if (!meta) { $("unlockError").textContent = "داده هنوز بارگذاری نشده است."; $("unlockError").hidden = false; return; }
    setBusy(true);
    try {
      state = await decrypt(meta, pass);
      $("pass").value = "";
      fillCurrencyFilter();
      if (location.hash.indexOf("#customer/") === 0) route();
      else location.hash = "#list";
      if (location.hash === "#list") route();
    } catch (err) {
      state = null;
      $("unlockError").textContent = err && err.message === "insecure"
        ? "این مرورگر رمزنگاری را پشتیبانی نمی‌کند یا صفحه از آدرس امن (HTTPS) باز نشده است."
        : "رمز نادرست است.";
      $("unlockError").hidden = false;
      $("pass").select();
    } finally {
      setBusy(false);
    }
  });

  $("toggle").addEventListener("click", function () {
    var inp = $("pass");
    inp.type = inp.type === "password" ? "text" : "password";
    this.setAttribute("aria-label", inp.type === "password" ? "نمایش رمز" : "پنهان کردن رمز");
  });

  $("search").addEventListener("input", function () { if (state) renderList(); });
  $("onlyActive").addEventListener("change", function () { if (state) renderList(); });
  $("onlyTemp").addEventListener("change", function () { if (state) renderList(); });
  $("ccyFilter").addEventListener("change", function () { if (state) renderList(); });
  $("lock").addEventListener("click", lock);
  $("printBtn").addEventListener("click", function () { window.print(); });
  window.addEventListener("hashchange", route);

  loadMeta().then(function () { show("view-unlock"); }).catch(function (err) {
    $("globalError").textContent = String(err && err.message ? err.message : err);
    $("globalError").hidden = false;
    show("view-unlock");
  });
})();
