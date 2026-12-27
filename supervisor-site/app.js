// نمای ناظران — فقط خواندنی. داده‌ی رمزگذاری‌شده را در مرورگر با رمز عبور باز می‌کند.
// قالب فایل: format "sarafi-supervisor-v1"، KDF = PBKDF2-SHA256، رمزنگاری = AES-GCM.

const DATA_URL = "data/balances.enc.json";
const enc = new TextEncoder();
const dec = new TextDecoder();

let state = null; // داده‌ی رمزگشایی‌شده فقط در حافظه‌ی همین تب نگه داشته می‌شود
let meta = null;

const $ = (id) => document.getElementById(id);

function show(view) {
  for (const v of ["view-unlock", "view-list", "view-detail"]) $(v).hidden = v !== view;
  $("lock").hidden = view === "view-unlock";
}

function fromB64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function decrypt(doc, passphrase) {
  if (!globalThis.crypto?.subtle) throw new Error("مرورگر از رمزنگاری پشتیبانی نمی‌کند (نیاز به HTTPS)");
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: fromB64(doc.kdf.salt), iterations: doc.kdf.iterations, hash: doc.kdf.hash },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(doc.cipher.iv) },
    key,
    fromB64(doc.data)
  );
  return JSON.parse(dec.decode(plain));
}

const fmt = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function curOf(code) {
  return state.currencies.find((c) => c.code === code) || { code, name: code, symbol: "" };
}

function balanceChips(balances) {
  const frag = document.createDocumentFragment();
  if (!balances.length) {
    const span = document.createElement("span");
    span.className = "muted";
    span.textContent = "بدون بیلانس";
    frag.append(span);
    return frag;
  }
  for (const b of balances) {
    const c = curOf(b.code);
    const chip = document.createElement("span");
    chip.className = "bal " + (b.amount > 0 ? "pos" : b.amount < 0 ? "neg" : "");
    chip.textContent = `${c.name}: ${fmt(b.amount)}`;
    frag.append(chip);
  }
  return frag;
}

function nonZero(c) {
  return c.balances.filter((b) => Math.abs(b.amount) > 0.00001);
}

function renderList() {
  const q = $("search").value.trim().toLowerCase();
  const rows = $("rows");
  rows.replaceChildren();
  const list = state.customers.filter(
    (c) => !q || c.name.toLowerCase().includes(q) || String(c.account).includes(q)
  );
  $("count").textContent = `${list.length} مشتری`;
  for (const c of list) {
    const tr = document.createElement("tr");
    const acc = document.createElement("td");
    acc.className = "ltr";
    acc.textContent = c.account;
    const name = document.createElement("td");
    const a = document.createElement("a");
    a.href = `#customer/${encodeURIComponent(c.account)}`;
    a.textContent = c.name;
    a.style.color = "inherit";
    name.append(a);
    const bal = document.createElement("td");
    bal.append(balanceChips(nonZero(c)));
    tr.append(acc, name, bal);
    rows.append(tr);
  }
}

function renderDetail(account) {
  const c = state.customers.find((x) => String(x.account) === String(account));
  if (!c) {
    show("view-list");
    return;
  }
  $("detName").textContent = c.name;
  $("detAccount").textContent = c.account;
  const body = $("detRows");
  body.replaceChildren();
  const all = state.currencies.map((cur) => {
    const found = c.balances.find((b) => b.code === cur.code);
    return { code: cur.code, amount: found ? found.amount : 0 };
  });
  for (const b of all) {
    const cur = curOf(b.code);
    const tr = document.createElement("tr");
    const n = document.createElement("td");
    n.textContent = `${cur.name} (${cur.code})`;
    const v = document.createElement("td");
    v.className = "ltr";
    v.textContent = fmt(b.amount);
    const s = document.createElement("td");
    s.textContent = b.amount > 0 ? "بنام (بدهکار)" : b.amount < 0 ? "جمع (طلبکار)" : "صفر";
    tr.append(n, v, s);
    body.append(tr);
  }
  show("view-detail");
}

function route() {
  if (!state) return show("view-unlock");
  const h = location.hash;
  const m = h.match(/^#customer\/(.+)$/);
  if (m) return renderDetail(decodeURIComponent(m[1]));
  renderList();
  show("view-list");
}

function lock() {
  state = null;
  $("pass").value = "";
  $("search").value = "";
  $("rows").replaceChildren();
  history.replaceState(null, "", location.pathname);
  show("view-unlock");
}

async function loadMeta() {
  const res = await fetch(DATA_URL, { cache: "no-store" });
  if (!res.ok) throw new Error("فایل داده پیدا نشد");
  meta = await res.json();
  if (meta.format !== "sarafi-supervisor-v1") throw new Error("قالب داده ناشناخته است");
  if (meta.sample) $("sampleBadge").hidden = false;
  $("updated").textContent = "آخرین به‌روزرسانی: " + new Date(meta.updated_at).toLocaleString("fa-AF");
}

$("unlockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("unlockError").hidden = true;
  const pass = $("pass").value;
  try {
    state = await decrypt(meta, pass);
    $("pass").value = "";
    location.hash = "#list";
    route();
  } catch {
    state = null;
    $("unlockError").textContent = "رمز نادرست است یا داده خراب است.";
    $("unlockError").hidden = false;
  }
});

$("search").addEventListener("input", () => state && renderList());
$("lock").addEventListener("click", lock);
window.addEventListener("hashchange", route);

loadMeta().then(route).catch((err) => {
  $("globalError").textContent = String(err.message || err);
  $("globalError").hidden = false;
  show("view-unlock");
});
