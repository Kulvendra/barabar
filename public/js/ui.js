// Small UI toolkit: escaping, icons, avatars, form fields, snackbars, dialogs, date helpers.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape text for safe use inside HTML. Every piece of user data goes through this. */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

// Our own icon names mapped to Material Symbols (Rounded). The font in /fonts holds only
// these glyphs, so adding an icon means re-downloading the font (see README).
const ICONS = {
  plus: "add", x: "close", check: "check", done: "check_circle", search: "search",
  chevronRight: "chevron_right", arrowRight: "arrow_forward", back: "arrow_back", expand: "expand_more",
  copy: "content_copy", share: "share", settings: "settings", users: "group", user: "person",
  invite: "person_add", join: "group_add", leave: "person_remove", logout: "logout",
  receipt: "receipt_long", balances: "account_balance_wallet", swap: "sync_alt", settle: "handshake",
  clock: "history", download: "download", trash: "delete", pencil: "edit", home: "home",
  banknote: "payments", chart: "bar_chart", offline: "cloud_off", lock: "lock", unlock: "lock_open",
  spark: "add_circle", link: "link", linkOff: "link_off", info: "info",
  sync: "sync", admin: "shield_person",
  badge: "badge", pdf: "picture_as_pdf", image: "image", upload: "upload_file", view: "visibility", deleteForever: "delete_forever",
  sms: "sms", mail: "mail", chat: "chat", contacts: "contacts", verified: "verified", schedule: "schedule",
  // categories
  general: "sell", food: "restaurant", groceries: "shopping_cart", transport: "directions_car",
  housing: "cottage", utilities: "bolt", entertainment: "movie", shopping: "shopping_bag",
  travel: "flight", health: "medical_services",
};

export function icon(name, cls = "") {
  return `<span class="mi ${cls}" aria-hidden="true">${ICONS[name] || ICONS.general}</span>`;
}

export const CATEGORIES = [
  { id: "general", name: "General" },
  { id: "food", name: "Food & drink" },
  { id: "groceries", name: "Groceries" },
  { id: "transport", name: "Transport" },
  { id: "housing", name: "Rent & housing" },
  { id: "utilities", name: "Bills & utilities" },
  { id: "entertainment", name: "Entertainment" },
  { id: "shopping", name: "Shopping" },
  { id: "travel", name: "Travel & stay" },
  { id: "health", name: "Health" },
];
export const categoryName = (id) => CATEGORIES.find((c) => c.id === id)?.name || "General";
export const categoryId = (id) => (CATEGORIES.some((c) => c.id === id) ? id : "general");

const HUES = [232, 268, 318, 350, 18, 42, 96, 152, 186, 206];
function hueFor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}
export function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  const chars = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : [parts[0] || "?"];
  return chars.map((p) => Array.from(p)[0].toUpperCase()).join("");
}
const isPhotoUrl = (u) => typeof u === "string" && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//i.test(u);

/**
 * A person's avatar: their Google photo when they have joined with an account, otherwise
 * their initials. The initials sit underneath, so a photo that fails to load is simply hidden.
 */
export function avatar(member, size = "") {
  const m = member || { id: "?", name: "?" };
  const photo = isPhotoUrl(m.photo)
    ? `<img src="${esc(m.photo)}" alt="" referrerpolicy="no-referrer" loading="lazy" decoding="async">` : "";
  return `<span class="av ${size}" style="--h:${hueFor(m.id)}" aria-hidden="true">${esc(initials(m.name))}${photo}</span>`;
}
// A broken photo must never show a broken-image icon.
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement && e.target.closest(".av")) e.target.remove();
}, true);

// ───────── form fields (Material filled style with a floating label) ─────────
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== false && v != null)
  .map(([k, v]) => (v === true ? k : `${k}="${esc(v)}"`)).join(" ");

/** Text, date or number field. `a` holds the input's attributes (id, name, value, …). */
export function field(label, a = {}, { hint = "" } = {}) {
  const type = a.type || "text";
  return `<label class="tf ${type === "date" ? "up" : ""}">
    <input ${attrs({ type, placeholder: " ", autocomplete: "off", ...a })}>
    <span class="tf-label">${esc(label)}</span>${hint ? `<span class="tf-hint">${esc(hint)}</span>` : ""}
  </label>`;
}
export function selectField(label, a, optionsHtml) {
  return `<label class="tf up sel"><select ${attrs(a)}>${optionsHtml}</select>
    <span class="tf-label">${esc(label)}</span>${icon("expand", "tf-arrow")}</label>`;
}
export function textArea(label, a, value = "") {
  return `<label class="tf area"><textarea ${attrs({ placeholder: " ", rows: 2, ...a })}>${esc(value)}</textarea>
    <span class="tf-label">${esc(label)}</span></label>`;
}

