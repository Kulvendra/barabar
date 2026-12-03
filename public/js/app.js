// Barabar: screens, routing and user actions.
import {
  formatMoney, toMinor, minorToInput, allocate, trimNumber,
  computeOwed, computeBalances, simplifyDebts, pairwiseDebts, summarize,
} from "./money.js";
import {
  onUser, signInWithGoogle, signOutUser, PHONE_LOGIN, sendOtp, setMyName,
  createGroup, joinGroup, leaveGroup, updateGroup, addMember, renameMember, removeMember,
  setAdmins, revokeAccess, deleteGroup, syncGroup,
  addExistingUser, invitePerson, idKey, myKeys, SUPER_KEY, publishSelf, lookupPerson, searchPeople, watchInvitations,
  saveRecord, deleteRecord, watchMyGroups, watchGroup, watchGroupData,
} from "./store.js";
import {
  esc, icon, avatar, field, selectField, toast, openDialog, confirmDialog, copyText,
  CATEGORIES, categoryName, categoryId, todayISO, formatDay, formatMonth, formatWhen,
} from "./ui.js";
import { guessCategory } from "./categorize.js";
import { createIds } from "./ids.js";

const TABS = ["expenses", "balances", "ids", "activity"];
const MAX_MEMBERS = 50;
const RUPEE = "₹";

const S = {
  authReady: false,
  user: null, // { uid, name, email, photo }
  route: { name: "home" },
  tab: "expenses",
  status: "idle", // idle | loading | join | ready | missing | error
  group: null,
  records: [],
  activity: [],
  me: null, // this account's member id in the open group
  myGroups: null, // null while loading
  dataReady: false, // true once the open group's expenses have arrived
  filter: { q: "", cat: "" },
  online: navigator.onLine,
  stopGroups: null,
  stopGroup: null,
  stopData: null,
  watching: null,
  listeners: new Set(), // open dialogs that want to refresh when data changes
  signingIn: false,
  syncing: false,
  keys: [], // hashes of this person's own email and phone, used to find their invitations
  invites: [], // groups they have been invited to and not yet joined
  stopInvites: null,
  otp: { step: "phone", phone: "", code: "", busy: false, error: "" },
};

const $app = document.getElementById("app");

// ─────────────────────────── helpers ───────────────────────────

const LOGO = `<svg class="logo" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="var(--primary)"/><g fill="none" stroke="var(--on-primary)" stroke-width="4" stroke-linecap="round"><path d="M12 15.6h5.6"/><path d="M23.4 15.6h4.6" opacity=".55"/><path d="M12 24.4h16"/></g></svg>`;
const G_LOGO = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

function membersOf(group) {
  return Object.entries(group?.members || {})
    .map(([id, v]) => ({ id, name: v?.name || "Unnamed", order: v?.order ?? 0, uid: v?.uid || "", photo: v?.photo || "", invite: v?.invite || "" }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
const members = () => membersOf(S.group);
function memberOf(id) {
  const v = S.group?.members?.[id];
  return v ? { id, name: v.name, uid: v.uid || "", photo: v.photo || "", invite: v.invite || "" } : { id: id || "?", name: "Former member", uid: "", photo: "", invite: "" };
}
const nameOf = (id) => memberOf(id).name;
const fm = (minor) => formatMoney(minor);
const actor = () => (S.me ? nameOf(S.me) : S.user?.name || "Someone");
const gid = () => S.route.gid;
const groupUrl = (id = gid()) => `${location.origin}/g/${id}`;
const hasAccess = (group) => !!S.user && Array.isArray(group?.uids) && group.uids.includes(S.user.uid);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── roles ──
// The accounts that run a group. Groups made before roles existed have no list: their
// creator is the admin, or failing that the first account that joined. (firestore.rules
// applies exactly the same fallback.)
function adminsOf(group) {
  if (Array.isArray(group?.admins) && group.admins.length) return group.admins;
  if (group?.createdBy) return [group.createdBy];
  return (group?.uids || []).slice(0, 1);
}
/** The super user (see SUPER_KEY) has an admin's powers in every group they belong to. */
const amSuper = () => !!S.user && (S.keys || []).includes(SUPER_KEY);
const amAdmin = () => !!S.user && hasAccess(S.group) && (amSuper() || adminsOf(S.group).includes(S.user.uid));
/** May this person change or delete this entry? Admins: any. Others: only their own. */
const canChange = (record) => amAdmin() || (!!record.createdBy && record.createdBy === S.user?.uid);
/** What to carry over unchanged when saving an existing entry again. */
const keepFrom = (record) => ({ id: record.id, createdAt: record.createdAt, ...(record.createdBy ? { createdBy: record.createdBy } : {}) });
function addedByText(record, editable) {
  const who = members().find((m) => m.uid && m.uid === record.createdBy);
  if (!record.createdBy) return editable ? "" : "Only an admin can change this entry.";
  const name = !who ? "someone who has left the group" : who.id === S.me ? "you" : who.name;
  return editable ? `Added by ${name}.` : `Added by ${name}. Only they or an admin can change it.`;
}

function sortedRecords() {
  return [...S.records].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdMs - a.createdMs));
}

function derive() {
  const ms = members();
  const ids = ms.map((m) => m.id);
  const net = computeBalances(S.records, ids);
  const sum = summarize(S.records, ids);
  const plan = S.group?.simplify === false ? pairwiseDebts(S.records) : simplifyDebts(net);
  const outstanding = Object.values(net).reduce((a, v) => a + (v > 0 ? v : 0), 0);
  return { ms, ids, net, sum, plan, outstanding };
}

function isInvolved(memberId) {
  return S.records.some((r) => r.paidBy === memberId || (r.owed && r.owed[memberId]));
}

function saveFailed(err) {
  console.error(err);
  toast(err?.code === "permission-denied"
    ? "You are not allowed to make that change. Only an admin, or the person who added an entry, can change it."
    : "Could not save. It will retry when you are back online.", { tone: "error" });
}

// ─────────────────────────── sign-in ───────────────────────────

let signInAttempt = 0;
async function signIn() {
  // The button stays usable: if the Google window was closed or lost, clicking again opens a
  // fresh one (the browser cannot always tell us that the old one was closed).
  const attempt = ++signInAttempt;
  S.signingIn = true;
  render();
  try {
    await signInWithGoogle();
  } catch (e) {
    const code = e?.code || "";
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request" || code === "auth/user-cancelled") {
      // The person closed the Google window. Nothing to report.
    } else if (code === "auth/popup-blocked") {
      toast("Your browser blocked the Google window. Allow pop-ups for this site and try again.", { tone: "error", ms: 7000 });
    } else if (code === "auth/network-request-failed") {
      toast("You appear to be offline. Connect to the internet to sign in.", { tone: "error" });
    } else if (code === "auth/operation-not-allowed" || code === "auth/configuration-not-found" || code === "auth/unauthorized-domain") {
      toast("Google sign-in is not switched on for this app yet.", { tone: "error", ms: 7000 });
      console.error(e);
    } else {
      toast("Could not sign in. Please try again.", { tone: "error" });
      console.error(e);
    }
  } finally {
    if (attempt === signInAttempt) {
      S.signingIn = false;
      render();
    }
  }
}

onUser((user) => {
  const changed = (S.user?.uid || "") !== (user?.uid || "");
  S.user = user;
  S.authReady = true;
  if (changed) {
    stopGroupWatch();
    ids.setUser(user);
    S.stopGroups?.();
    S.stopGroups = null;
    S.stopInvites?.();
    S.stopInvites = null;
    S.myGroups = null;
    S.invites = [];
    S.keys = [];
    identityFor = "";
    otpConfirmation = null;
    S.otp = { step: "phone", phone: "", code: "", busy: false, error: "" };
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    if (user) {
      S.stopGroups = watchMyGroups(user.uid, (list) => {
        S.myGroups = list.sort((a, b) => b.updatedMs - a.updatedMs);
        render();
      }, (err) => { console.error(err); S.myGroups = S.myGroups || []; render(); });
    }
  }
  if (user && !user.needsName) connectIdentity(user);
  onRoute();
});

// Once we know who this is: work out the hashes of their email and phone, publish their
// name and photo under those so friends can find them, and listen for invitations.
let identityFor = "";
async function connectIdentity(user) {
  const stamp = `${user.uid}|${user.name}|${user.photo}`;
  if (identityFor === stamp) return;
  identityFor = stamp;
  try {
    const keys = await myKeys(user);
    if (S.user?.uid !== user.uid) return;
    S.keys = keys;
    publishSelf(user, keys).catch((e) => console.error(e));
    S.stopInvites?.();
    S.stopInvites = keys.length
      ? watchInvitations(user.uid, keys, (list) => { S.invites = list; render(); }, (e) => console.error(e))
      : null;
    render();
  } catch (e) {
    console.error(e);
  }
}

// ─────────────────────────── sign-in by phone code ───────────────────────────

let otpConfirmation = null;