// ───────── dates ─────────
const pad = (n) => String(n).padStart(2, "0");
export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function parseISO(iso) {
  const [y, m, d] = String(iso || "").split("-").map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}
const dayFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });
const dayYearFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const monthFmt = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });
export function formatDay(iso) {
  const d = parseISO(iso);
  return d.getFullYear() === new Date().getFullYear() ? dayFmt.format(d) : dayYearFmt.format(d);
}
export const formatMonth = (iso) => monthFmt.format(parseISO(iso));
export function formatWhen(ms) {
  const d = new Date(ms);
  const diff = Date.now() - ms;
  if (diff < 60_000) return "Just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const sameDay = new Date().toDateString() === d.toDateString();
  if (sameDay) return `Today, ${timeFmt.format(d)}`;
  const y = new Date(Date.now() - 86_400_000);
  if (y.toDateString() === d.toDateString()) return `Yesterday, ${timeFmt.format(d)}`;
  return `${dayYearFmt.format(d)}, ${timeFmt.format(d)}`;
}

// ───────── snackbars ─────────
export function toast(message, { action, tone = "", ms = 3200 } = {}) {
  const host = document.getElementById("toasts");
  // Never let messages pile up: keep only the most recent one alongside the new one.
  [...host.children].slice(0, -1).forEach((old) => old.remove());
  const el = document.createElement("div");
  el.className = `toast ${tone}`;
  el.setAttribute("role", tone === "error" ? "alert" : "status");
  el.innerHTML = `<span>${esc(message)}</span>`;
  let timer;
  const close = () => { clearTimeout(timer); el.classList.add("out"); setTimeout(() => el.remove(), 180); };
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "toast-action";
    b.textContent = action.label;
    b.addEventListener("click", () => { close(); action.run(); });
    el.append(b);
  }
  host.append(el);
  timer = setTimeout(close, action ? Math.max(ms, 7000) : ms);
  return close;
}

// ───────── on-screen keyboard ─────────
// On phones (iPhones especially) the keyboard covers the bottom of the page without the
// page being told. The browser then slides everything up to show the field being typed
// in, which pushes the top of a bottom sheet off the screen. So we track the part of
// the screen that is actually visible and let the stylesheet fit sheets inside it.
const vv = window.visualViewport;
if (vv) {
  let queued = false;
  const apply = () => {
    queued = false;
    const root = document.documentElement;
    root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--vv-top", `${Math.round(vv.offsetTop)}px`);
    root.classList.toggle("kb-open", window.innerHeight - vv.height > 120);
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(apply); } };
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  apply();
}
// Keep the field being typed in visible inside a sheet once the keyboard has settled.
document.addEventListener("focusin", (e) => {
  const field = e.target;
  if (!(field instanceof HTMLElement) || !field.closest(".dlg-body") || !field.matches("input, select, textarea")) return;
  setTimeout(() => { if (document.activeElement === field) field.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, 320);
});

// ───────── dialogs ─────────
/**
 * Open a modal dialog (a bottom sheet on phones). `body` and `footer` are HTML strings.
 * Returns { el, close }. The dialog is removed from the page when it closes.
 */
export function openDialog({ title, subtitle = "", body, footer = "", size = "", onClose }) {
  const el = document.createElement("dialog");
  el.className = `dlg ${size}`;
  const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  el.setAttribute("aria-labelledby", titleId);
  el.innerHTML = `
    <div class="dlg-panel">
      <span class="dlg-handle" aria-hidden="true"></span>
      <header class="dlg-head">
        <div>
          <h2 id="${titleId}">${esc(title)}</h2>
          ${subtitle ? `<p class="dlg-sub">${esc(subtitle)}</p>` : ""}
        </div>
        <button type="button" class="icon-btn" data-close aria-label="Close">${icon("x")}</button>
      </header>
      <div class="dlg-body">${body}</div>
      ${footer ? `<footer class="dlg-foot">${footer}</footer>` : ""}
    </div>`;
  document.body.append(el);
  const close = () => el.close();
  el.addEventListener("click", (e) => {
    if (e.target === el || e.target.closest("[data-close]")) close();
  });
  el.addEventListener("close", () => { el.remove(); onClose?.(); });
  el.showModal();
  return { el, close };
}

export function confirmDialog({ title, message, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const d = openDialog({
      title,
      size: "sm",
      body: `<p class="dlg-text">${esc(message)}</p>`,
      footer: `<span class="grow"></span>
        <button type="button" class="btn text" data-close>Cancel</button>
        <button type="button" class="btn ${danger ? "danger" : "filled"}" data-confirm>${esc(confirmLabel)}</button>`,
      onClose: () => resolve(answer),
    });
    d.el.querySelector("[data-confirm]").addEventListener("click", () => { answer = true; d.close(); });
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}