/** Turn what someone typed into an email address or a phone number in +91… form. */
function parseContact(raw) {
  const v = String(raw || "").trim();
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) return { kind: "email", value: v.toLowerCase() };
  let n = v.replace(/[\s\-().]/g, "");
  if (!/^\+?\d{8,15}$/.test(n)) return null;
  if (n.startsWith("+")) { /* already international */ }
  else if (n.length === 10) n = `+91${n}`;
  else if (n.length === 11 && n.startsWith("0")) n = `+91${n.slice(1)}`;
  else if (n.length === 12 && n.startsWith("91")) n = `+${n}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(n) ? { kind: "tel", value: n } : null;
}

function otpMessage(e, sending) {
  const code = e?.code || "";
  if (code === "auth/invalid-phone-number") return "That number does not look right. Check it and try again.";
  if (code === "auth/too-many-requests" || code === "auth/quota-exceeded") return "Too many attempts. Please wait a while and try again.";
  if (code === "auth/network-request-failed") return "You appear to be offline. Connect to the internet and try again.";
  if (code === "auth/invalid-verification-code" || code === "auth/missing-verification-code") return "That code is not right. Check the text message and try again.";
  if (code === "auth/code-expired") return "That code has expired. Send a new one.";
  if (code === "auth/operation-not-allowed" || code === "auth/billing-not-enabled") return "Sign-in by text message is not available right now. Use Google instead.";
  return sending ? "Could not send the code. Please try again." : "Could not sign in. Please try again.";
}

async function requestOtp(raw) {
  const p = parseContact(raw);
  if (!p || p.kind !== "tel") {
    S.otp = { ...S.otp, phone: String(raw || ""), error: "Enter a valid mobile number." };
    return render();
  }
  S.otp = { ...S.otp, phone: p.value, busy: true, error: "" };
  render();
  try {
    otpConfirmation = await sendOtp(p.value);
    S.otp = { step: "code", phone: p.value, code: "", busy: false, error: "" };
  } catch (e) {
    console.error(e);
    S.otp = { ...S.otp, busy: false, error: otpMessage(e, true) };
  }
  render();
}

async function submitOtpCode(form) {
  const code = form.elements.code.value.replace(/\D/g, "");
  if (code.length !== 6 || !otpConfirmation) {
    S.otp = { ...S.otp, code, error: "Enter the 6-digit code from the text message." };
    return render();
  }
  S.otp = { ...S.otp, code, busy: true, error: "" };
  render();
  try {
    await otpConfirmation.confirm(code); // signs in; onUser takes over from here
  } catch (e) {
    // A mistyped or expired code is an everyday event, not a fault worth logging.
    if (!["auth/invalid-verification-code", "auth/code-expired", "auth/missing-verification-code"].includes(e?.code)) console.error(e);
    S.otp = { ...S.otp, busy: false, error: otpMessage(e, false) };
    render();
  }
}

async function submitMyName(form) {
  const name = form.elements.name.value.trim().replace(/\s+/g, " ");
  const err = form.querySelector(".form-error");
  if (name.length < 2) { err.textContent = "Enter your name."; err.hidden = false; return; }
  try {
    await setMyName(name.slice(0, 40));
  } catch (e) {
    console.error(e);
    err.textContent = "Could not save your name. Check your connection and try again.";
    err.hidden = false;
  }
}

// ─────────────────────────── routing ───────────────────────────

function parseRoute() {
  const m = location.pathname.match(/^\/g\/([A-Za-z0-9]{20,40})\/?$/);
  if (m) return { name: "group", gid: m[1] };
  // A hotel link: open to anyone who has it, no sign-in.
  const s = location.pathname.match(/^\/s\/([A-Za-z0-9]{32})\/?$/);
  if (s) return { name: "share", token: s[1] };
  return { name: location.pathname === "/" || location.pathname === "/index.html" ? "home" : "notfound" };
}
function go(path) {
  history.pushState(null, "", path);
  onRoute();
  window.scrollTo(0, 0);
}
function onRoute() {
  S.route = parseRoute();
  const hash = location.hash.slice(1);
  S.tab = TABS.includes(hash) ? hash : "expenses";
  if (S.user && S.route.name === "group") {
    if (S.watching !== S.route.gid) startGroupWatch(S.route.gid);
  } else {
    stopGroupWatch();
  }
  render();
}
function stopData() {
  S.stopData?.();
  S.stopData = null;
  S.records = [];
  S.activity = [];
  S.dataReady = false;
  ids.closeGroup();
}
function stopGroupWatch() {
  S.stopGroup?.();
  S.stopGroup = null;
  stopData();
  S.watching = null;
  S.group = null;
  S.me = null;
  S.status = "idle";
  S.filter = { q: "", cat: "" };
}
function startGroupWatch(id) {
  stopGroupWatch();
  S.watching = id;
  S.status = "loading";
  S.stopGroup = watchGroup(id, (g, meta = {}) => {
    if (S.watching !== id) return;
    if (g === undefined) return; // offline and not cached yet: keep waiting
    if (g === null) {
      S.status = "missing";
      S.group = null;
      stopData();
      return dataChanged();
    }
    S.group = g;
    S.me = membersOf(g).find((m) => m.uid === S.user.uid)?.id || null;
    if (hasAccess(g) && S.me) {
      S.status = "ready";
      // A group from before roles existed: write its admin list down once, so that
      // promoting and demoting people works from a real list.
      if (!Array.isArray(g.admins) && amAdmin() && !meta.pending && migratedAdmins !== id) {
        migratedAdmins = id;
        updateGroup(id, { admins: adminsOf(g) }).catch((e) => console.error(e));
      }
      // The server only lets members listen. Right after creating or joining a group the
      // server has not confirmed the membership yet, so wait for that (unless offline, where
      // the device's own copy answers). If a listener is refused anyway, the next update to
      // the group starts it again.
      if (!S.stopData && (!meta.pending || !S.online)) {
        ids.openGroup(id);
        S.stopData = watchGroupData(id, {
          onRecords(list) { if (S.watching === id) { S.records = list; S.dataReady = true; dataChanged(); } },
          onActivity(list) { if (S.watching === id) { S.activity = list; dataChanged(); } },
          onError(err) {
            if (S.watching !== id) return;
            if (err?.code !== "permission-denied") console.error(err);
            S.stopData?.();
            S.stopData = null;
            S.dataReady = false;
          },
        });
      }
    } else {
      // Not a member (yet), or removed while the group was open.
      S.status = "join";
      stopData();
    }
    dataChanged();
  }, (err) => {
    console.error(err);
    if (S.watching === id && S.status !== "ready") { S.status = "error"; render(); }
  });
}
let migratedAdmins = "";
function dataChanged() {
  render();
  S.listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
}

// ─────────────────────────── rendering ───────────────────────────

let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const active = document.activeElement;
    const keep = active && $app.contains(active) && active.id
      ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const chips = document.getElementById("chips")?.scrollLeft || 0;

    let html;
    if (S.route.name === "share") html = ids.viewShare(S.route.token);
    else if (!S.authReady) html = viewLoading();
    else if (!S.user) html = viewSignIn();
    else if (S.user.needsName) html = viewName();
    else if (S.route.name === "home") html = viewHome();
    else if (S.route.name === "notfound") html = viewMessage("Page not found", "That address does not match anything in Barabar.");
    else if (S.status === "missing") html = viewMessage("Group not found", "This link does not match any group. Check that the whole link was copied.");
    else if (S.status === "error") html = viewMessage("Could not load the group", "Check your connection and try again.", true);
    else if (S.status === "join") html = viewJoin();
    else if (S.status !== "ready") html = viewLoading();
    else html = viewGroup();
    $app.innerHTML = html;

    document.title = S.user && S.route.name === "group" && S.group ? `${S.group.name} · Barabar` : "Barabar — Split expenses, stay even";
    if (keep) {
      const el = document.getElementById(keep.id);
      if (el) {
        el.focus({ preventScroll: true });
        try { if (keep.start != null) el.setSelectionRange(keep.start, keep.end); } catch { /* not a text field */ }
      }
    }
    const chipsEl = document.getElementById("chips");
    if (chipsEl) chipsEl.scrollLeft = chips;
    // A field marked data-autofocus takes the cursor once, when its screen first appears.
    const auto = $app.querySelector("[data-autofocus]");
    if (auto && auto.dataset.autofocus !== lastAutofocus && !keep) auto.focus({ preventScroll: true });
    lastAutofocus = auto ? auto.dataset.autofocus : "";
  });
}
let lastAutofocus = "";

const offlinePill = () => (S.online ? "" : `<span class="pill warn" title="Changes are saved on this device and sync when you reconnect">${icon("offline")}<span>Offline</span></span>`);
const accountButton = () => `<button class="avatar-btn" data-action="account" aria-label="Your account" title="${esc(S.user.name)}">
  ${avatar({ id: S.user.uid, name: S.user.name, photo: S.user.photo }, "md")}</button>`;

function topbar(inner = "") {
  return `<header class="topbar">
    <a class="brand" href="/" data-link aria-label="Barabar home">${LOGO}<span class="brand-name">Barabar</span></a>
    ${inner}<span class="grow"></span>${offlinePill()}${S.user ? accountButton() : ""}
  </header>`;
}

function viewLoading() {
  return `<div class="center-state"><div class="spinner" role="status" aria-label="Loading"></div>
    ${S.online ? "" : `<p class="muted">You are offline and this has not been saved on this device yet.</p>`}</div>`;
}

function viewMessage(title, text, retry = false) {
  return `${topbar()}<div class="center-state">
    <div class="state-icon">${icon("linkOff")}</div>
    <h1>${esc(title)}</h1><p class="muted">${esc(text)}</p>
    <div class="row-actions">
      ${retry ? `<button class="btn outlined" data-action="reload">Try again</button>` : ""}
      <a class="btn filled" href="/" data-link>Go to your groups</a>
    </div></div>`;
}

// ─────────────────────────── sign-in screen ───────────────────────────

function viewSignIn() {
  const invited = S.route.name === "group";
  return `<main class="signin">
    <div class="signin-art" aria-hidden="true"></div>
    <section class="signin-hero">
      <div class="brand big">${LOGO}<span class="brand-name">Barabar</span></div>
      <h1>Split the bill.<br>Stay even.</h1>
      <p class="lead">Trips, flatmates, office lunches. Add what was spent and Barabar keeps track of who owes whom, in rupees, to the last paisa.</p>
      <ul class="points">
        <li>${icon("check")}<span>Split equally, by shares, by percentage or by exact amounts</span></li>
        <li>${icon("settle")}<span>Settle up in the fewest payments</span></li>
        <li>${icon("lock")}<span>Only the people in a group can see it</span></li>
      </ul>
    </section>
    <section class="signin-card" aria-labelledby="signin-h">
      <h2 id="signin-h">${invited ? "You've been invited" : "Welcome"}</h2>
      <p class="muted">${invited ? "Sign in to see the group and join it." : "Sign in to create a group or open your groups."}</p>
      <button class="btn google" data-action="sign-in">${G_LOGO}<span>Continue with Google</span></button>
      ${S.signingIn ? `<p class="fine waiting"><span class="spinner sm"></span>Finish signing in in the Google window. If you closed it, tap the button again.</p>` : ""}
      ${otpBlock()}
      <p class="fine">Barabar uses your name${PHONE_LOGIN ? "" : " and Google photo"} so the group knows who you are. It never posts anything or reads your email.</p>
      ${S.online ? "" : `<p class="fine warn">${icon("offline")}You are offline. Connect to sign in.</p>`}
    </section>
  </main>`;
}

function otpBlock() {
  if (!PHONE_LOGIN) return "";
  const o = S.otp;
  const error = o.error ? `<p class="form-error" role="alert">${esc(o.error)}</p>` : "";
  if (o.step === "code") {
    return `<div class="or"><span>enter the code</span></div>
      <form class="otp" data-form="otp-code" novalidate>
        <p class="otp-sent">We sent a 6-digit code by text message to <b>${esc(o.phone)}</b>.</p>
        ${field("6-digit code", { id: "otp-code", name: "code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 6, value: o.code || "", "data-autofocus": "otp-code" })}
        ${error}
        <button class="btn filled block lg" type="submit" ${o.busy ? "disabled" : ""}>${o.busy ? "Checking…" : "Verify and sign in"}</button>
        <div class="row-actions">
          <button type="button" class="btn text" data-action="otp-back">Change number</button>
          <button type="button" class="btn text" data-action="otp-resend" ${o.busy ? "disabled" : ""}>Send again</button>
        </div>
      </form>`;
  }
  return `<div class="or"><span>or use your phone</span></div>
    <form class="otp" data-form="otp-phone" novalidate>
      ${field("Mobile number", { id: "otp-phone", name: "phone", type: "tel", inputmode: "tel", autocomplete: "tel", maxlength: 20, value: o.phone || "" }, { hint: "Indian numbers do not need +91 in front." })}
      ${error}
      <button class="btn tonal block lg" type="submit" ${o.busy ? "disabled" : ""}>${icon("sms")}${o.busy ? "Sending…" : "Send me a code"}</button>
    </form>`;
}

// Someone who signed in by phone has no name yet. Ask once, before anything else.
function viewName() {
  return `<main class="join"><section class="join-card">
    <div class="join-head"><div class="state-icon">${icon("user")}</div><h1>What's your name?</h1>
      <p class="muted">This is how you'll appear to the people you split expenses with.</p></div>
    <form data-form="my-name" novalidate>
      ${field("Your name", { id: "my-name", name: "name", maxlength: 40, autocomplete: "name", "data-autofocus": "my-name" })}
      <p class="form-error" role="alert" hidden></p>
      <button class="btn filled block lg" type="submit">Continue</button>
    </form>
    <div class="row-actions"><button class="btn text" data-action="sign-out">Use a different account</button></div>
  </section></main>`;
}

// ─────────────────────────── home ───────────────────────────

// Before sign-in existed, the groups a person had opened were remembered on their device.
// Offer those here so nobody loses track of a group; opening one lets them join it properly.
function earlierGroups() {
  try {
    const list = JSON.parse(localStorage.getItem("barabar:groups") || "[]");
    const mine = new Set((S.myGroups || []).map((g) => g.id));
    return (Array.isArray(list) ? list : []).filter((r) => /^[A-Za-z0-9]{20,40}$/.test(r?.id || "") && !mine.has(r.id)).slice(0, 10);
  } catch { return []; }
}

function viewHome() {
  const first = S.user.name.split(/\s+/)[0];
  let body;
  if (S.myGroups === null) {
    body = `<div class="center-state short"><div class="spinner" role="status" aria-label="Loading"></div></div>`;
  } else if (!S.myGroups.length) {
    body = `<div class="empty">
      <div class="state-icon">${icon("users")}</div>
      <h2>No groups yet</h2>
      <p class="muted">Create a group for a trip, a flat or a team lunch, then invite the others with a link.</p>
      <button class="btn filled lg" data-action="new-group">${icon("plus")}Create a group</button>
    </div>`;
  } else {
    body = `<ul class="group-grid">${S.myGroups.map((g) => {
      const ms = membersOf(g);
      return `<li><a class="group-card" href="/g/${esc(g.id)}" data-link>
        <span class="group-card-top">
          <span class="stack">${ms.slice(0, 4).map((m) => avatar(m, "md")).join("")}${ms.length > 4 ? `<span class="av md more">+${ms.length - 4}</span>` : ""}</span>
          ${icon("chevronRight", "muted")}
        </span>
        <span class="group-card-name">${esc(g.name)}</span>
        <span class="muted small">${plural(ms.length, "member")} · updated ${esc(formatWhen(g.updatedMs).toLowerCase())}</span>
      </a></li>`;
    }).join("")}</ul>`;
  }
  const earlier = S.myGroups === null ? [] : earlierGroups();
  return `${topbar()}
  <main class="home">
    <div class="page-head">
      <div><p class="overline">Hello, ${esc(first)}</p><h1>Your groups</h1></div>
      ${S.myGroups?.length ? `<button class="btn filled" data-action="new-group">${icon("plus")}New group</button>` : ""}
    </div>
    ${S.invites.length ? `<section class="invites" aria-label="Invitations">
      <h2 class="section-label">${plural(S.invites.length, "invitation")}</h2>
      <ul class="rows">${S.invites.map((g) => {
        const ms = membersOf(g);
        return `<li class="invite-row">
          <span class="stack">${ms.filter((m) => m.uid).slice(0, 3).map((m) => avatar(m)).join("")}</span>
          <span class="row-main"><span class="row-title">${esc(g.name)}</span><span class="row-meta">${plural(ms.length, "member")} · you've been invited</span></span>
          <button class="btn filled sm" data-action="accept-invite" data-id="${esc(g.id)}">Join</button>
        </li>`;
      }).join("")}</ul>
    </section>` : ""}
    ${body}
    ${earlier.length ? `<section class="earlier">
      <h2 class="section-label">Opened on this device before sign-in</h2>
      <ul class="rows">${earlier.map((r) => `<li><a class="row" href="/g/${esc(r.id)}" data-link>
        ${avatar({ id: r.id, name: r.name || "Group" })}
        <span class="row-main"><span class="row-title">${esc(r.name || "Group")}</span><span class="row-meta">Open it to join with your Google account</span></span>
        ${icon("chevronRight", "muted")}</a></li>`).join("")}</ul>
    </section>` : ""}
  </main>
  ${S.myGroups?.length ? `<button class="fab" data-action="new-group" aria-label="New group">${icon("plus")}</button>` : ""}`;
}

function openNewGroupDialog() {
  // People picked for the new group, each found (or not) by their email address.
  const chosen = []; // { value: email, key, person: {uid,name,photo}|null, name }
  let typed = null; // the address currently in the search box, or the people matching what was typed
  let seq = 0;
  let timer = null;
  const me = { id: S.user.uid, name: S.user.name, photo: S.user.photo };

  const d = openDialog({
    title: "New group",
    size: "sm",
    body: `<form id="ng-form" novalidate>
      ${field("Group name", { id: "ng-name", name: "name", maxlength: 80, autofocus: true })}
      <p class="section-label">Members</p>
      <ul class="people" id="ng-chosen"></ul>
      ${field("Search by name or email", { id: "ng-email", type: "text", inputmode: "email", autocapitalize: "none", autocomplete: "off", spellcheck: "false", maxlength: 120 })}
      <ul class="people" id="ng-found"></ul>
      <p class="fine">Start typing a name or email to see people who already use Barabar. For someone new, type their full email address and add them; they can sign in with it later.</p>
      <p class="form-error" id="ng-error" role="alert" hidden></p>
    </form>`,
    footer: `<span class="grow"></span><button type="button" class="btn text" data-close>Cancel</button>
      <button type="submit" form="ng-form" class="btn filled">Create group</button>`,
    onClose: () => clearTimeout(timer),
  });
  const el = d.el;
  const form = el.querySelector("#ng-form");
  const err = el.querySelector("#ng-error");
  const emailEl = el.querySelector("#ng-email");
  const chosenEl = el.querySelector("#ng-chosen");
  const foundEl = el.querySelector("#ng-found");
  const fail = (msg, focusEl) => { err.textContent = msg; err.hidden = false; focusEl?.focus(); };

  function drawChosen() {
    chosenEl.innerHTML = `<li class="person">${avatar(me)}<span class="who"><span class="who-name">${esc(me.name)}</span>
        <span class="who-id">${esc(S.user.email || S.user.phone)}</span></span><span class="pill">You · Admin</span></li>`
      + chosen.map((c, i) => `<li class="person">
        ${avatar(c.person ? { id: c.person.uid, name: c.person.name, photo: c.person.photo } : { id: c.key, name: c.name })}
        <span class="who"><span class="who-name">${esc(c.person ? c.person.name : c.name)}</span>
          ${c.value ? `<span class="who-id">${esc(c.value)} · </span>` : ""}${c.person
            ? `<span class="who-status ok">${icon("verified")}On Barabar</span>`
            : `<span class="who-status wait">${icon("schedule")}Not on Barabar yet</span>`}</span>
        <button type="button" class="icon-btn" data-rm="${i}" aria-label="Remove ${esc(c.person ? c.person.name : c.name)}">${icon("x")}</button>
      </li>`).join("");
  }

  function drawFound() {
    // Leave the name box alone while it is being typed in.
    if (foundEl.contains(document.activeElement) && document.activeElement.matches("[data-name]")) return;
    const t = typed;
    if (!t) { foundEl.innerHTML = ""; return; }
    const line = (who, name, status, action = "") => `<li class="person">${avatar(who)}
      <span class="who"><span class="who-name">${esc(name)}</span>${status}</span>${action ? `<span class="who-actions">${action}</span>` : ""}</li>`;
    if (t.status === "searching") {
      foundEl.innerHTML = `<li class="person"><span class="who"><span class="who-status">Searching…</span></span></li>`;
    } else if (t.status === "suggest") {
      // People who already use Barabar and match what was typed.
      foundEl.innerHTML = t.list.length
        ? t.list.map((u, i) => line({ id: u.uid, name: u.name, photo: u.photo }, u.name,
          `<span class="who-status ok">${icon("verified")}On Barabar</span>`,
          `<button type="button" class="btn filled sm" data-sug="${i}">${icon("plus")}Add</button>`)).join("")
        : `<li class="person"><span class="who"><span class="who-status">No one on Barabar matches "${esc(t.q)}" yet. To add someone new, type their full email address.</span></span></li>`;
    } else if (t.status === "self") {
      foundEl.innerHTML = line(me, me.name, `<span class="who-status">That is you. You are already in the group.</span>`);
    } else if (t.status === "dup") {
      foundEl.innerHTML = line({ id: t.value, name: t.value }, t.value, `<span class="who-status">Already added above.</span>`);
    } else if (t.status === "checking") {
      foundEl.innerHTML = line({ id: t.value, name: t.value }, t.value, `<span class="who-status">Checking…</span>`);
    } else if (t.person) {
      foundEl.innerHTML = line({ id: t.person.uid, name: t.person.name, photo: t.person.photo }, t.person.name,
        `<span class="who-id">${esc(t.value)} · </span><span class="who-status ok">${icon("verified")}On Barabar</span>`,
        `<button type="button" class="btn filled sm" data-pick>${icon("plus")}Add</button>`);
    } else {
      foundEl.innerHTML = line({ id: t.value, name: t.name || t.value }, t.value,
        `<span class="who-status">${t.status === "offline" ? "Could not check right now. You can still add them." : "Not on Barabar yet. You can still add them."}</span>`,
        `<input class="inp" type="text" maxlength="40" data-name value="${esc(t.name || "")}" placeholder="Their name" aria-label="Name for ${esc(t.value)}">
         <button type="button" class="btn filled sm" data-pick>${icon("plus")}Add</button>`);
    }
  }

  emailEl.addEventListener("input", () => {
    clearTimeout(timer);
    err.hidden = true;
    const mine = ++seq;
    const parsed = parseContact(emailEl.value);
    if (!parsed || parsed.kind !== "email") {
      // Not a full address yet: suggest people who already use Barabar.
      const q = emailEl.value.trim();
      if (q.length < 3) { typed = null; return drawFound(); }
      if (!typed || typed.q !== q) { typed = { status: "searching", q, list: [] }; drawFound(); }
      timer = setTimeout(async () => {
        let list = [];
        try { list = await searchPeople(q); } catch (e) { console.error(e); }
        if (mine !== seq) return;
        const taken = new Set([S.user.uid, ...chosen.filter((c) => c.person).map((c) => c.person.uid)]);
        typed = { status: "suggest", q, list: list.filter((u) => !taken.has(u.uid)) };
        drawFound();
      }, 220);
      return;
    }
    if (typed && typed.value === parsed.value) return;
    const t = { value: parsed.value, key: "", person: null, name: guessName(parsed.value), status: "checking" };
    if (S.user.email && parsed.value === S.user.email) t.status = "self";
    else if (chosen.some((c) => c.value === parsed.value)) t.status = "dup";
    typed = t;
    drawFound();
    if (t.status !== "checking") return;
    // Wait for a short pause in typing, then look the address up.
    timer = setTimeout(async () => {
      try {
        t.key = await idKey("email", t.value);
        t.person = await lookupPerson(t.key);
        t.status = t.person && chosen.some((c) => c.person?.uid === t.person.uid) ? "dup" : "";
      } catch (e) {
        console.error(e);
        if (!t.key) t.key = await idKey("email", t.value).catch(() => "");
        t.status = "offline";
      }
      if (mine === seq) drawFound();
    }, 250);
  });

  function pick() {
    const t = typed;
    if (!t || !t.key || ["checking", "self", "dup", "searching", "suggest"].includes(t.status)) return;
    if (chosen.length >= MAX_MEMBERS - 1) return fail(`A group can have up to ${MAX_MEMBERS} people.`);
    if (!t.person) {
      const name = (foundEl.querySelector("[data-name]")?.value || "").trim();
      if (!name) return fail("Enter their name, so the group knows who it is.", foundEl.querySelector("[data-name]"));
      const taken = [me.name, ...chosen.map((c) => (c.person ? c.person.name : c.name))].some((n) => n.toLowerCase() === name.toLowerCase());
      if (taken) return fail(`There is already someone called "${name}". Give this person a different name.`, foundEl.querySelector("[data-name]"));
      t.name = name;
    }
    err.hidden = true;
    chosen.push({ value: t.value, key: t.key, person: t.person, name: t.name });
    typed = null;
    seq += 1;
    emailEl.value = "";
    foundEl.innerHTML = "";
    drawChosen();
    emailEl.focus();
  }

  el.addEventListener("click", (e) => {
    if (e.target.closest("[data-pick]")) return pick();
    const sug = e.target.closest("[data-sug]");
    if (sug && typed?.status === "suggest") {
      const u = typed.list[Number(sug.dataset.sug)];
      if (!u) return;
      if (chosen.length >= MAX_MEMBERS - 1) return fail(`A group can have up to ${MAX_MEMBERS} people.`);
      err.hidden = true;
      chosen.push({ value: "", key: "", person: u, name: u.name });
      typed = null;
      seq += 1;
      clearTimeout(timer);
      emailEl.value = "";
      foundEl.innerHTML = "";
      drawChosen();
      emailEl.focus();
      return;
    }
    const rm = e.target.closest("[data-rm]");
    if (rm) { chosen.splice(Number(rm.dataset.rm), 1); drawChosen(); }
  });
  // Enter in the email or name box adds the person; it must not create the group yet.
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.target === emailEl || e.target.matches?.("[data-name]"))) return;
    e.preventDefault();
    pick();
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return fail("Give the group a name.", form.elements.name);
    if (typed && typed.value && typed.status !== "self" && typed.status !== "dup" && emailEl.value.trim()) {
      return fail(`You typed ${typed.value} but have not added them. Tap Add, or clear the box.`, emailEl);
    }
    const people = chosen.map((c) => (c.person
      ? { name: c.person.name, uid: c.person.uid, photo: c.person.photo || "" }
      : { name: c.name, invite: c.key }));
    const { gid: id, done } = createGroup({ name, user: S.user, people });
    done.catch(saveFailed);
    const invitees = chosen.filter((c) => !c.person).map((c) => c.value);
    const added = chosen.filter((c) => c.person).length;
    d.close();
    go(`/g/${id}`);
    if (invitees.length) {
      // One email to everyone who is not on Barabar yet, ready in the person's own mail app.
      const text = `${S.user.name} added you to "${name}" on Barabar, where we split expenses. Sign in with this email address to see the group: ${location.origin}/g/${id}`;
      openExternal(`mailto:${invitees.join(",")}?subject=${encodeURIComponent(`You've been added to "${name}" on Barabar`)}&body=${encodeURIComponent(text)}`);
      toast(`Group created. Your email app has the invitation for ${invitees.length === 1 ? invitees[0] : `${invitees.length} people`} ready to send.`, { ms: 8000 });
    } else if (added) {
      toast(`Group created with ${plural(added + 1, "member")}.`);
    } else {
      toast("Group created. Invite the others when you are ready.", { action: { label: "Invite", run: shareGroup } });
    }
  });

  drawChosen();
}

// ─────────────────────────── join screen ───────────────────────────

function viewJoin() {
  const g = S.group;
  const ms = membersOf(g);
  const legacy = !Array.isArray(g.uids);
  // The name a member reserved for this person when inviting their email or number.
  const mine = ms.find((m) => !m.uid && m.invite && S.keys.includes(m.invite));
  const invited = !!mine || (g.invited || []).some((k) => S.keys.includes(k));
  const closed = !legacy && g.open === false && !hasAccess(g) && !invited;
  const free = ms.filter((m) => !m.uid && m !== mine);
  const head = `<div class="join-head">
      <span class="stack">${ms.slice(0, 5).map((m) => avatar(m, "lg")).join("")}</span>
      <h1>${esc(g.name)}</h1>
      <p class="muted">${plural(ms.length, "member")}</p>
    </div>`;
  if (closed) {
    return `${topbar()}<main class="join"><section class="join-card">${head}
      <div class="notice">${icon("lock")}<span>This group is not accepting new members right now. Ask someone in the group to turn on the invite link in Group settings, then open this link again.</span></div>
      <a class="btn outlined block" href="/" data-link>Go to your groups</a>
    </section></main>`;
  }
  if (mine) {
    return `${topbar()}<main class="join"><section class="join-card">${head}
      <div class="notice ok">${icon("verified")}<span>You were invited to this group as <b>${esc(mine.name)}</b>.</span></div>
      <button class="btn filled block lg" data-action="join" data-id="${esc(mine.id)}">${icon("join")}Join as ${esc(S.user.name)}</button>
      <p class="fine center">You'll appear in the group with your own name${S.user.photo ? " and photo" : ""}.</p>
    </section></main>`;
  }
  return `${topbar()}<main class="join"><section class="join-card">${head}
    ${free.length ? `<p class="section-label">Which one are you?</p>
      <ul class="pick-list">${free.map((m) => `<li><button type="button" class="pick" data-action="join" data-id="${esc(m.id)}">
        ${avatar(m)}<span>${esc(m.name)}</span>${icon("chevronRight", "muted")}</button></li>`).join("")}</ul>
      <div class="or"><span>or</span></div>` : ""}
    <button class="btn ${free.length ? "tonal" : "filled"} block lg" data-action="join">${icon("join")}Join as ${esc(S.user.name)}</button>
    <p class="fine center">You'll appear in the group with your own name${S.user.photo ? " and photo" : ""}.</p>
  </section></main>`;
}

/** Join `group`, taking over the member entry `claimId` if one was set aside for this person. */
function joinNow(group, claimId) {
  const ms = membersOf(group);
  if (!claimId && ms.length >= MAX_MEMBERS) return toast(`A group can have up to ${MAX_MEMBERS} people.`, { tone: "error" });
  const order = claimId ? group.members[claimId]?.order ?? 0 : Math.max(-1, ...ms.map((m) => m.order)) + 1;
  // Invitations this join uses up: the person's own, and the one attached to the name they take.
  const taken = claimId ? group.members[claimId]?.invite : "";
  const keys = [...new Set([...S.keys, taken].filter((k) => k && (group.invited || []).includes(k)))];
  joinGroup(group.id, { user: S.user, claimId, order, keys, legacy: !Array.isArray(group.uids) }).done
    .then(() => toast(`You joined ${group.name}.`))
    .catch((err) => {
      console.error(err);
      toast(err?.code === "permission-denied" ? "This group is not accepting new members right now." : "Could not join. Check your connection and try again.", { tone: "error" });
    });
}
const doJoin = (claimId) => joinNow(S.group, claimId);

function acceptInvite(id) {
  const group = S.invites.find((g) => g.id === id);
  if (!group) return;
  const mine = membersOf(group).find((m) => !m.uid && m.invite && S.keys.includes(m.invite));
  joinNow(group, mine?.id || null);
  go(`/g/${id}`);
}

// ─────────────────────────── group shell ───────────────────────────

function viewGroup() {
  const d = derive();
  const g = S.group;
  const others = (S.myGroups || []).filter((r) => r.id !== g.id).slice(0, 6);
  const admin = amAdmin();
  const admins = adminsOf(g);
  const tabLink = (id, label, ic) => `<a class="nav-item ${S.tab === id ? "active" : ""}" href="#${id}" ${S.tab === id ? 'aria-current="page"' : ""}><span class="nav-ic">${icon(ic)}</span><span class="nav-text">${label}</span></a>`;
  // Never show zeros while the expenses are still on their way.
  const body = !S.dataReady ? `<div class="center-state short"><div class="spinner" role="status" aria-label="Loading"></div></div>`
    : S.tab === "balances" ? tabBalances(d) : S.tab === "ids" ? ids.tab() : S.tab === "activity" ? tabActivity() : tabExpenses(d);

  return `
  <header class="topbar">
    <a class="icon-btn back" href="/" data-link aria-label="Back to your groups">${icon("back")}</a>
    <a class="brand" href="/" data-link aria-label="Barabar home">${LOGO}<span class="brand-name">Barabar</span></a>
    <div class="top-group">
      <span class="top-title">${esc(g.name)}</span>
      <span class="top-sub">${plural(d.ms.length, "member")}</span>
    </div>
    <span class="grow"></span>
    ${offlinePill()}
    <button class="icon-btn ${S.syncing ? "spinning" : ""}" data-action="sync" aria-label="Sync now" title="Sync now: get everyone's latest entries">${icon("sync")}</button>
    ${admin ? `<button class="btn tonal invite" data-action="share" aria-label="Invite people">${icon("invite")}<span class="lbl">Invite</span></button>` : ""}
    <button class="icon-btn" data-action="settings" aria-label="${admin ? "Group settings" : "Group and members"}" title="${admin ? "Group settings" : "Group and members"}">${icon(admin ? "settings" : "users")}</button>
    ${accountButton()}
  </header>

  <div class="layout">
    <nav class="sidenav" aria-label="Group sections">
      ${tabLink("expenses", "Expenses", "receipt")}
      ${tabLink("balances", "Balances", "balances")}
      ${tabLink("ids", "IDs", "badge")}
      ${tabLink("activity", "Activity", "clock")}
      <div class="nav-label">Members</div>
      <ul class="nav-members">
        ${d.ms.slice(0, 8).map((m) => `<li>${avatar(m, "sm")}<span>${esc(m.name)}${m.id === S.me ? ' <span class="muted">(you)</span>' : ""}${m.uid && admins.includes(m.uid) ? ' <span class="muted">· admin</span>' : ""}</span></li>`).join("")}
        ${d.ms.length > 8 ? `<li class="muted">and ${d.ms.length - 8} more</li>` : ""}
      </ul>
      <button class="nav-item quiet" data-action="settings"><span class="nav-ic">${icon("users")}</span><span class="nav-text">${admin ? "Manage members" : "Members"}</span></button>
      ${others.length ? `<div class="nav-label">Other groups</div>
        ${others.map((r) => `<a class="nav-item quiet" href="/g/${esc(r.id)}" data-link><span class="nav-ic">${avatar({ id: r.id, name: r.name }, "sm")}</span><span class="nav-text">${esc(r.name)}</span></a>`).join("")}` : ""}
      <a class="nav-item quiet" href="/" data-link><span class="nav-ic">${icon("home")}</span><span class="nav-text">All groups</span></a>
    </nav>
    <main class="main" id="main">${body}</main>
  </div>

  <nav class="tabbar" aria-label="Group sections">
    ${tabLink("expenses", "Expenses", "receipt")}
    ${tabLink("balances", "Balances", "balances")}
    ${tabLink("ids", "IDs", "badge")}
    ${tabLink("activity", "Activity", "clock")}
  </nav>
  ${S.dataReady && S.tab !== "ids" ? `<button class="fab" data-action="add-expense" aria-label="Add expense">${icon("plus")}</button>` : ""}`;
}

// ─────────────────────────── expenses tab ───────────────────────────

function statCards(d) {
  const mine = d.net[S.me] || 0;
  return `<section class="stats" aria-label="Summary">
    <div class="hero ${mine > 0 ? "pos" : mine < 0 ? "neg" : ""}">
      <span class="hero-label">${mine > 0 ? "You are owed" : mine < 0 ? "You owe" : "Your balance"}</span>
      <span class="hero-value">${fm(Math.abs(mine))}</span>
      <span class="hero-note">${mine === 0 ? "You are all settled up" : mine > 0 ? "Others need to pay you back" : "Pay this to be even"}</span>
      ${mine !== 0 ? `<a class="btn hero-btn" href="#balances">${icon("settle")}Settle up</a>` : ""}
    </div>
    <div class="stat">
      <span class="stat-label">Your share</span>
      <span class="stat-value">${fm(d.sum.share[S.me] || 0)}</span>
      <span class="stat-note">Paid ${fm(d.sum.paid[S.me] || 0)}</span>
    </div>
    <div class="stat">
      <span class="stat-label">Total spent</span>
      <span class="stat-value">${fm(d.sum.total)}</span>
      <span class="stat-note">${plural(d.sum.count, "expense")}</span>
    </div>
    <div class="stat">
      <span class="stat-label">Still to settle</span>
      <span class="stat-value">${fm(d.outstanding)}</span>
      <span class="stat-note">${d.plan.length ? plural(d.plan.length, "payment") : "Everyone is even"}</span>
    </div>
  </section>`;
}

function youNote(r) {
  const share = r.owed?.[S.me] || 0;
  if (r.kind === "settlement") {
    if (r.paidBy === S.me) return `<span class="you">you paid</span>`;
    if (share) return `<span class="you">you received</span>`;
    return `<span class="you">not involved</span>`;
  }
  if (r.paidBy === S.me) {
    const lent = r.amount - share;
    return lent > 0 ? `<span class="you pos">you lent ${fm(lent)}</span>` : `<span class="you">no balance</span>`;
  }
  return share ? `<span class="you neg">you borrowed ${fm(share)}</span>` : `<span class="you">not involved</span>`;
}

function recordRow(r) {
  if (r.kind === "settlement") {
    const to = Object.keys(r.owed || {})[0];
    return `<li><button class="row" data-action="edit-record" data-id="${esc(r.id)}">
      <span class="tile settle">${icon("banknote")}</span>
      <span class="row-main"><span class="row-title">${esc(nameOf(r.paidBy))} paid ${esc(nameOf(to))}</span>
        <span class="row-meta">${esc(formatDay(r.date))} · Payment</span></span>
      <span class="row-amt"><span class="amt">${fm(r.amount)}</span>${youNote(r)}</span>
    </button></li>`;
  }
  const n = Object.keys(r.owed || {}).length;
  const cat = categoryId(r.category);
  return `<li><button class="row" data-action="edit-record" data-id="${esc(r.id)}">
    <span class="tile cat-${cat}">${icon(cat)}</span>
    <span class="row-main"><span class="row-title">${esc(r.title)}</span>
      <span class="row-meta">${esc(formatDay(r.date))} · ${esc(nameOf(r.paidBy))} paid · ${plural(n, "person", "people")}</span></span>
    <span class="row-amt"><span class="amt">${fm(r.amount)}</span>${youNote(r)}</span>
  </button></li>`;
}

function recordList() {
  const all = sortedRecords();
  if (!all.length) {
    const alone = members().length < 2;
    return `<div class="empty">
      <div class="state-icon">${icon("receipt")}</div>
      <h2>No expenses yet</h2>
      <p class="muted">${alone && amAdmin() ? "Invite the people you are sharing with, then add the first expense." : "Add the first expense and Barabar will work out who owes whom."}</p>
      <div class="row-actions">
        ${alone && amAdmin() ? `<button class="btn tonal" data-action="share">${icon("invite")}Invite people</button>` : ""}
        <button class="btn filled" data-action="add-expense">${icon("plus")}Add expense</button>
      </div></div>`;
  }
  const q = S.filter.q.trim().toLowerCase();
  const list = all.filter((r) => {
    if (S.filter.cat === "settlement" && r.kind !== "settlement") return false;
    if (S.filter.cat && S.filter.cat !== "settlement" && (r.kind === "settlement" || categoryId(r.category) !== S.filter.cat)) return false;
    if (!q) return true;
    const hay = [r.title, r.notes, nameOf(r.paidBy), ...Object.keys(r.owed || {}).map(nameOf), minorToInput(r.amount), categoryName(r.category)]
      .join(" ").toLowerCase();
    return hay.includes(q);
  });
  if (!list.length) {
    return `<div class="empty small"><h2>Nothing matches</h2><p class="muted">Try a different search or category.</p>
      <button class="btn tonal" data-action="clear-filter">Clear filters</button></div>`;
  }
  const months = new Map();
  for (const r of list) {
    const key = r.date.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(r);
  }
  return [...months.entries()].map(([key, rows]) => {
    const spent = rows.reduce((a, r) => a + (r.kind === "settlement" ? 0 : r.amount), 0);
    return `<section class="month">
      <header class="month-head"><h2>${esc(formatMonth(`${key}-01`))}</h2><span>${fm(spent)} spent</span></header>
      <ul class="rows">${rows.map(recordRow).join("")}</ul>
    </section>`;
  }).join("");
}

function filterChips() {
  const used = new Set(S.records.filter((r) => r.kind !== "settlement").map((r) => categoryId(r.category)));
  const hasPayments = S.records.some((r) => r.kind === "settlement");
  const chip = (id, label, ic) => `<button class="chip ${S.filter.cat === id ? "on" : ""}" data-action="filter-cat" data-cat="${id}" aria-pressed="${S.filter.cat === id}">
    ${S.filter.cat === id ? icon("check") : ic ? icon(ic) : ""}<span>${esc(label)}</span></button>`;
  return `<div class="chips" id="chips" role="group" aria-label="Filter by category">
    ${chip("", "All")}
    ${CATEGORIES.filter((c) => used.has(c.id)).map((c) => chip(c.id, c.name, c.id)).join("")}
    ${hasPayments ? chip("settlement", "Payments", "banknote") : ""}
  </div>`;
}

function tabExpenses(d) {
  const has = S.records.length > 0;
  return `
    <div class="page-head">
      <h1>Expenses</h1>
      <div class="head-actions">
        <button class="btn tonal" data-action="add-payment">${icon("banknote")}Record payment</button>
        <button class="btn filled" data-action="add-expense">${icon("plus")}Add expense</button>
      </div>
    </div>
    ${statCards(d)}
    ${has ? `<div class="toolbar">
      <label class="search">${icon("search")}<input id="q" type="search" placeholder="Search expenses" value="${esc(S.filter.q)}" aria-label="Search expenses" autocomplete="off"></label>
      <button class="icon-btn tonal" data-action="export" aria-label="Download as an Excel file" title="Download as an Excel file">${icon("download")}</button>
    </div>
    ${filterChips()}` : ""}
    <div id="record-list">${recordList()}</div>`;
}

// ─────────────────────────── balances tab ───────────────────────────

function tabBalances(d) {
  const max = Math.max(1, ...Object.values(d.net).map(Math.abs));
  const extraIds = Object.keys(d.net).filter((id) => !d.ids.includes(id) && d.net[id] !== 0);
  const people = [...d.ms, ...extraIds.map(memberOf)];
  const catTotal = Math.max(1, d.sum.total);
  const cats = Object.entries(d.sum.byCategory).sort((a, b) => b[1] - a[1]);

  const plan = d.plan.length
    ? `<ul class="plan">${d.plan.map((p) => `
        <li class="plan-row">
          <span class="plan-who"><span class="stack">${avatar(memberOf(p.from))}${avatar(memberOf(p.to))}</span>
            <span class="plan-text"><b>${esc(nameOf(p.from))}</b> pays <b>${esc(nameOf(p.to))}</b></span></span>
          <span class="amt">${fm(p.amount)}</span>
          <button class="btn tonal sm" data-action="settle" data-from="${esc(p.from)}" data-to="${esc(p.to)}" data-amount="${p.amount}">Record</button>
        </li>`).join("")}</ul>`
    : `<div class="empty small"><div class="state-icon ok">${icon("check")}</div><h2>Everyone is even</h2>
        <p class="muted">${S.records.length ? "There is nothing left to settle." : "Balances will appear here once expenses are added."}</p></div>`;

  return `
    <div class="page-head">
      <h1>Balances</h1>
      <div class="head-actions"><button class="btn filled" data-action="add-payment">${icon("banknote")}Record payment</button></div>
    </div>

    <section class="card">
      <header class="card-head">
        <div><h2>How to settle up</h2>
          <p class="muted">${S.group.simplify === false ? "Each person pays back the people they shared expenses with." : "The fewest payments that make everyone even."}</p></div>
        <label class="switch ${amAdmin() ? "" : "locked"}" title="${amAdmin() ? "When on, debts are re-routed so the group needs fewer payments" : "Only an admin can change this"}">
          <span>Simplify</span>
          <input type="checkbox" data-action="toggle-simplify" ${S.group.simplify === false ? "" : "checked"} ${amAdmin() ? "" : "disabled"}>
          <span class="switch-track" aria-hidden="true"></span>
        </label>
      </header>
      ${plan}
    </section>

    <section class="card">
      <header class="card-head"><div><h2>Where everyone stands</h2><p class="muted">What each person paid, their share of the spending, and the difference after payments.</p></div></header>
      <ul class="standing">${people.map((m) => {
        const v = d.net[m.id] || 0;
        const w = Math.round((Math.abs(v) / max) * 100);
        return `<li>
          ${avatar(m)}
          <span class="standing-main">
            <span class="standing-name">${esc(m.name)}${m.id === S.me ? ' <span class="muted">(you)</span>' : ""}</span>
            <span class="row-meta">Paid ${fm(d.sum.paid[m.id] || 0)} · Share ${fm(d.sum.share[m.id] || 0)}</span>
            <span class="bar" aria-hidden="true"><span class="bar-fill ${v >= 0 ? "pos" : "neg"}" style="width:${w / 2}%"></span></span>
          </span>
          <span class="bal ${v > 0 ? "pos" : v < 0 ? "neg" : ""}"><span class="bal-word">${v > 0 ? "gets back" : v < 0 ? "owes" : "settled"}</span>${v ? `<span class="amt">${fm(Math.abs(v))}</span>` : ""}</span>
        </li>`;
      }).join("")}</ul>
    </section>

    ${cats.length ? `<section class="card">
      <header class="card-head"><div><h2>Spending by category</h2><p class="muted">${fm(d.sum.total)} across ${plural(d.sum.count, "expense")}.</p></div></header>
      <ul class="cats">${cats.map(([id, v]) => `
        <li><span class="tile sm cat-${categoryId(id)}">${icon(categoryId(id))}</span>
          <span class="cat-main"><span class="cat-line"><span class="cat-name">${esc(categoryName(id))}</span><span class="amt">${fm(v)}</span></span>
          <span class="cat-bar"><span style="width:${Math.max(1, Math.round((v / catTotal) * 100))}%"></span></span></span>
          <span class="cat-pct muted">${Math.round((v / catTotal) * 100)}%</span></li>`).join("")}</ul>
    </section>` : ""}`;
}

// ─────────────────────────── activity tab ───────────────────────────

const ACTIVITY = {
  group_created: ["spark", (a) => `created the group <b>${esc(a.title)}</b>`],
  group_renamed: ["pencil", (a) => `renamed the group to <b>${esc(a.title)}</b>`],
  group_currency: ["pencil", () => `changed the currency`],
  group_simplify: ["swap", (a) => `turned simplified debts <b>${esc(a.title)}</b>`],
  group_open: ["link", (a) => `turned the invite link <b>${esc(a.title)}</b>`],
  member_added: ["invite", (a) => `added <b>${esc(a.title)}</b> to the group`],
  member_invited: ["mail", (a) => `invited <b>${esc(a.title)}</b>`],
  admin_added: ["admin", (a) => `made <b>${esc(a.title)}</b> an admin`],
  admin_removed: ["admin", (a) => `removed <b>${esc(a.title)}</b> as admin`],
  member_joined: ["join", () => `joined the group`],
  member_left: ["leave", () => `left the group`],
  member_renamed: ["pencil", (a) => `renamed <b>${esc(a.extra)}</b> to <b>${esc(a.title)}</b>`],
  member_removed: ["leave", (a) => `removed <b>${esc(a.title)}</b> from the group`],
  expense_added: ["receipt", (a) => `added <b>${esc(a.title)}</b>`],
  expense_updated: ["pencil", (a) => `edited <b>${esc(a.title)}</b>`],
  expense_deleted: ["trash", (a) => `deleted <b>${esc(a.title)}</b>`],
  expense_restored: ["receipt", (a) => `restored <b>${esc(a.title)}</b>`],
  payment_added: ["banknote", (a) => `recorded a payment: <b>${esc(a.title)}</b>`],
  payment_updated: ["pencil", (a) => `edited a payment: <b>${esc(a.title)}</b>`],
  payment_deleted: ["trash", (a) => `deleted a payment: <b>${esc(a.title)}</b>`],
  payment_restored: ["banknote", (a) => `restored a payment: <b>${esc(a.title)}</b>`],
};

function tabActivity() {
  const rows = S.activity.map((a) => {
    const [ic, text] = ACTIVITY[a.type] || ["clock", () => "made a change"];
    return `<li class="act">
      <span class="tile sm plain">${icon(ic)}</span>
      <span class="act-main"><span><b>${esc(a.by)}</b> ${text(a)}</span><span class="row-meta">${esc(formatWhen(a.atMs))}</span></span>
      ${Number.isInteger(a.amount) ? `<span class="amt muted">${fm(a.amount)}</span>` : ""}
    </li>`;
  }).join("");
  return `
    <div class="page-head"><h1>Activity</h1></div>
    ${rows ? `<ul class="rows acts">${rows}</ul>` : `<div class="empty small"><h2>No activity yet</h2><p class="muted">Every change to this group is recorded here.</p></div>`}
    ${S.activity.length >= 200 ? `<p class="muted small center">Showing the latest 200 changes.</p>` : ""}`;
}

// ─────────────────────────── expense dialog ───────────────────────────

function openExpenseDialog(existing = null) {
  const ms = members();
  if (!ms.length) return;
  const ids = ms.map((m) => m.id);
  const f = {
    mode: existing?.splitMode || "equal",
    equal: {}, shares: {}, percent: {}, exact: {},
  };
  ms.forEach((m) => { f.equal[m.id] = true; f.shares[m.id] = "1"; f.percent[m.id] = ""; f.exact[m.id] = ""; });
  if (existing) {
    const si = existing.splitInput || {};
    if (f.mode === "equal") ms.forEach((m) => { f.equal[m.id] = !!si[m.id]; });
    if (f.mode === "shares") ms.forEach((m) => { f.shares[m.id] = si[m.id] ? String(si[m.id]) : "0"; });
    if (f.mode === "percent") ms.forEach((m) => { f.percent[m.id] = si[m.id] ? String(si[m.id]) : ""; });
    if (f.mode === "exact") ms.forEach((m) => { f.exact[m.id] = si[m.id] ? minorToInput(si[m.id]) : ""; });
  }
  const paidBy = existing?.paidBy && ids.includes(existing.paidBy) ? existing.paidBy : S.me || ids[0];
  const canEdit = !existing || canChange(existing);

  const d = openDialog({
    title: !existing ? "Add expense" : canEdit ? "Edit expense" : "Expense",
    subtitle: existing ? addedByText(existing, canEdit) : "",
    size: "md",
    body: `<form id="rec-form" novalidate>
      <div class="amount-field">
        <label for="ex-amount" class="sr-only">Amount in rupees</label>
        <span class="amount-cur" aria-hidden="true">${RUPEE}</span>
        <input id="ex-amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${existing ? esc(minorToInput(existing.amount)) : ""}" ${existing ? "" : "autofocus"}>
      </div>
      ${field("What was it for?", { id: "ex-title", name: "title", maxlength: 120, value: existing?.title || "" })}
      <div class="grid-2">
        ${field("Date", { id: "ex-date", name: "date", type: "date", value: existing?.date || todayISO() })}
        ${selectField("Category", { id: "ex-cat", name: "category" }, CATEGORIES.map((c) => `<option value="${c.id}" ${categoryId(existing?.category) === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join(""))}
      </div>
      <p class="fine auto-cat" id="ex-cat-note" hidden></p>
      ${selectField("Paid by", { id: "ex-paid", name: "paidBy" }, ms.map((m) => `<option value="${esc(m.id)}" ${m.id === paidBy ? "selected" : ""}>${esc(m.name)}${m.id === S.me ? " (you)" : ""}</option>`).join(""))}
      <fieldset class="split">
        <legend class="sr-only">Split</legend>
        <button type="button" class="split-summary" id="split-toggle" aria-expanded="false" aria-controls="split-body">
          <span class="tile sm plain">${icon("users")}</span>
          <span class="row-main"><span class="row-title" id="split-sum-title"></span><span class="row-meta" id="split-sum-meta"></span></span>
          <span class="split-change">${canEdit ? "Change" : "Details"}</span>${icon("expand")}
        </button>
        <div id="split-body" hidden>
          <div class="seg" role="group" aria-label="How to split">
            ${[["equal", "Equally"], ["shares", "Shares"], ["percent", "Percent"], ["exact", "Amounts"]]
              .map(([id, label]) => `<button type="button" data-mode="${id}" aria-pressed="${f.mode === id}">${label}</button>`).join("")}
          </div>
          <ul class="split-rows" id="split-rows"></ul>
          <div class="split-foot"><span id="split-status" role="status"></span><button type="button" class="btn text sm" id="split-all" hidden></button></div>
        </div>
      </fieldset>
      <p class="form-error" id="rec-error" role="alert" hidden></p>
    </form>`,
    footer: !canEdit ? `<span class="grow"></span><button type="button" class="btn filled" data-close>Close</button>`
      : `${existing ? `<button type="button" class="btn danger-text" data-delete>${icon("trash")}Delete</button>` : ""}
      <span class="grow"></span>
      <button type="button" class="btn text" data-close>Cancel</button>
      <button type="submit" form="rec-form" class="btn filled">${existing ? "Save" : "Add expense"}</button>`,
  });

  const el = d.el;
  const form = el.querySelector("#rec-form");
  const rowsEl = el.querySelector("#split-rows");
  const statusEl = el.querySelector("#split-status");
  const allBtn = el.querySelector("#split-all");
  const errEl = el.querySelector("#rec-error");
  // The split starts folded away as a one-line summary; most expenses are split equally
  // between everyone, so there is usually nothing to change.
  const toggleEl = el.querySelector("#split-toggle");
  const bodyEl = el.querySelector("#split-body");
  const sumTitle = el.querySelector("#split-sum-title");
  const sumMeta = el.querySelector("#split-sum-meta");
  const setOpen = (open) => { bodyEl.hidden = !open; toggleEl.setAttribute("aria-expanded", String(open)); };
  toggleEl.addEventListener("click", () => setOpen(bodyEl.hidden));
  const amount = () => toMinor(form.elements.amount.value);
  const validAmount = () => { const a = amount(); return Number.isSafeInteger(a) && a > 0 ? a : 0; };

  function splitInput() {
    const out = {};
    for (const id of ids) {
      if (f.mode === "equal") { if (f.equal[id]) out[id] = true; }
      else if (f.mode === "exact") { const v = toMinor(f.exact[id]); if (v > 0) out[id] = v; }
      else { const v = Number(f[f.mode][id]); if (Number.isFinite(v) && v > 0) out[id] = Math.round(v * 100) / 100; }
    }
    return out;
  }

  function renderRows() {
    el.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === f.mode)));
    const unit = { shares: "shares", percent: "%", exact: RUPEE }[f.mode];
    rowsEl.innerHTML = ms.map((m) => {
      const who = `${avatar(m)}<span class="split-name">${esc(m.name)}</span>`;
      if (f.mode === "equal") {
        return `<li><label class="split-row check">${who}<span class="split-val" data-val="${esc(m.id)}"></span>
          <input type="checkbox" data-m="${esc(m.id)}" ${f.equal[m.id] ? "checked" : ""}></label></li>`;
      }
      return `<li class="split-row">${who}<span class="split-val" data-val="${esc(m.id)}"></span>
        <span class="mini ${f.mode === "exact" ? "lead" : ""}"><input data-m="${esc(m.id)}" inputmode="decimal" autocomplete="off"
          aria-label="${esc(m.name)}: ${f.mode === "exact" ? "amount" : unit}" value="${esc(f[f.mode][m.id])}" placeholder="0"><span class="unit">${esc(unit)}</span></span></li>`;
    }).join("");
    refresh();
  }

  function refresh() {
    const a = validAmount();
    const input = splitInput();
    const res = computeOwed({ amount: a, mode: f.mode, input, memberIds: ids });
    const set = (id, text) => { const c = rowsEl.querySelector(`[data-val="${CSS.escape(id)}"]`); if (c) c.textContent = text; };
    let status = "";
    let bad = false;

    if (f.mode === "equal") {
      const n = ids.filter((id) => f.equal[id]).length;
      ids.forEach((id) => set(id, a && res.owed[id] ? fm(res.owed[id]) : ""));
      status = n ? `${plural(n, "person", "people")}${a ? ` · ${fm(Math.floor(a / n))}${a % n ? " or so" : ""} each` : ""}` : "Choose at least one person";
      bad = !n;
      allBtn.hidden = false;
      allBtn.textContent = n === ids.length ? "Clear all" : "Select all";
    } else {
      allBtn.hidden = true;
    }
    if (f.mode === "shares") {
      const total = ids.reduce((s, id) => s + (Number(input[id]) || 0), 0);
      ids.forEach((id) => set(id, a && res.owed[id] ? fm(res.owed[id]) : ""));
      status = total ? `${trimNumber(total)} ${total === 1 ? "share" : "shares"} in total` : "Give at least one person a share";
      bad = !total;
    }
    if (f.mode === "percent") {
      const total = ids.reduce((s, id) => s + (Number(input[id]) || 0), 0);
      const ok = Math.abs(total - 100) <= 0.005;
      ids.forEach((id) => set(id, a && input[id] ? fm(ok ? res.owed[id] || 0 : Math.round((a * input[id]) / 100)) : ""));
      status = ok ? "Adds up to 100%" : `${trimNumber(total)}% of 100% · ${trimNumber(Math.abs(100 - total))}% ${total < 100 ? "left" : "over"}`;
      bad = !ok;
    }
    if (f.mode === "exact") {
      const total = ids.reduce((s, id) => s + (Number(input[id]) || 0), 0);
      ids.forEach((id) => set(id, ""));
      if (!a) status = "Enter the total amount first";
      else if (total === a) status = `Adds up to ${fm(a)}`;
      else status = `${fm(total)} of ${fm(a)} · ${fm(Math.abs(a - total))} ${total < a ? "left" : "over"}`;
      bad = !a || total !== a;
    }
    statusEl.textContent = status;
    statusEl.classList.toggle("bad", bad);
    // The same information, in the folded summary.
    const everyone = f.mode === "equal" && ids.every((id) => f.equal[id]);
    sumTitle.textContent = { equal: everyone ? "Split equally between everyone" : "Split equally", shares: "Split by shares", percent: "Split by percentage", exact: "Split by exact amounts" }[f.mode];
    sumMeta.textContent = f.mode === "equal" && !everyone && !bad ? `${ids.filter((id) => f.equal[id]).length} of ${ids.length} people${a ? status.slice(status.indexOf(" ·")) : ""}` : status;
    sumMeta.classList.toggle("bad", bad);
    return res;
  }

  function prefill(mode) {
    const empty = ids.every((id) => !String(f[mode][id]).trim());
    if (!empty) return;
    if (mode === "percent") allocate(10000, ids.map(() => 1)).forEach((v, i) => { f.percent[ids[i]] = trimNumber(v / 100); });
    if (mode === "exact" && validAmount()) allocate(validAmount(), ids.map(() => 1)).forEach((v, i) => { f.exact[ids[i]] = minorToInput(v); });
  }

  el.querySelector(".seg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (!b || b.dataset.mode === f.mode) return;
    f.mode = b.dataset.mode;
    prefill(f.mode);
    renderRows();
  });
  rowsEl.addEventListener("input", (e) => {
    const id = e.target.dataset.m;
    if (!id) return;
    if (f.mode === "equal") f.equal[id] = e.target.checked;
    else f[f.mode][id] = e.target.value;
    refresh();
  });
  allBtn.addEventListener("click", () => {
    const all = ids.every((id) => f.equal[id]);
    ids.forEach((id) => { f.equal[id] = !all; });
    renderRows();
  });
  form.elements.amount.addEventListener("input", () => { errEl.hidden = true; refresh(); });

  // Pick the category from the description as it is typed, until the person chooses one themselves.
  const catEl = form.elements.category;
  const catNote = el.querySelector("#ex-cat-note");
  let catChosen = !!existing && categoryId(existing.category) !== "general";
  form.elements.title.addEventListener("input", () => {
    if (catChosen) return;
    const guess = guessCategory(form.elements.title.value);
    catEl.value = guess || "general";
    catNote.hidden = !guess;
    if (guess) catNote.textContent = `Category set to ${categoryName(guess)} from the description. Change it if that is wrong.`;
  });
  form.elements.title.addEventListener("change", () => form.elements.title.dispatchEvent(new Event("input")));
  catEl.addEventListener("change", () => { catChosen = true; catNote.hidden = true; });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const fail = (msg, focusEl) => { errEl.textContent = msg; errEl.hidden = false; focusEl?.focus(); };
    const a = amount();
    const title = form.elements.title.value.trim();
    if (!Number.isSafeInteger(a) || a <= 0) return fail("Enter an amount greater than zero.", form.elements.amount);
    if (!title) return fail("Say what the expense was for.", form.elements.title);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.elements.date.value)) return fail("Choose a date.", form.elements.date);
    const input = splitInput();
    const res = computeOwed({ amount: a, mode: f.mode, input, memberIds: ids });
    if (res.error) { setOpen(true); return fail(res.error, rowsEl.querySelector("input")); }

    const record = {
      ...(existing ? keepFrom(existing) : {}),
      kind: "expense", title, amount: a, date: form.elements.date.value, category: form.elements.category.value,
      paidBy: form.elements.paidBy.value, splitMode: f.mode, splitInput: input, owed: res.owed, notes: existing?.notes || "",
    };
    saveRecord(gid(), record, { by: actor(), activityType: existing ? "expense_updated" : "expense_added" }).done.catch(saveFailed);
    d.close();
    toast(existing ? "Expense updated." : "Expense added.");
  });

  el.querySelector("[data-delete]")?.addEventListener("click", () => removeRecord(existing, d));
  renderRows();
  // Someone else's entry: show it, but nothing in it can be changed.
  if (!canEdit) {
    form.querySelectorAll("input, select, textarea, button:not(#split-toggle)").forEach((x) => { x.disabled = true; });
    allBtn.remove();
  }
}

// ─────────────────────────── payment dialog ───────────────────────────

function openPaymentDialog({ existing = null, from = null, to = null, amount = null } = {}) {
  const ms = members();
  if (ms.length < 2) {
    toast("Add at least two people before recording a payment.");
    return;
  }
  const ids = ms.map((m) => m.id);
  if (existing) {
    from = existing.paidBy;
    to = Object.keys(existing.owed || {})[0];
    amount = existing.amount;
  }
  if (!ids.includes(from)) from = S.me && ids.includes(S.me) ? S.me : ids[0];
  if (!ids.includes(to) || to === from) to = ids.find((id) => id !== from);
  const options = (sel) => ms.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? "selected" : ""}>${esc(m.name)}${m.id === S.me ? " (you)" : ""}</option>`).join("");

  const canEdit = !existing || canChange(existing);
  const d = openDialog({
    title: !existing ? "Record a payment" : canEdit ? "Edit payment" : "Payment",
    subtitle: existing ? addedByText(existing, canEdit) : "For when one person pays another back, by cash, UPI or bank transfer.",
    size: "sm",
    body: `<form id="pay-form" novalidate>
      <div class="amount-field">
        <label for="pay-amount" class="sr-only">Amount in rupees</label>
        <span class="amount-cur" aria-hidden="true">${RUPEE}</span>
        <input id="pay-amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${amount ? esc(minorToInput(amount)) : ""}" ${amount ? "" : "autofocus"}>
      </div>
      ${selectField("Who paid", { id: "pay-from", name: "from" }, options(from))}
      ${selectField("Who received", { id: "pay-to", name: "to" }, options(to))}
      ${field("Date", { id: "pay-date", name: "date", type: "date", value: existing?.date || todayISO() })}
      <p class="form-error" id="pay-error" role="alert" hidden></p>
    </form>`,
    footer: !canEdit ? `<span class="grow"></span><button type="button" class="btn filled" data-close>Close</button>`
      : `${existing ? `<button type="button" class="btn danger-text" data-delete>${icon("trash")}Delete</button>` : ""}
      <span class="grow"></span>
      <button type="button" class="btn text" data-close>Cancel</button>
      <button type="submit" form="pay-form" class="btn filled">${existing ? "Save" : "Record payment"}</button>`,
  });

  const form = d.el.querySelector("#pay-form");
  if (!canEdit) form.querySelectorAll("input, select").forEach((x) => { x.disabled = true; });
  const errEl = d.el.querySelector("#pay-error");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fail = (msg, el) => { errEl.textContent = msg; errEl.hidden = false; el?.focus(); };
    if (!canEdit) return;
    const a = toMinor(form.elements.amount.value);
    if (form.elements.from.value === form.elements.to.value) return fail("Choose two different people.", form.elements.to);
    if (!Number.isSafeInteger(a) || a <= 0) return fail("Enter an amount greater than zero.", form.elements.amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.elements.date.value)) return fail("Choose a date.", form.elements.date);
    const record = {
      ...(existing ? keepFrom(existing) : {}),
      kind: "settlement", title: "Payment", amount: a, date: form.elements.date.value, category: "settlement",
      paidBy: form.elements.from.value, splitMode: "exact", splitInput: { [form.elements.to.value]: a }, owed: { [form.elements.to.value]: a }, notes: "",
    };
    saveRecord(gid(), record, {
      by: actor(), activityType: existing ? "payment_updated" : "payment_added",
      activityTitle: `${nameOf(record.paidBy)} paid ${nameOf(form.elements.to.value)}`,
    }).done.catch(saveFailed);
    d.close();
    toast(existing ? "Payment updated." : "Payment recorded.");
  });
  d.el.querySelector("[data-delete]")?.addEventListener("click", () => removeRecord(existing, d));
}

async function removeRecord(record, dialog) {
  const isPay = record.kind === "settlement";
  const label = isPay ? `${nameOf(record.paidBy)} paid ${nameOf(Object.keys(record.owed || {})[0])}` : record.title;
  const ok = await confirmDialog({
    title: isPay ? "Delete this payment?" : "Delete this expense?",
    message: `"${label}" for ${fm(record.amount)} will be removed and everyone's balance will change.`,
    confirmLabel: "Delete", danger: true,
  });
  if (!ok) return;
  const group = gid();
  deleteRecord(group, record, { by: actor(), activityType: isPay ? "payment_deleted" : "expense_deleted", activityTitle: label }).catch(saveFailed);
  dialog.close();
  toast(isPay ? "Payment deleted." : "Expense deleted.", {
    action: {
      label: "Undo",
      run: () => {
        const { id, kind, title, amount, date, category, paidBy, splitMode, splitInput, owed, notes, createdAt } = record;
        saveRecord(group, { id, kind, title, amount, date, category, paidBy, splitMode, splitInput, owed, notes: notes || "", createdAt, ...(record.createdBy ? { createdBy: record.createdBy } : {}) },
          { by: actor(), activityType: isPay ? "payment_restored" : "expense_restored", activityTitle: label }).done.catch(saveFailed);
      },
    },
  });
}

// ─────────────────────────── settings dialog ───────────────────────────

const nextOrder = () => Math.max(-1, ...members().map((m) => m.order)) + 1;
function memberNameProblem(name, exceptId = null) {
  if (!name) return "Enter a name.";
  if (members().some((m) => m.id !== exceptId && m.name.toLowerCase() === name.toLowerCase())) return `There is already someone called "${name}" in this group.`;
  if (!exceptId && members().length >= MAX_MEMBERS) return `A group can have up to ${MAX_MEMBERS} people.`;
  return null;
}

function openSettingsDialog() {
  const admin = amAdmin();
  const d = openDialog({
    title: admin ? "Group settings" : "Group",
    size: "md",
    body: `
      ${admin
        ? `<section class="set-section">${field("Group name", { id: "set-name", maxlength: 80, value: S.group.name })}</section>`
        : `<div class="notice">${icon("lock")}<span>Only an admin can rename the group, add or remove people, or change the invite link. You can add expenses and payments, and change the ones you added.</span></div>`}
      <section class="set-section">
        <h3 class="section-label">Members</h3>
        <ul class="member-list" id="set-members"></ul>
        ${admin ? `<div id="set-add">
          ${field("Add someone: search by name or email", { id: "set-find", type: "text", inputmode: "email", autocapitalize: "none", autocomplete: "off", spellcheck: "false", maxlength: 120 })}
          <ul class="people" id="set-found"></ul>
        </div>
        <p class="fine">Start typing a name or email to see people who already use Barabar. For someone new, type their full email address and add them; they can sign in with it later.</p>
        <p class="fine">${icon("admin")} makes a member an admin. Admins can change anyone's entries, manage people and delete the group.</p>` : ""}
        <p class="form-error" id="set-error" role="alert" hidden></p>
      </section>
      ${admin ? `<section class="set-section">
        <h3 class="section-label">Invite link</h3>
        <label class="switch wide">
          <span class="switch-text"><b>Let new people join with the link</b><span class="muted small">Turn this off once everyone has joined.</span></span>
          <input type="checkbox" id="set-open" ${S.group.open === false ? "" : "checked"}>
          <span class="switch-track" aria-hidden="true"></span>
        </label>
        <div class="link-box"><span class="link-text" id="set-link">${esc(groupUrl())}</span>
          <button class="btn tonal sm" type="button" data-copy>${icon("copy")}Copy</button></div>
        <p class="fine">Anyone who opens this link has to sign in before they can join, and the group sees who joined.</p>
      </section>` : ""}
      <section class="set-section">
        <h3 class="section-label">Data</h3>
        <div class="row-actions start">
          <button class="btn outlined" type="button" data-export>${icon("download")}Export to Excel</button>
          <button class="btn danger-text" type="button" data-leave hidden>${icon("leave")}Leave group</button>
          ${admin ? `<button class="btn danger-text" type="button" data-delete-group>${icon("deleteForever")}Delete group</button>` : ""}
        </div>
      </section>`,
    footer: `<span class="grow"></span><button type="button" class="btn filled" data-close>Done</button>`,
    onClose: () => { S.listeners.delete(refresh); clearTimeout(findTimer); },
  });
  const el = d.el;
  const listEl = el.querySelector("#set-members");
  // The person being searched for in the "add someone" box (admins only).
  let typed = null;
  let findSeq = 0;
  let findTimer = null;
  let drawFound = () => {};
  const errEl = el.querySelector("#set-error");
  const showErr = (msg) => { errEl.textContent = msg || ""; errEl.hidden = !msg; };

  function refresh() {
    // Close if the group went away, or if this person was just made (or unmade) an admin:
    // the dialog they are looking at no longer matches what they are allowed to do.
    if (!S.group || S.status !== "ready" || amAdmin() !== admin) return d.close();
    const ms = members();
    const admins = adminsOf(S.group);
    el.querySelector("[data-leave]").hidden = (S.group.uids || []).length < 2;
    if (admin) el.querySelector("#set-open").checked = S.group.open !== false;
    drawFound();
    // Do not redraw the list while someone is typing a name in it.
    if (listEl.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    listEl.innerHTML = ms.map((m) => {
      const me = m.id === S.me;
      const isAd = !!m.uid && admins.includes(m.uid);
      const label = me ? (isAd ? "You · Admin" : "You") : isAd ? "Admin" : m.uid ? "Member" : m.invite ? "Invited" : "Not joined";
      const tone = isAd ? "" : m.uid ? "ok" : m.invite ? "warn" : "dim";
      if (!admin) {
        return `<li>${avatar(m)}<span class="member-name">${esc(m.name)}</span><span class="pill ${tone}">${label}</span></li>`;
      }
      const used = isInvolved(m.id);
      const onlyAdmin = isAd && admins.length === 1;
      const noRemove = me || (used && !m.uid) || (!used && ms.length === 1);
      const whyRemove = me ? "Use Leave group to remove yourself"
        : used && !m.uid ? "Has expenses or payments, so the name has to stay"
        : used ? "Remove their access (their name and entries stay)"
        : "Remove from group";
      const whyAdmin = onlyAdmin ? "The group needs at least one admin" : isAd ? "Admin. Tap to make an ordinary member" : "Make admin";
      return `<li>${avatar(m)}
        <input class="inp" type="text" maxlength="40" value="${esc(m.name)}" data-rename="${esc(m.id)}" aria-label="Name of ${esc(m.name)}">
        <span class="pill ${tone}">${label}</span>
        ${m.uid ? `<button type="button" class="icon-btn ${isAd ? "on" : ""}" data-admin="${esc(m.id)}" aria-pressed="${isAd}" ${onlyAdmin ? "disabled" : ""} title="${whyAdmin}" aria-label="${whyAdmin}: ${esc(m.name)}">${icon("admin")}</button>` : `<span class="icon-gap" aria-hidden="true"></span>`}
        <button type="button" class="icon-btn" data-remove="${esc(m.id)}" ${noRemove ? "disabled" : ""} title="${whyRemove}" aria-label="Remove ${esc(m.name)}">${icon("trash")}</button></li>`;
    }).join("");
  }
  refresh();
  S.listeners.add(refresh);

  el.querySelector("[data-export]").addEventListener("click", exportExcel);
  el.querySelector("[data-leave]").addEventListener("click", async () => {
    const admins = adminsOf(S.group);
    if (admins.length === 1 && admins[0] === S.user.uid) {
      return toast("You are the only admin. Make someone else an admin first, or delete the group.", { tone: "error", ms: 6000 });
    }
    if (!(await confirmDialog({
      title: "Leave this group?",
      message: `You will no longer be able to open "${S.group.name}". Your name and your expenses stay in the group so the balances remain correct.`,
      confirmLabel: "Leave group", danger: true,
    }))) return;
    const id = gid();
    const me = memberOf(S.me);
    const by = actor();
    const uidNow = S.user.uid;
    d.close();
    // Take their ID back from the group first, while they can still reach it.
    await ids.leaving(id);
    go("/");
    leaveGroup(id, { id: me.id, uid: uidNow, name: me.name }, by, admin ? admins.filter((u) => u !== uidNow) : null).catch(saveFailed);
    toast("You left the group.");
  });
  if (!admin) return;

  listEl.addEventListener("change", (e) => {
    const id = e.target.dataset.rename;
    if (!id) return;
    const old = nameOf(id);
    const name = e.target.value.trim();
    if (name === old) return;
    const problem = memberNameProblem(name, id);
    if (problem) { showErr(problem); e.target.value = old; return; }
    showErr("");
    renameMember(gid(), id, name, old, actor()).catch(saveFailed);
  });
  listEl.addEventListener("click", async (e) => {
    const ad = e.target.closest("[data-admin]");
    if (ad && !ad.disabled) {
      const m = memberOf(ad.dataset.admin);
      const admins = adminsOf(S.group);
      const isAd = admins.includes(m.uid);
      const self = m.uid === S.user.uid;
      if (isAd && !(await confirmDialog({
        title: self ? "Stop being an admin?" : `Remove ${m.name} as admin?`,
        message: self ? "You will only be able to add entries and change your own. Another admin would have to make you an admin again."
          : `${m.name} will only be able to add entries and change their own.`,
        confirmLabel: self ? "Stop being admin" : "Remove as admin",
      }))) return;
      const next = isAd ? admins.filter((u) => u !== m.uid) : [...admins, m.uid];
      if (!next.length) return;
      setAdmins(gid(), next, { by: actor(), type: isAd ? "admin_removed" : "admin_added", name: m.name }).catch(saveFailed);
      toast(isAd ? `${self ? "You are" : `${m.name} is`} no longer an admin.` : `${m.name} is now an admin.`);
      return;
    }
    const rm = e.target.closest("[data-remove]");
    if (!rm || rm.disabled) return;
    const m = memberOf(rm.dataset.remove);
    const used = isInvolved(m.id);
    if (!(await confirmDialog({
      title: `Remove ${m.name}?`,
      message: used ? `${m.name} will no longer be able to open this group. Their name and their expenses stay, so the balances remain correct.`
        : m.uid ? `${m.name} has no expenses or payments. They will be removed and will no longer be able to open this group.`
        : `${m.name} has no expenses or payments and will be removed from the group.`,
      confirmLabel: "Remove", danger: true,
    }))) return;
    const admins = adminsOf(S.group).filter((u) => u !== m.uid);
    // Their shared ID goes with them (one uploaded for a name with no account is kept under the name's id).
    if (m.uid) ids.removed(gid(), m.uid);
    ids.removed(gid(), m.id);
    if (used) revokeAccess(gid(), m, admins, actor()).catch(saveFailed);
    else removeMember(gid(), m, actor(), admins).catch(saveFailed);
  });
  // ── add someone: the same search by name or email as in the New group dialog ──
  const findEl = el.querySelector("#set-find");
  const foundEl = el.querySelector("#set-found");
  const full = () => members().length >= MAX_MEMBERS;
  const placeholderFor = (key) => (key ? members().find((m) => !m.uid && m.invite === key) : null);

  drawFound = () => {
    // Leave the name box alone while it is being typed in.
    if (foundEl.contains(document.activeElement) && document.activeElement.matches("[data-name]")) return;
    const t = typed;
    if (!t) { foundEl.innerHTML = ""; return; }
    const line = (who, name, status, action = "") => `<li class="person">${who ? avatar(who) : ""}
      <span class="who">${name ? `<span class="who-name">${esc(name)}</span>` : ""}${status}</span>${action ? `<span class="who-actions">${action}</span>` : ""}</li>`;
    const inGroup = new Set(S.group.uids || []);
    if (t.status === "searching") {
      foundEl.innerHTML = line(null, "", `<span class="who-status">Searching…</span>`);
    } else if (t.status === "suggest") {
      const fresh = t.list.filter((u) => !inGroup.has(u.uid));
      const rows = fresh.map((u) => line({ id: u.uid, name: u.name, photo: u.photo }, u.name,
        `<span class="who-status ok">${icon("verified")}On Barabar</span>`,
        `<button type="button" class="btn filled sm" data-sug="${esc(u.uid)}">${icon("plus")}Add</button>`));
      if (!rows.length) {
        rows.push(line(null, "", `<span class="who-status">${t.list.length ? "Everyone matching that is already in this group." : `No one on Barabar matches "${esc(t.q)}" yet. To add someone new, type their full email address.`}</span>`));
      }
      // Someone with no email (a child, a grandparent) can still be in the split, by name only.
      if (!t.q.includes("@")) {
        rows.push(line(null, "", `<span class="who-status">No email for them? They can be in the split, but cannot sign in.</span>`,
          `<button type="button" class="btn text sm" data-byname>Add "${esc(t.q.slice(0, 40))}" by name only</button>`));
      }
      foundEl.innerHTML = rows.join("");
    } else if (t.status === "checking") {
      foundEl.innerHTML = line({ id: t.value, name: t.value }, t.value, `<span class="who-status">Checking…</span>`);
    } else if (t.person && inGroup.has(t.person.uid)) {
      foundEl.innerHTML = line({ id: t.person.uid, name: t.person.name, photo: t.person.photo }, t.person.name,
        `<span class="who-id">${esc(t.value)} · </span><span class="who-status ok">${icon("done")}Already in this group</span>`);
    } else if (t.person) {
      foundEl.innerHTML = line({ id: t.person.uid, name: t.person.name, photo: t.person.photo }, t.person.name,
        `<span class="who-id">${esc(t.value)} · </span><span class="who-status ok">${icon("verified")}On Barabar</span>`,
        `<button type="button" class="btn filled sm" data-pick>${icon("plus")}Add</button>`);
    } else if (placeholderFor(t.key)) {
      const ph = placeholderFor(t.key);
      foundEl.innerHTML = line(ph, ph.name,
        `<span class="who-id">${esc(t.value)} · </span><span class="who-status wait">${icon("schedule")}Already added. They have not signed in yet.</span>`);
    } else {
      foundEl.innerHTML = line({ id: t.value, name: t.name || t.value }, t.value,
        `<span class="who-status">${t.status === "offline" ? "Could not check right now. You can still add them." : "Not on Barabar yet. You can still add them."}</span>`,
        `<input class="inp" type="text" maxlength="40" data-name value="${esc(t.name || "")}" placeholder="Their name" aria-label="Name for ${esc(t.value)}">
         <button type="button" class="btn filled sm" data-pick>${icon("plus")}Add</button>`);
    }
  };

  function clearFind() {
    typed = null;
    findSeq += 1;
    clearTimeout(findTimer);
    findEl.value = "";
    foundEl.innerHTML = "";
    showErr("");
    findEl.focus();
  }

  findEl.addEventListener("input", () => {
    clearTimeout(findTimer);
    showErr("");
    const mine = ++findSeq;
    const parsed = parseContact(findEl.value);
    if (!parsed || parsed.kind !== "email") {
      // Not a full address yet: suggest people who already use Barabar.
      const q = findEl.value.trim();
      if (q.length < 3) { typed = null; return drawFound(); }
      if (!typed || typed.q !== q) { typed = { status: "searching", q, list: [] }; drawFound(); }
      findTimer = setTimeout(async () => {
        let list = [];
        try { list = await searchPeople(q); } catch (e) { console.error(e); }
        if (mine !== findSeq) return;
        typed = { status: "suggest", q, list };
        drawFound();
      }, 220);
      return;
    }
    if (typed && typed.value === parsed.value) return;
    const t = { value: parsed.value, key: "", person: null, name: guessName(parsed.value), status: "checking" };
    typed = t;
    drawFound();
    // Wait for a short pause in typing, then look the address up.
    findTimer = setTimeout(async () => {
      try {
        t.key = await idKey("email", t.value);
        t.person = await lookupPerson(t.key);
        t.status = "";
      } catch (e) {
        console.error(e);
        if (!t.key) t.key = await idKey("email", t.value).catch(() => "");
        t.status = "offline";
      }
      if (mine === findSeq) drawFound();
    }, 250);
  });

  function addFound(person, key = "") {
    // If this address was added before they signed up, they take over that name in the group.
    const ph = placeholderFor(key);
    if (!ph && full()) return showErr(`A group can have up to ${MAX_MEMBERS} people.`);
    const order = ph ? ph.order ?? 0 : nextOrder();
    addExistingUser(gid(), { person, memberId: ph?.id || null, order, key: ph ? key : "", by: actor() }).catch(saveFailed);
    toast(`${person.name} was added to the group.`);
    clearFind();
  }

  function pickTyped() {
    const t = typed;
    if (!t || !t.value || !t.key || t.status === "checking") return;
    if (t.person) {
      if ((S.group.uids || []).includes(t.person.uid)) return;
      return addFound(t.person, t.key);
    }
    if (placeholderFor(t.key)) return;
    const nameEl = foundEl.querySelector("[data-name]");
    const name = (nameEl?.value || "").trim();
    const problem = memberNameProblem(name);
    if (problem) { showErr(problem === "Enter a name." ? "Enter their name, so the group knows who it is." : problem); nameEl?.focus(); return; }
    invitePerson(gid(), { name, key: t.key, order: nextOrder(), by: actor() }).done.catch(saveFailed);
    // They are in the group now. The email only tells them, and is sent from the admin's own mail app.
    const text = `${actor()} added you to "${S.group.name}" on Barabar, where we split expenses. Sign in with this email address to see the group: ${groupUrl()}`;
    const email = t.value;
    clearFind();
    findEl.blur();
    openExternal(`mailto:${email}?subject=${encodeURIComponent(`You've been added to "${S.group.name}" on Barabar`)}&body=${encodeURIComponent(text)}`);
    toast(`${name} was added. Your email app has the invitation for ${email} ready to send.`, { ms: 8000 });
  }

  el.querySelector("#set-add").addEventListener("click", (e) => {
    if (e.target.closest("[data-pick]")) return pickTyped();
    const sug = e.target.closest("[data-sug]");
    if (sug && typed?.status === "suggest") {
      const u = typed.list.find((x) => x.uid === sug.dataset.sug);
      if (u) addFound(u);
      return;
    }
    if (e.target.closest("[data-byname]") && typed?.status === "suggest") {
      const name = typed.q.slice(0, 40).trim();
      const problem = memberNameProblem(name);
      if (problem) return showErr(problem);
      addMember(gid(), name, nextOrder(), actor()).done.catch(saveFailed);
      toast(`${name} was added by name only.`);
      clearFind();
    }
  });
  // Enter in the search or name box adds the person shown.
  el.querySelector("#set-add").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.matches("input")) return;
    e.preventDefault();
    pickTyped();
  });
  el.querySelector("#set-name").addEventListener("change", (e) => {
    const name = e.target.value.trim();
    if (!name) { e.target.value = S.group.name; return; }
    if (name !== S.group.name) updateGroup(gid(), { name }, { by: actor(), type: "group_renamed", title: name }).catch(saveFailed);
  });
  el.querySelector("#set-open").addEventListener("change", (e) => {
    updateGroup(gid(), { open: e.target.checked }, { by: actor(), type: "group_open", title: e.target.checked ? "on" : "off" }).catch(saveFailed);
    toast(e.target.checked ? "New people can join with the link." : "The link no longer lets new people join.");
  });
  el.querySelector("[data-copy]").addEventListener("click", async () => {
    toast((await copyText(groupUrl())) ? "Link copied." : "Could not copy. Select the link and copy it manually.");
  });
  el.querySelector("[data-delete-group]").addEventListener("click", async () => {
    const n = S.records.length;
    const name = S.group.name;
    if (!(await confirmDialog({
      title: `Delete "${name}"?`,
      message: `This deletes the group for everyone, with ${n === 0 ? "its history" : `${plural(n, "expense or payment", "expenses and payments")} and its history`}. It cannot be undone.`,
      confirmLabel: "Delete group", danger: true,
    }))) return;
    if (!S.online) return toast("Connect to the internet to delete a group.", { tone: "error" });
    const id = gid();
    d.close();
    go("/");
    const done = toast(`Deleting ${name}…`, { ms: 30000 });
    deleteGroup(id)
      .then(() => { done(); toast(`${name} was deleted.`); })
      .catch((err) => { console.error(err); done(); toast("Could not delete the group. Check your connection and try again.", { tone: "error" }); });
  });
}

// ─────────────────────────── account dialog ───────────────────────────

function openAccountDialog() {
  const u = S.user;
  const d = openDialog({
    title: "Your account",
    size: "sm",
    body: `<div class="account">
        ${avatar({ id: u.uid, name: u.name, photo: u.photo }, "xl")}
        <div class="account-name">${esc(u.name)}</div>
        <div class="muted">${esc(u.email || u.phone)}</div>
      </div>
      <div class="acct-id" id="acct-id">${ids.accountHtml()}</div>
      <p class="fine center">${u.email ? "Your name and photo come from your Google account." : "You signed in with your mobile number."} Friends who already know your ${u.email ? "email address" : "number"} can find you here to add you to a group.</p>`,
    footer: `<span class="grow"></span><button type="button" class="btn text" data-close>Close</button>
      <button type="button" class="btn tonal" data-signout>${icon("logout")}Sign out</button>`,
  });
  d.el.querySelector("[data-signout]").addEventListener("click", async () => {
    d.close();
    try { await signOutUser(); } catch (e) { console.error(e); }
    history.replaceState(null, "", "/");
    onRoute();
  });
}

// ─────────────────────────── actions ───────────────────────────

// ─────────────────────────── inviting people ───────────────────────────

const inviteText = () => `${actor()} invited you to "${S.group.name}" on Barabar, where we split expenses. Join here: ${groupUrl()}`;
const canPickContacts = () => "contacts" in navigator && "ContactsManager" in window;

/** Hand a message to the person's own SMS, email or WhatsApp app, or open a web page. */
function openExternal(url) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener";
  a.className = "sr-only";
  // Appended to the open dialog when there is one: anything outside a modal dialog is inert.
  (document.querySelector("dialog[open]") || document.body).append(a);
  a.click();
  a.remove();
}
const smsUrl = (to, text) => `sms:${to}?&body=${encodeURIComponent(text)}`;
const mailUrl = (to, text) => `mailto:${to}?subject=${encodeURIComponent(`Join "${S.group.name}" on Barabar`)}&body=${encodeURIComponent(text)}`;
const whatsappUrl = (to, text) => `https://wa.me/${to.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;

function guessName(email) {
  const words = email.split("@")[0].replace(/[0-9]+/g, " ").split(/[._+\-\s]+/).filter(Boolean);
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ").slice(0, 40);
}

function openInviteDialog() {
  if (!S.group) return;
  if (!amAdmin()) return toast("Only an admin can invite people to this group.");
  const url = groupUrl();
  // People being looked at in this dialog: one for the box being typed in, plus any contacts picked.
  let typed = null;
  let picked = [];
  let suggested = []; // people on Barabar matching a few typed letters
  let sugQuery = "";
  let seq = 0;
  let timer = null;

  const d = openDialog({
    title: "Invite people",
    subtitle: `to ${S.group.name}`,
    size: "md",
    body: `
      <section class="set-section">
        <h3 class="section-label">Find someone</h3>
        ${field(PHONE_LOGIN ? "Search by name, email or mobile number" : "Search by name or email", { id: "inv-id", name: "who", type: "text", inputmode: "email", autocapitalize: "none", autocomplete: "off", spellcheck: "false", maxlength: 120 })}
        <p class="fine hint" id="inv-hint" hidden></p>
        <ul class="people" id="inv-typed"></ul>
        ${canPickContacts() ? `<button type="button" class="btn tonal block" data-contacts>${icon("contacts")}Choose from your contacts</button>` : ""}
        <ul class="people" id="inv-picked"></ul>
        <p class="fine">Start typing a name or email to see people who already use Barabar. For someone new, type their full ${PHONE_LOGIN ? "email address or number" : "email address"}.</p>
      </section>
      <section class="set-section">
        <h3 class="section-label">Or share the group link</h3>
        <div class="link-box"><span class="link-text">${esc(url)}</span>
          <button class="btn tonal sm" type="button" data-copy>${icon("copy")}Copy</button></div>
        <div class="share-row">
          ${navigator.share ? `<button type="button" class="btn outlined sm" data-share="native">${icon("share")}Share</button>` : ""}
          <button type="button" class="btn outlined sm" data-share="whatsapp">${icon("chat")}WhatsApp</button>
          <button type="button" class="btn outlined sm" data-share="sms">${icon("sms")}SMS</button>
          <button type="button" class="btn outlined sm" data-share="email">${icon("mail")}Email</button>
        </div>
        <p class="fine" id="inv-link-note"></p>
      </section>`,
    footer: `<span class="grow"></span><button type="button" class="btn filled" data-close>Done</button>`,
    onClose: () => { S.listeners.delete(sync); clearTimeout(timer); },
  });
  const el = d.el;
  const input = el.querySelector("#inv-id");
  const typedEl = el.querySelector("#inv-typed");
  const pickedEl = el.querySelector("#inv-picked");
  const all = () => (typed ? [typed, ...picked] : picked);

  // Where this person stands in the group right now.
  function settle(p) {
    if (p.status === "checking") return;
    const ms = members();
    const placeholder = ms.find((m) => !m.uid && m.invite && m.invite === p.key);
    if (p.person && (S.group.uids || []).includes(p.person.uid)) p.status = "member";
    else if (p.person) p.status = "found";
    else if (placeholder) { p.status = "invited"; p.name = placeholder.name; }
    else p.status = "new";
    p.placeholder = placeholder?.id || null;
  }

  function card(p, i) {
    const who = p.person ? { id: p.person.uid, name: p.person.name, photo: p.person.photo } : { id: p.key || p.value, name: p.name || p.value };
    const send = p.kind === "email"
      ? `<button type="button" class="btn tonal sm" data-send="email" data-i="${i}">${icon("mail")}Send email</button>`
      : `<button type="button" class="btn tonal sm" data-send="sms" data-i="${i}">${icon("sms")}SMS</button>
         <button type="button" class="btn tonal sm" data-send="whatsapp" data-i="${i}">${icon("chat")}WhatsApp</button>`;
    let status;
    let actions = "";
    if (p.status === "checking") status = `<span class="who-status">Checking…</span>`;
    else if (p.status === "member") status = `<span class="who-status ok">${icon("done")}Already in this group</span>`;
    else if (p.status === "found") {
      status = `<span class="who-status ok">${icon("verified")}On Barabar</span>`;
      actions = `<button type="button" class="btn filled sm" data-add data-i="${i}">${icon("plus")}Add to group</button>`;
    } else if (p.status === "invited") {
      status = `<span class="who-status wait">${icon("schedule")}Invited, not joined yet</span>`;
      actions = send;
    } else {
      status = `<span class="who-status">Not on Barabar yet</span>`;
      actions = `<input class="inp" type="text" maxlength="40" data-name data-i="${i}" value="${esc(p.name || "")}" placeholder="Their name" aria-label="Name for ${esc(p.value)}">${send}`;
    }
    return `<li class="person">
      ${avatar(who)}
      <span class="who"><span class="who-name">${esc(p.person ? p.person.name : p.status === "invited" ? p.name : p.value)}</span>
        <span class="who-id">${p.person || p.status === "invited" ? `${esc(p.value)} · ` : ""}</span>${status}</span>
      ${actions ? `<span class="who-actions">${actions}</span>` : ""}
    </li>`;
  }

  function draw() {
    // Leave a name box alone while it is being typed in.
    const busy = el.contains(document.activeElement) && document.activeElement.matches?.("[data-name]");
    if (busy) return;
    const inGroup = new Set(S.group.uids || []);
    const fresh = suggested.filter((u) => !inGroup.has(u.uid));
    typedEl.innerHTML = typed ? card(typed, 0)
      : suggested.length && !fresh.length ? `<li class="person"><span class="who"><span class="who-status">Everyone matching that is already in this group.</span></span></li>`
      : fresh.map((u) => `<li class="person">${avatar({ id: u.uid, name: u.name, photo: u.photo })}
          <span class="who"><span class="who-name">${esc(u.name)}</span><span class="who-status ok">${icon("verified")}On Barabar</span></span>
          <span class="who-actions"><button type="button" class="btn filled sm" data-addp="${esc(u.uid)}">${icon("plus")}Add to group</button></span></li>`).join("")
        || (sugQuery ? `<li class="person"><span class="who"><span class="who-status">No one on Barabar matches "${esc(sugQuery)}" yet. To invite someone new, type their full email address.</span></span></li>` : "");
    pickedEl.innerHTML = picked.map((p, k) => card(p, typed ? k + 1 : k)).join("");
    el.querySelector("#inv-link-note").textContent = S.group.open === false
      ? `The link is switched off, so it only works for people you invite here by ${PHONE_LOGIN ? "email or number" : "email"}.`
      : "Anyone who has the link can sign in and join. You can switch this off in Group settings.";
  }
  function sync() {
    if (!S.group || S.status !== "ready") return d.close();
    all().forEach(settle);
    draw();
  }

  async function check(p) {
    p.status = "checking";
    draw();
    try {
      p.key = await idKey(p.kind, p.value);
      p.person = await lookupPerson(p.key);
      p.status = "";
    } catch (e) {
      console.error(e);
      p.person = null;
      p.status = "";
    }
    settle(p);
    draw();
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const mySeq = ++seq;
    let parsed = parseContact(input.value);
    // People sign in by email only, so a mobile number cannot be matched to anyone yet.
    const hint = el.querySelector("#inv-hint");
    const isNumber = parsed?.kind === "tel" && !PHONE_LOGIN;
    hint.hidden = !isNumber;
    hint.textContent = isNumber ? "Barabar finds people by email for now. Use their email address, or send them the group link by SMS or WhatsApp below." : "";
    if (isNumber) parsed = null;
    if (!parsed) {
      typed = null;
      // Not a full address: suggest people who already use Barabar.
      const q = input.value.trim();
      if (isNumber || q.length < 3) { suggested = []; sugQuery = ""; return draw(); }
      timer = setTimeout(async () => {
        let list = [];
        try { list = await searchPeople(q); } catch (e) { console.error(e); }
        if (mySeq !== seq) return;
        suggested = list.filter((u) => u.uid !== S.user.uid);
        sugQuery = q;
        draw();
      }, 220);
      return;
    }
    suggested = [];
    sugQuery = "";
    if (typed && typed.value === parsed.value) return;
    typed = { ...parsed, name: parsed.kind === "email" ? guessName(parsed.value) : "", status: "checking", person: null, key: "" };
    draw();
    const mine = typed;
    // Wait for a short pause in typing, then look the address up.
    timer = setTimeout(async () => { await check(mine); if (mySeq !== seq) return; }, 250);
  });

  el.querySelector("[data-contacts]")?.addEventListener("click", async () => {
    let chosen;
    try {
      chosen = await navigator.contacts.select(PHONE_LOGIN ? ["name", "email", "tel"] : ["name", "email"], { multiple: true });
    } catch (e) {
      return; // the picker was closed or is not allowed
    }
    const seen = new Set(picked.map((p) => p.value));
    for (const c of (chosen || []).slice(0, 25)) {
      const parsed = [...(c.email || []), ...(PHONE_LOGIN ? c.tel || [] : [])].map(parseContact).find((x) => x && (PHONE_LOGIN || x.kind === "email"));
      if (!parsed || seen.has(parsed.value)) continue;
      seen.add(parsed.value);
      const p = { ...parsed, name: (c.name?.[0] || (parsed.kind === "email" ? guessName(parsed.value) : "")).slice(0, 40), status: "checking", person: null, key: "" };
      picked.push(p);
      check(p);
    }
    if (!picked.length && chosen?.length) toast(PHONE_LOGIN ? "Those contacts have no usable email or mobile number." : "Those contacts have no email address saved. Send them the group link instead.", { ms: 6000 });
    draw();
  });

  el.addEventListener("input", (e) => {
    if (!e.target.matches("[data-name]")) return;
    const p = all()[Number(e.target.dataset.i)];
    if (p) p.name = e.target.value;
  });

  el.addEventListener("click", async (e) => {
    const addp = e.target.closest("[data-addp]");
    if (addp) {
      const person = suggested.find((u) => u.uid === addp.dataset.addp);
      if (!person) return;
      if (members().length >= MAX_MEMBERS) return toast(`A group can have up to ${MAX_MEMBERS} people.`, { tone: "error" });
      addExistingUser(gid(), { person, memberId: null, order: nextOrder(), key: "", by: actor() }).catch(saveFailed);
      toast(`${person.name} was added to the group.`);
      return;
    }
    const add = e.target.closest("[data-add]");
    if (add) {
      const p = all()[Number(add.dataset.i)];
      if (!p?.person) return;
      if (!p.placeholder && members().length >= MAX_MEMBERS) return toast(`A group can have up to ${MAX_MEMBERS} people.`, { tone: "error" });
      const order = p.placeholder ? S.group.members[p.placeholder]?.order ?? 0 : nextOrder();
      addExistingUser(gid(), { person: p.person, memberId: p.placeholder, order, key: p.placeholder ? p.key : "", by: actor() }).catch(saveFailed);
      toast(`${p.person.name} was added to the group.`);
      return;
    }
    const send = e.target.closest("[data-send]");
    if (send) {
      const p = all()[Number(send.dataset.i)];
      if (!p || !p.key) return;
      if (p.status === "new") {
        const name = (el.querySelector(`[data-name][data-i="${send.dataset.i}"]`)?.value || "").trim();
        const problem = memberNameProblem(name);
        if (problem) return toast(problem === "Enter a name." ? "Enter their name first, so the group knows who it is." : problem, { tone: "error" });
        p.name = name;
        invitePerson(gid(), { name, key: p.key, order: nextOrder(), by: actor() }).done.catch(saveFailed);
      }
      const text = inviteText();
      const how = send.dataset.send;
      openExternal(how === "email" ? mailUrl(p.value, text) : how === "sms" ? smsUrl(p.value, text) : whatsappUrl(p.value, text));
      document.activeElement?.blur?.();
      toast(how === "email" ? "Your email app has the invitation ready to send." : how === "sms" ? "Your messages app has the invitation ready to send." : "WhatsApp has the invitation ready to send.");
      return;
    }
    const share = e.target.closest("[data-share]");
    if (share) {
      const text = inviteText();
      const how = share.dataset.share;
      if (how === "native") {
        try { await navigator.share({ title: `${S.group.name} on Barabar`, text: text.replace(` Join here: ${url}`, ""), url }); } catch { /* closed */ }
      } else {
        openExternal(how === "email" ? mailUrl("", text) : how === "sms" ? smsUrl("", text) : `https://wa.me/?text=${encodeURIComponent(text)}`);
      }
      return;
    }
    if (e.target.closest("[data-copy]")) {
      toast((await copyText(url)) ? "Link copied." : "Could not copy. Select the link and copy it manually.");
    }
  });

  S.listeners.add(sync);
  draw();
}
const shareGroup = openInviteDialog;

async function exportExcel() {
  if (!S.group) return;
  const close = toast("Preparing the Excel file…", { ms: 15000 });
  try {
    const { exportGroup } = await import("./export.js");
    const d = derive();
    await exportGroup({ group: S.group, members: d.ms, records: sortedRecords(), net: d.net, sum: d.sum, plan: d.plan, nameOf });
    close();
    toast("Excel file downloaded.");
  } catch (e) {
    console.error(e);
    close();
    toast("Could not create the Excel file.", { tone: "error" });
  }
}

// Everything already updates live. This is for peace of mind, and for nudging a phone
// that has just come back from a patchy connection.
async function syncNow() {
  if (S.syncing || !S.group) return;
  if (!S.online) return toast("You are offline. Your changes are saved on this device and will sync when you reconnect.", { ms: 6000 });
  const id = gid();
  S.syncing = true;
  render();
  try {
    await Promise.race([syncGroup(id), new Promise((_, reject) => setTimeout(() => reject(new Error("sync timed out")), 15000))]);
    toast("Everything is up to date.");
    checkVersion();
  } catch (e) {
    console.error(e);
    toast("Could not sync just now. Check your connection and try again.", { tone: "error" });
  } finally {
    S.syncing = false;
    render();
  }
}

// ID documents for hotel check-ins live in their own module.
const ids = createIds({
  S, render, members, membersOf, amAdmin, amSuper, plural, actor, openExternal, topbar,
});

const ACTIONS = {
  sync: syncNow,
  "sign-in": signIn,
  "sign-out": async () => { try { await signOutUser(); } catch (e) { console.error(e); } },
  "otp-back": () => { otpConfirmation = null; S.otp = { ...S.otp, step: "phone", code: "", busy: false, error: "" }; render(); },
  "otp-resend": () => requestOtp(S.otp.phone),
  "accept-invite": (el) => acceptInvite(el.dataset.id),
  account: openAccountDialog,
  "new-group": openNewGroupDialog,
  join: (el) => doJoin(el.dataset.id || null),
  "add-expense": () => openExpenseDialog(),
  "add-payment": () => openPaymentDialog(),
  "edit-record": (el) => {
    const r = S.records.find((x) => x.id === el.dataset.id);
    if (!r) return;
    if (r.kind === "settlement") openPaymentDialog({ existing: r });
    else openExpenseDialog(r);
  },
  settle: (el) => openPaymentDialog({ from: el.dataset.from, to: el.dataset.to, amount: Number(el.dataset.amount) }),
  "toggle-simplify": (el) => {
    updateGroup(gid(), { simplify: el.checked }, { by: actor(), type: "group_simplify", title: el.checked ? "on" : "off" }).catch(saveFailed);
  },
  "filter-cat": (el) => { S.filter.cat = el.dataset.cat || ""; render(); },
  share: shareGroup,
  settings: openSettingsDialog,
  export: exportExcel,
  reload: () => location.reload(),
  "clear-filter": () => { S.filter = { q: "", cat: "" }; render(); },
};

document.addEventListener("click", (e) => {
  const link = e.target.closest("a[data-link]");
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
    e.preventDefault();
    go(link.getAttribute("href"));
    return;
  }
  const el = e.target.closest("[data-action]");
  if (!el || el.tagName === "INPUT" || el.disabled) return;
  ACTIONS[el.dataset.action]?.(el);
});
document.addEventListener("change", (e) => {
  if (e.target.matches?.('input[data-action="toggle-simplify"]')) ACTIONS["toggle-simplify"](e.target);
});
const FORMS = {
  "otp-phone": (form) => requestOtp(form.elements.phone.value),
  "otp-code": submitOtpCode,
  "my-name": submitMyName,
};
document.addEventListener("submit", (e) => {
  const kind = e.target.dataset?.form;
  if (!kind || !FORMS[kind]) return;
  e.preventDefault();
  FORMS[kind](e.target);
});
document.addEventListener("input", (e) => {
  // Remember what is being typed on the sign-in screen, so a redraw does not wipe it.
  if (e.target.id === "otp-phone") S.otp.phone = e.target.value;
  if (e.target.id === "otp-code") S.otp.code = e.target.value;
  if (e.target.id === "q") {
    S.filter.q = e.target.value;
    const host = document.getElementById("record-list");
    if (host) host.innerHTML = recordList();
  }
});

// ─────────────────────────── staying up to date ───────────────────────────
// A tab can stay open for days. When a newer version has been published, say so and offer
// a reload, instead of leaving the person on old behaviour without knowing.
let startVersion = null;
let updateShown = false;
async function checkVersion() {
  if (updateShown || !navigator.onLine) return;
  try {
    const res = await fetch("/version.json", { cache: "no-store" });
    if (!res.ok) return;
    const v = String((await res.json()).v || "");
    if (!v) return;
    if (startVersion === null) { startVersion = v; return; }
    if (v === startVersion) return;
    updateShown = true;
    const bar = document.createElement("div");
    bar.className = "update-bar";
    bar.setAttribute("role", "status");
    bar.innerHTML = `<span>A newer version of Barabar is ready.</span><button type="button" class="btn filled sm">Reload</button>`;
    bar.querySelector("button").addEventListener("click", () => location.reload());
    document.body.append(bar);
  } catch { /* offline or blocked: try again later */ }
}
checkVersion();
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
window.addEventListener("focus", checkVersion);
setInterval(checkVersion, 5 * 60 * 1000);

// ─────────────────────────── pull down to sync (touch screens) ───────────────────────────
// Dragging down from the very top of a group, then letting go, does the same as the Sync
// button. The browser's own pull-to-reload is switched off in the stylesheet so the two
// do not fight.
const PULL_TRIGGER = 72; // how far the indicator has to come down before letting go syncs
let pull = null;
const pullEl = document.createElement("div");
pullEl.className = "pull";
pullEl.setAttribute("aria-hidden", "true");
pullEl.innerHTML = icon("sync");
document.body.append(pullEl);
const setPull = (y, ready = false) => {
  pullEl.style.transform = `translate(-50%, ${y}px)`;
  pullEl.style.opacity = y > 0 ? String(Math.min(1, y / 40)) : "0";
  pullEl.classList.toggle("ready", ready);
  pullEl.firstElementChild.style.transform = `rotate(${y * 3}deg)`;
};
document.addEventListener("touchstart", (e) => {
  pull = null;
  if (e.touches.length !== 1 || window.scrollY > 0 || S.status !== "ready" || S.syncing || document.querySelector("dialog[open]")) return;
  // Not when the finger starts on something that scrolls sideways or has its own gestures.
  if (e.target.closest?.(".chips, input, textarea, select")) return;
  pull = { startY: e.touches[0].clientY, startX: e.touches[0].clientX, y: 0, active: false };
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (!pull) return;
  const dy = e.touches[0].clientY - pull.startY;
  const dx = Math.abs(e.touches[0].clientX - pull.startX);
  if (!pull.active) {
    if (dy < 8 || dx > dy || window.scrollY > 0) { if (dy < -4 || dx > 12) pull = null; return; }
    pull.active = true;
    pullEl.classList.remove("settling");
  }
  pull.y = Math.max(0, Math.min(110, dy * 0.5)); // the indicator follows at half speed, up to a limit
  setPull(pull.y, pull.y >= PULL_TRIGGER);
}, { passive: true });
const endPull = () => {
  if (!pull) return;
  const go = pull.active && pull.y >= PULL_TRIGGER;
  pull = null;
  pullEl.classList.add("settling");
  setPull(0);
  if (go) syncNow();
};
document.addEventListener("touchend", endPull, { passive: true });
document.addEventListener("touchcancel", () => { pull = null; pullEl.classList.add("settling"); setPull(0); }, { passive: true });

window.addEventListener("popstate", onRoute);
window.addEventListener("hashchange", () => { onRoute(); window.scrollTo(0, 0); });
window.addEventListener("online", () => { S.online = true; render(); });
window.addEventListener("offline", () => { S.online = false; render(); });

if ("serviceWorker" in navigator && location.protocol === "https:") {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

render();
