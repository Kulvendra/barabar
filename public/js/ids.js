// ID documents for hotel check-ins: the section on a person's profile, the IDs tab of a
// group, hotel links, and the page a hotel sees when it opens one.
import {
  ID_MAX_BYTES, ID_TYPES,
  watchMyId, saveMyId, loadMyId, loadIdMeta, removeMyId, shareIdWithGroup, unshareIdFromGroup,
  watchGroupIds, loadGroupId, watchHotelLinks, createHotelLink, revokeHotelLink, loadShare, loadShareFile,
} from "./store.js";
import { esc, icon, avatar, field, selectField, toast, openDialog, confirmDialog, copyText, formatWhen } from "./ui.js";

const TIP = "Tip: a masked Aadhaar (only the last 4 digits showing) is safer, and hotels accept it. PDF, JPG or PNG, up to 5 MB.";
const HOURS = [[6, "6 hours"], [24, "24 hours"], [72, "3 days"], [168, "7 days"]];

const formatSize = (n) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileIcon = (type) => icon(type === "application/pdf" ? "pdf" : "image");
function expiresText(ms) {
  const left = ms - Date.now();
  if (left <= 0) return "expired";
  const h = left / 3_600_000;
  if (h < 1) return `expires in ${Math.max(1, Math.round(left / 60_000))} min`;
  if (h < 48) return `expires in ${Math.round(h)} ${Math.round(h) === 1 ? "hour" : "hours"}`;
  return `expires in ${Math.round(h / 24)} days`;
}
const exactTime = (ms) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

/** Work out what a chosen file really is from its first bytes, whatever its name says. */
function sniff(bytes) {
  const b = bytes;
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf"; // %PDF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}

/**
 * `ctx` is what this module needs from the app: its state (`S`), a few helpers and `render`.
 * Returns the pieces the app plugs in.
 */
export function createIds(ctx) {
  const { S } = ctx;
  const I = {
    mine: undefined, // undefined = loading, null = none, otherwise the details
    stopMine: null,
    gid: null,
    groupIds: [],
    stopIds: null,
    links: [],
    stopLinks: null,
    selected: new Set(),
    openLinks: new Set(), // hotel links whose list of names is unfolded
    busy: "",
    files: new Map(), // cache of loaded documents: key -> { name, fileName, type, size, bytes, uid }
    share: { token: "", status: "idle", data: null, busy: "" },
  };

  const changed = () => { ctx.render(); paintAccount(); };
  const setBusy = (text) => { I.busy = text; changed(); };
  const myName = (group) => ctx.membersOf(group).find((m) => m.uid === S.user.uid)?.name || S.user.name;

  // ───────── watching ─────────
  function setUser(user) {
    I.stopMine?.();
    I.stopMine = null;
    I.mine = undefined;
    I.files.clear();
    if (user) {
      I.stopMine = watchMyId(user.uid, (meta) => { I.mine = meta && meta.fileName ? meta : null; changed(); },
        (e) => { console.error(e); I.mine = null; changed(); });
    }
  }
  function openGroup(gid) {
    if (I.gid === gid) return;
    closeGroup();
    I.gid = gid;
    I.stopIds = watchGroupIds(gid, (list) => {
      I.groupIds = list;
      for (const u of [...I.selected]) if (!list.some((x) => x.uid === u)) I.selected.delete(u);
      I.files.clear(); // a document may have been replaced
      changed();
    }, (e) => console.error(e));
  }
  function closeGroup() {
    I.stopIds?.();
    I.stopLinks?.();
    I.stopIds = I.stopLinks = null;
    I.gid = null;
    I.groupIds = [];
    I.links = [];
    I.selected.clear();
  }
  // Hotel links are for admins only, and someone can become (or stop being) an admin at any time.
  function ensureLinks() {
    const want = !!I.gid && ctx.amAdmin();
    if (want && !I.stopLinks) {
      const gid = I.gid;
      I.stopLinks = watchHotelLinks(gid, (list) => {
        I.links = list.sort((a, b) => b.createdMs - a.createdMs);
        // Tidy away links that have run out: delete the copies they hold.
        list.filter((l) => l.expiresMs && l.expiresMs < Date.now()).forEach((l) => revokeHotelLink(gid, l).catch(() => {}));
        changed();
      }, (e) => console.error(e));
    } else if (!want && I.stopLinks) {
      I.stopLinks();
      I.stopLinks = null;
      I.links = [];
    }
  }

  // ───────── files ─────────
  function pickFile() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png";
      input.className = "sr-only";
      input.addEventListener("change", () => { resolve(input.files[0] || null); input.remove(); });
      input.addEventListener("cancel", () => { resolve(null); input.remove(); });
      (document.querySelector("dialog[open]") || document.body).append(input);
      input.click();
    });
  }
  async function readFile(file) {
    if (file.size > ID_MAX_BYTES) throw new Error(`That file is ${formatSize(file.size)}. The limit is 5 MB; a scan or a masked e-Aadhaar PDF is usually well under 1 MB.`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniff(bytes);
    if (!type) throw new Error("That file is not a PDF, JPG or PNG.");
    let fileName = file.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 100) || `id.${ID_TYPES[type]}`;
    if (!fileName.toLowerCase().endsWith(`.${ID_TYPES[type]}`) && !(type === "image/jpeg" && /\.jpeg$/i.test(fileName))) fileName += `.${ID_TYPES[type]}`;
    return { fileName, type, bytes };
  }
  const blobOf = (f) => new Blob([f.bytes], { type: f.type });
  function download(f, name = f.fileName) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blobOf(f));
    a.download = name;
    (document.querySelector("dialog[open]") || document.body).append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  }
  /** A tidy file name that says whose document it is: "Sneha Rao - ID.pdf". */
  const niceName = (f) => `${String(f.name).replace(/[\\/:*?"<>|]+/g, " ").trim() || "ID"} - ID.${ID_TYPES[f.type]}`;

  async function getMine() {
    const key = `mine:${I.mine.fileName}:${I.mine.size}:${I.mine.chunks}`;
    if (!I.files.has(key)) I.files.set(key, { uid: S.user.uid, name: S.user.name, ...I.mine, bytes: await loadMyId(S.user.uid, I.mine) });
    return I.files.get(key);
  }
  async function getShared(meta) {
    const key = `g:${I.gid}:${meta.uid}:${meta.size}:${meta.chunks}:${meta.fileName}`;
    if (!I.files.has(key)) {
      const name = memberFor(meta.uid)?.name || meta.name;
      I.files.set(key, { uid: meta.uid, name, fileName: meta.fileName, type: meta.type, size: meta.size, bytes: await loadGroupId(I.gid, meta) });
    }
    return I.files.get(key);
  }

  // A shared ID is filed under its owner's account, or under the name's own id when the
  // super user uploaded it for someone who has no account.
  const memberFor = (docId) => ctx.members().find((m) => m.uid === docId) || ctx.members().find((m) => m.id === docId);
  const sharedDocs = () => I.groupIds.filter((x) => memberFor(x.uid));
  /** The selected IDs, in the same order as the people appear in the group. */
  const selectedDocs = () => {
    const ms = ctx.members();
    const at = (x) => { const i = ms.findIndex((m) => m.uid === x.uid); return i >= 0 ? i : ms.findIndex((m) => m.id === x.uid); };
    return I.groupIds.filter((x) => I.selected.has(x.uid)).sort((a, b) => at(a) - at(b));
  };

  // ───────── super user: an ID for someone else ─────────
  async function uploadFor(memberId) {
    const gid = I.gid;
    const m = ctx.members().find((x) => x.id === memberId);
    if (!ctx.amSuper() || !gid || !m) return;
    if (!S.online) return toast("Connect to the internet to upload an ID.", { tone: "error" });
    const file = await pickFile();
    if (!file) return;
    let parsed;
    try { parsed = await readFile(file); } catch (e) { return toast(e.message, { tone: "error", ms: 7000 }); }
    try {
      setBusy(`Uploading ${m.name}'s ID…`);
      if (m.uid) {
        // Goes on their profile, exactly as if they had uploaded it, and is shared here.
        const previous = await loadIdMeta(m.uid);
        if (previous) {
          setBusy("");
          if (!(await confirmDialog({ title: `Replace ${m.name}'s ID?`, message: `${m.name} already has an ID on their profile (${previous.fileName}). Your upload will replace it.`, confirmLabel: "Replace" }))) return;
          setBusy(`Uploading ${m.name}'s ID…`);
        }
        const meta = await saveMyId(m.uid, parsed, previous, ctx.actor());
        await shareIdWithGroup(gid, m.uid, m.name, meta, parsed.bytes);
        await unshareIdFromGroup(gid, m.id, false).catch(() => {}); // a copy from before they had an account
        toast(`${m.name}'s ID was uploaded to their profile and shared with this group.`, { ms: 5500 });
      } else {
        // No account, so no profile: the copy lives only in this group.
        await shareIdWithGroup(gid, m.id, m.name, { fileName: parsed.fileName, type: parsed.type, size: parsed.bytes.length }, parsed.bytes, { profile: false });
        toast(`${m.name}'s ID was uploaded and shared with this group. They have no account, so it is kept only here.`, { ms: 6500 });
      }
      I.files.clear();
    } catch (e) {
      console.error(e);
      toast("Could not upload. Check your connection and try again.", { tone: "error" });
    } finally {
      setBusy("");
    }
  }

  // ───────── your own ID ─────────
  async function upload({ shareWithOpenGroup = false } = {}) {
    if (!S.online) return toast("Connect to the internet to upload your ID.", { tone: "error" });
    const file = await pickFile();
    if (!file) return;
    let parsed;
    try { parsed = await readFile(file); } catch (e) { return toast(e.message, { tone: "error", ms: 7000 }); }
    const previous = I.mine || null;
    try {
      setBusy("Uploading your ID…");
      const meta = await saveMyId(S.user.uid, parsed, previous);
      I.files.clear();
      // Keep the copies in sync wherever it is already shared, and share here if asked.
      const targets = new Set(previous?.sharedWith || []);
      if (shareWithOpenGroup && I.gid) targets.add(I.gid);
      for (const gid of targets) {
        const group = gid === I.gid ? S.group : (S.myGroups || []).find((g) => g.id === gid);
        if (!group) continue; // no longer in that group
        setBusy("Sharing with your group…");
        await shareIdWithGroup(gid, S.user.uid, myName(group), meta, parsed.bytes);
      }
      toast(previous ? "Your ID was replaced." : shareWithOpenGroup ? "Your ID was uploaded and shared with this group's admins." : "Your ID was uploaded. Only you can see it until you share it with a group.", { ms: 5000 });
    } catch (e) {
      console.error(e);
      toast("Could not upload. Check your connection and try again.", { tone: "error" });
    } finally {
      setBusy("");
    }
  }
  async function shareHere() {
    if (!I.mine || !I.gid) return;
    try {
      setBusy("Sharing with this group…");
      const f = await getMine();
      await shareIdWithGroup(I.gid, S.user.uid, myName(S.group), I.mine, f.bytes);
      toast("Shared. This group's admins can now see your ID.");
    } catch (e) {
      console.error(e);
      toast("Could not share. Check your connection and try again.", { tone: "error" });
    } finally {
      setBusy("");
    }
  }
  async function unshare(gid, quiet = false) {
    try {
      if (!quiet) setBusy("Removing your ID from this group…");
      await unshareIdFromGroup(gid, S.user.uid);
      if (!quiet) toast("Your ID is no longer shared with this group, and it was removed from any hotel links.", { ms: 5500 });
    } catch (e) {
      console.error(e);
      if (!quiet) toast("Could not remove it. Check your connection and try again.", { tone: "error" });
    } finally {
      if (!quiet) setBusy("");
    }
  }
  async function removeMine() {
    if (!I.mine) return;
    const n = (I.mine.sharedWith || []).length;
    if (!(await confirmDialog({
      title: "Remove your ID?",
      message: n ? `It will be deleted from your profile and taken back from ${ctx.plural(n, "group")} you shared it with, including any hotel links.` : "It will be deleted from your profile.",
      confirmLabel: "Remove", danger: true,
    }))) return;
    try {
      setBusy("Removing your ID…");
      for (const gid of I.mine.sharedWith || []) await unshareIdFromGroup(gid, S.user.uid).catch(() => {});
      await removeMyId(S.user.uid, I.mine);
      I.files.clear();
      toast("Your ID was removed.");
    } catch (e) {
      console.error(e);
      toast("Could not remove it. Check your connection and try again.", { tone: "error" });
    } finally {
      setBusy("");
    }
  }

  const fileLine = (m) => `<span class="id-file">${fileIcon(m.type)}<span class="row-main"><span class="row-title">${esc(m.fileName)}</span>
    <span class="row-meta">${formatSize(m.size)}</span></span></span>`;

  /** The "Your ID" block on the profile. */
  function accountHtml() {
    if (!S.user) return "";
    let body;
    if (I.busy) body = `<p class="id-busy"><span class="spinner sm"></span>${esc(I.busy)}</p>`;
    else if (I.mine === undefined) body = `<p class="id-busy"><span class="spinner sm"></span>Checking…</p>`;
    else if (!I.mine) {
      body = `<p class="muted">Upload your Aadhaar or another ID once. Then share it with a trip's group so the organiser can send it to the hotel for check-in.</p>
        <button type="button" class="btn tonal" data-ida="upload">${icon("upload")}Upload ID</button>`;
    } else {
      const n = (I.mine.sharedWith || []).length;
      body = `${fileLine(I.mine)}
        ${I.mine.by ? `<p class="muted small">Uploaded for you by ${esc(I.mine.by)}. You can view, replace or remove it.</p>` : ""}
        <p class="muted small">${n ? `Shared with the admins of ${ctx.plural(n, "group")}.` : "Private. Only you can see it until you share it with a group."}</p>
        <div class="row-actions start">
          <button type="button" class="btn tonal sm" data-ida="view-mine">${icon("view")}View</button>
          <button type="button" class="btn outlined sm" data-ida="upload">${icon("upload")}Replace</button>
          <button type="button" class="btn danger-text sm" data-ida="remove-mine">${icon("trash")}Remove</button>
        </div>`;
    }
    return `<h3 class="section-label">Your ID for hotel check-ins</h3>${body}<p class="fine">${TIP}</p>`;
  }
  function paintAccount() {
    const host = document.getElementById("acct-id");
    if (host) host.innerHTML = accountHtml();
  }

  // ───────── the IDs tab of a group ─────────
  function tab() {
    ensureLinks();
    const admin = ctx.amAdmin();
    const sup = ctx.amSuper();
    const ms = ctx.members();
    const byUid = new Map(I.groupIds.map((x) => [x.uid, x]));
    const mineHere = byUid.get(S.user.uid);
    const docOf = (m) => (m.uid && byUid.get(m.uid)) || byUid.get(m.id) || null;
    const shared = ms.filter(docOf);

    let mine;
    if (I.busy) mine = `<p class="id-busy"><span class="spinner sm"></span>${esc(I.busy)}</p>`;
    else if (I.mine === undefined) mine = `<p class="id-busy"><span class="spinner sm"></span>Checking…</p>`;
    else if (!I.mine) {
      mine = `<button type="button" class="btn filled" data-ida="upload-share">${icon("upload")}Upload my ID and share it here</button>`;
    } else if (!mineHere) {
      mine = `${fileLine(I.mine)}<div class="row-actions start">
          <button type="button" class="btn filled" data-ida="share-here">${icon("share")}Share with this group's admins</button>
          <button type="button" class="btn text" data-ida="view-mine">${icon("view")}View</button></div>`;
    } else {
      mine = `${fileLine(mineHere)}<p class="who-status ok">${icon("verified")}Shared with this group's admins</p>
        <div class="row-actions start">
          <button type="button" class="btn tonal sm" data-ida="view-mine">${icon("view")}View</button>
          <button type="button" class="btn outlined sm" data-ida="upload">${icon("upload")}Replace</button>
          <button type="button" class="btn danger-text sm" data-ida="unshare-here">Stop sharing</button></div>`;
    }

    const rows = ms.map((m) => {
      const x = docOf(m);
      const status = x ? `${esc(x.fileName)} · ${formatSize(x.size)}` : m.uid ? "Not shared yet" : "Has not joined yet";
      if (!admin) {
        return `<li class="id-row">${avatar(m)}<span class="row-main"><span class="row-title">${esc(m.name)}${m.id === S.me ? ' <span class="muted">(you)</span>' : ""}</span></span>
          <span class="pill ${x ? "ok" : "dim"}">${x ? "Shared" : "Not yet"}</span></li>`;
      }
      return `<li class="id-row ${x ? "" : "off"}">
        <input type="checkbox" data-idsel="${esc(x ? x.uid : "")}" ${x ? "" : "disabled"} ${x && I.selected.has(x.uid) ? "checked" : ""} aria-label="Select ${esc(m.name)}'s ID">
        ${avatar(m)}<span class="row-main"><span class="row-title">${esc(m.name)}${m.id === S.me ? ' <span class="muted">(you)</span>' : ""}</span><span class="row-meta">${status}</span></span>
        ${sup && !x && m.id !== S.me ? `<button type="button" class="icon-btn" data-ida="upload-for" data-mid="${esc(m.id)}" ${I.busy ? "disabled" : ""} aria-label="Upload an ID for ${esc(m.name)}" title="Upload for them">${icon("upload")}</button>` : ""}
        ${x ? `<button type="button" class="icon-btn" data-ida="view" data-uid="${esc(x.uid)}" aria-label="View ${esc(m.name)}'s ID" title="View or download">${icon("view")}</button>` : ""}
      </li>`;
    }).join("");

    const n = I.selected.size;
    const all = shared.length > 0 && n === shared.length;
    const bar = admin && shared.length ? `<div class="id-bar">
        <button type="button" class="btn text sm" data-ida="select-all">${all ? "Clear selection" : "Select all"}</button>
        <span class="grow muted small">${n ? `${n} selected` : "Select IDs to share or download"}</span>
        <button type="button" class="btn tonal sm" data-ida="get-selected" ${n ? "" : "disabled"}>${icon("share")}Share or download</button>
        <button type="button" class="btn filled sm" data-ida="new-link" ${n ? "" : "disabled"}>${icon("link")}Hotel link</button>
      </div>` : "";

    const links = !admin ? "" : `<section class="card">
      <header class="card-head"><div><h2>Hotel links</h2><p class="muted">A link a hotel can open without signing in. It stops working by itself, and you can switch it off sooner.</p></div></header>
      ${I.links.length ? `<ul class="id-list">${I.links.map((l) => {
        const open = I.openLinks.has(l.token);
        const people = (l.files || []).map((f) => memberFor(f.uid)?.name || f.name);
        return `<li class="id-row link ${open ? "open" : ""}">
          <button type="button" class="link-toggle" data-ida="link-toggle" data-token="${esc(l.token)}" aria-expanded="${open}" title="${open ? "Hide the names" : "Show whose IDs are in this link"}">
            <span class="tile sm plain">${icon("link")}</span>
            <span class="row-main"><span class="row-title">${esc(l.label || "Hotel link")}</span>
              <span class="row-meta">${ctx.plural(people.length, "ID")} · ${expiresText(l.expiresMs)}</span></span>
            ${icon("expand", "link-arrow")}
          </button>
          <button type="button" class="btn tonal sm" data-ida="link-open" data-token="${esc(l.token)}">Share</button>
          <button type="button" class="icon-btn" data-ida="link-off" data-token="${esc(l.token)}" aria-label="Switch this link off" title="Switch off and delete">${icon("linkOff")}</button>
          ${open ? `<ul class="link-names">${people.map((n) => `<li>${icon("badge")}${esc(n)}</li>`).join("")}</ul>` : ""}
        </li>`;
      }).join("")}</ul>` : `<p class="muted">No links yet. Select IDs above and choose Hotel link.</p>`}
    </section>`;

    return `
      <div class="page-head"><h1>IDs</h1></div>
      <section class="card">
        <header class="card-head"><div><h2>Your ID</h2><p class="muted">Share a copy with this group's admins so they can send it to hotels for check-in. You can take it back at any time.</p></div></header>
        ${mine}
        <p class="fine">${TIP}</p>
      </section>
      <section class="card">
        <header class="card-head"><div><h2>${admin ? "Everyone's IDs" : "Who has shared"}</h2>
          <p class="muted">${admin ? `${shared.length} of ${ms.length} ${ms.length === 1 ? "person has" : "people have"} shared an ID with this group.` : "Only the group's admins can open the documents."}</p></div></header>
        <ul class="id-list">${rows}</ul>
        ${sup ? `<p class="fine">${icon("upload")} uploads an ID for someone who has not shared one. It is saved to their profile, where they can see or remove it, and shared with this group. For a name that has no account it is kept only in this group.</p>` : ""}
        ${bar}
      </section>
      ${links}`;
  }

  // ───────── admin: view, share, download ─────────
  /** Load documents (with a progress note), then offer what can be done with them. */
  async function openFiles(metas, own = false) {
    if (!metas.length) return;
    if (!S.online) return toast("Connect to the internet to open IDs.", { tone: "error" });
    let files;
    try {
      setBusy(metas.length === 1 ? "Opening…" : `Getting ${metas.length} IDs…`);
      files = [];
      for (const m of metas) files.push(own ? await getMine() : await getShared(m));
    } catch (e) {
      console.error(e);
      setBusy("");
      return toast("Could not open that ID. It may have been removed.", { tone: "error" });
    }
    setBusy("");
    showFiles(files);
  }

  function showFiles(files) {
    const asFiles = () => files.map((f) => new File([f.bytes], files.length === 1 && f.uid === S.user?.uid && !I.gid ? f.fileName : niceName(f), { type: f.type }));
    const canShare = !!navigator.canShare && (() => { try { return navigator.canShare({ files: asFiles() }); } catch { return false; } })();
    const urls = files.map((f) => URL.createObjectURL(blobOf(f)));
    const one = files.length === 1 ? files[0] : null;
    const d = openDialog({
      title: one ? one.name : `${files.length} IDs`,
      subtitle: one ? `${one.fileName} · ${formatSize(one.size)}` : "Ready to share or download",
      size: "md",
      body: `${one && one.type !== "application/pdf" ? `<img class="id-preview" src="${urls[0]}" alt="ID of ${esc(one.name)}">` : ""}
        <ul class="id-list">${files.map((f, i) => `<li class="id-row">
          ${fileIcon(f.type)}<span class="row-main"><span class="row-title">${esc(f.name)}</span><span class="row-meta">${esc(f.fileName)} · ${formatSize(f.size)}</span></span>
          <a class="btn text sm" href="${urls[i]}" target="_blank" rel="noopener">Open</a>
          <button type="button" class="icon-btn" data-dl="${i}" aria-label="Download ${esc(f.name)}'s ID" title="Download">${icon("download")}</button>
        </li>`).join("")}</ul>
        ${canShare ? "" : `<p class="fine">To send ${one ? "this" : "these"} on WhatsApp from a computer, download ${one ? "it" : "them"} and attach ${one ? "it" : "them"} in WhatsApp, or make a Hotel link and send that instead.</p>`}`,
      footer: `<span class="grow"></span>
        ${files.length > 1 ? `<button type="button" class="btn tonal" data-dl-all>${icon("download")}Download all</button>` : ""}
        ${canShare ? `<button type="button" class="btn filled" data-share-files>${icon("share")}Share${files.length > 1 ? ` ${files.length} files` : ""}</button>` : `<button type="button" class="btn filled" data-close>Done</button>`}`,
      onClose: () => setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 60_000),
    });
    d.el.addEventListener("click", async (e) => {
      const dl = e.target.closest("[data-dl]");
      if (dl) return download(files[Number(dl.dataset.dl)], niceName(files[Number(dl.dataset.dl)]));
      if (e.target.closest("[data-dl-all]")) {
        for (const f of files) { download(f, niceName(f)); await new Promise((r) => setTimeout(r, 450)); }
        return;
      }
      if (e.target.closest("[data-share-files]")) {
        // The phone's own share sheet: choose WhatsApp there and the documents go as attachments.
        try { await navigator.share({ files: asFiles(), title: files.length === 1 ? `${files[0].name} - ID` : `${files.length} IDs` }); }
        catch (err) { if (err?.name !== "AbortError") toast("Could not open the share sheet. Download the files instead.", { tone: "error" }); }
      }
    });
  }

  // ───────── admin: hotel links ─────────
  const linkUrl = (token) => `${location.origin}/s/${token}`;
  const linkText = (l) => `IDs for check-in${l.label ? ` at ${l.label}` : ""}, from ${S.group?.name || l.groupName || "our group"}: ${linkUrl(l.token)} (this link ${expiresText(l.expiresMs)})`;

  function newLinkDialog() {
    const metas = selectedDocs();
    if (!metas.length) return;
    const names = metas.map((x) => memberFor(x.uid)?.name || x.name);
    const d = openDialog({
      title: "Hotel link",
      subtitle: `${ctx.plural(metas.length, "ID")}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`,
      size: "sm",
      body: `<form id="hl-form" novalidate>
          ${field("Hotel name (optional)", { id: "hl-label", name: "label", maxlength: 80 })}
          ${selectField("Link works for", { id: "hl-hours", name: "hours" }, HOURS.map(([h, t]) => `<option value="${h}" ${h === 24 ? "selected" : ""}>${t}</option>`).join(""))}
          <div class="notice">${icon("lock")}<span>Anyone who has this link can open these IDs without signing in, until it runs out. Send it only to the hotel, and switch it off once you have checked in.</span></div>
          <p class="form-error" id="hl-error" role="alert" hidden></p>
        </form>`,
      footer: `<span class="grow"></span><button type="button" class="btn text" data-close>Cancel</button>
        <button type="submit" form="hl-form" class="btn filled" id="hl-go">Create link</button>`,
    });
    const form = d.el.querySelector("#hl-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const go = d.el.querySelector("#hl-go");
      const err = d.el.querySelector("#hl-error");
      if (go.disabled) return;
      if (!S.online) { err.textContent = "Connect to the internet to create a link."; err.hidden = false; return; }
      go.disabled = true;
      err.hidden = true;
      const gid = I.gid;
      try {
        go.textContent = "Getting the IDs…";
        const files = [];
        for (const m of metas) files.push(await getShared(m));
        const label = form.elements.label.value.trim();
        const made = await createHotelLink(gid, { label, groupName: S.group.name, hours: Number(form.elements.hours.value), files, by: ctx.actor() },
          (done, total) => { go.textContent = `Preparing ${done} of ${total}…`; });
        d.close();
        I.selected.clear();
        changed();
        showLink({ token: made.token, label, expiresMs: made.expiresMs, files });
      } catch (e2) {
        console.error(e2);
        go.disabled = false;
        go.textContent = "Create link";
        err.textContent = e2?.message?.includes("no longer available") ? "One of those IDs was just removed by its owner. Close this and select again." : "Could not create the link. Check your connection and try again.";
        err.hidden = false;
      }
    });
  }

  function showLink(l) {
    const url = linkUrl(l.token);
    const d = openDialog({
      title: l.label || "Hotel link",
      subtitle: `${ctx.plural((l.files || []).length, "ID")} · ${expiresText(l.expiresMs)} (${exactTime(l.expiresMs)})`,
      size: "sm",
      body: `<div class="link-box"><span class="link-text">${esc(url)}</span>
          <button class="btn tonal sm" type="button" data-copy>${icon("copy")}Copy</button></div>
        <div class="share-row">
          ${navigator.share ? `<button type="button" class="btn outlined sm" data-via="native">${icon("share")}Share</button>` : ""}
          <button type="button" class="btn outlined sm" data-via="whatsapp">${icon("chat")}WhatsApp</button>
          <button type="button" class="btn outlined sm" data-via="email">${icon("mail")}Email</button>
        </div>
        <p class="fine">The hotel opens the link and downloads the IDs; no sign-in needed. People in it: ${(l.files || []).map((f) => esc(f.name)).join(", ")}.</p>`,
      footer: `<span class="grow"></span><button type="button" class="btn filled" data-close>Done</button>`,
    });
    d.el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-copy]")) return toast((await copyText(url)) ? "Link copied." : "Could not copy. Select the link and copy it manually.");
      const via = e.target.closest("[data-via]")?.dataset.via;
      if (!via) return;
      const text = linkText(l);
      if (via === "native") { try { await navigator.share({ title: "IDs for check-in", text: text.replace(`: ${url}`, ""), url }); } catch { /* closed */ } }
      else if (via === "whatsapp") ctx.openExternal(`https://wa.me/?text=${encodeURIComponent(text)}`);
      else ctx.openExternal(`mailto:?subject=${encodeURIComponent("IDs for check-in")}&body=${encodeURIComponent(text)}`);
    });
  }

  async function linkOff(token) {
    const l = I.links.find((x) => x.token === token);
    if (!l) return;
    if (!(await confirmDialog({ title: "Switch this link off?", message: "It will stop working straight away and the copies it holds will be deleted. Anything the hotel has already downloaded stays with them.", confirmLabel: "Switch off", danger: true }))) return;
    try {
      await revokeHotelLink(I.gid, l);
      toast("The link is switched off.");
    } catch (e) {
      console.error(e);
      toast("Could not switch it off. Check your connection and try again.", { tone: "error" });
    }
  }

  // ───────── what a hotel sees ─────────
  function viewShare(token) {
    const sh = I.share;
    if (sh.token !== token) {
      Object.assign(sh, { token, status: "loading", data: null, busy: "" });
      loadShare(token)
        .then((data) => { if (I.share.token === token) { sh.data = data; sh.status = data && data.expiresMs > Date.now() ? "ready" : "gone"; ctx.render(); } })
        .catch((e) => { console.error(e); if (I.share.token === token) { sh.status = "error"; ctx.render(); } });
    }
    const shell = (inner) => `${ctx.topbar()}<main class="join"><section class="join-card share-card">${inner}</section></main>`;
    if (sh.status === "loading") return shell(`<div class="center-state short"><div class="spinner" role="status" aria-label="Loading"></div></div>`);
    if (sh.status === "error") return shell(`<div class="join-head"><div class="state-icon">${icon("offline")}</div><h1>Could not load</h1><p class="muted">Check your connection and try again.</p></div>
      <button class="btn filled block" data-ida="share-retry">Try again</button>`);
    if (sh.status === "gone") return shell(`<div class="join-head"><div class="state-icon">${icon("linkOff")}</div><h1>This link no longer works</h1>
      <p class="muted">It has expired or was switched off. Please ask the guest for a new link.</p></div>`);
    const d = sh.data;
    return shell(`<div class="join-head"><div class="state-icon">${icon("badge")}</div>
        <h1>${esc(d.label || "IDs for check-in")}</h1>
        <p class="muted">From ${esc(d.groupName)}, shared by ${esc(d.by)}. ${ctx.plural(d.files.length, "ID")}.</p></div>
      <ul class="id-list">${d.files.map((f, i) => `<li class="id-row">
        ${fileIcon(f.type)}<span class="row-main"><span class="row-title">${esc(f.name)}</span><span class="row-meta">${esc(ID_TYPES[f.type].toUpperCase())} · ${formatSize(f.size)}</span></span>
        <button type="button" class="btn tonal sm" data-ida="share-get" data-i="${i}" ${sh.busy ? "disabled" : ""}>${icon("download")}Download</button>
      </li>`).join("")}</ul>
      ${d.files.length > 1 ? `<button type="button" class="btn filled block lg" data-ida="share-all" ${sh.busy ? "disabled" : ""}>${icon("download")}${sh.busy ? esc(sh.busy) : `Download all ${d.files.length}`}</button>` : ""}
      <p class="fine center">This link works until ${esc(exactTime(d.expiresMs))}. These are personal identity documents: please use them only for this check-in and delete them afterwards.</p>`);
  }
  async function shareDownload(indexes) {
    const sh = I.share;
    if (sh.status !== "ready" || sh.busy) return;
    try {
      let n = 0;
      for (const i of indexes) {
        const f = sh.data.files[i];
        sh.busy = indexes.length > 1 ? `Downloading ${++n} of ${indexes.length}…` : "Downloading…";
        ctx.render();
        const key = `s:${sh.token}:${f.uid}`;
        if (!I.files.has(key)) I.files.set(key, { ...f, bytes: await loadShareFile(sh.token, f) });
        download(I.files.get(key), niceName(f));
        if (indexes.length > 1) await new Promise((r) => setTimeout(r, 450));
      }
    } catch (e) {
      if (!e?.message?.includes("no longer available")) console.error(e); // a withdrawn ID is not a fault
      toast(e?.message?.includes("no longer available") ? "That ID has been withdrawn by its owner." : "Could not download. The link may have just expired.", { tone: "error", ms: 6000 });
    } finally {
      sh.busy = "";
      ctx.render();
    }
  }

  // ───────── buttons ─────────
  const ACT = {
    upload: () => upload(),
    "upload-share": () => upload({ shareWithOpenGroup: true }),
    "share-here": shareHere,
    "unshare-here": async () => {
      if (await confirmDialog({ title: "Stop sharing your ID?", message: "This group's admins will no longer be able to open it, and it will be removed from any hotel links they made. It stays on your profile.", confirmLabel: "Stop sharing", danger: true })) unshare(I.gid);
    },
    "remove-mine": removeMine,
    "view-mine": () => I.mine && openFiles([I.mine], true),
    "upload-for": (el) => uploadFor(el.dataset.mid),
    view: (el) => openFiles(I.groupIds.filter((x) => x.uid === el.dataset.uid)),
    "select-all": () => {
      const shared = sharedDocs();
      if (I.selected.size === shared.length) I.selected.clear(); else shared.forEach((x) => I.selected.add(x.uid));
      ctx.render();
    },
    "get-selected": () => openFiles(selectedDocs()),
    "new-link": newLinkDialog,
    "link-open": (el) => { const l = I.links.find((x) => x.token === el.dataset.token); if (l) showLink(l); },
    "link-off": (el) => linkOff(el.dataset.token),
    "link-toggle": (el) => { const t = el.dataset.token; if (I.openLinks.has(t)) I.openLinks.delete(t); else I.openLinks.add(t); ctx.render(); },
    "share-get": (el) => shareDownload([Number(el.dataset.i)]),
    "share-all": () => shareDownload(I.share.data.files.map((_, i) => i)),
    "share-retry": () => { I.share.token = ""; ctx.render(); },
  };
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-ida]");
    if (!el || el.disabled) return;
    ACT[el.dataset.ida]?.(el);
  });
  document.addEventListener("change", (e) => {
    const box = e.target.closest?.("[data-idsel]");
    if (!box) return;
    if (box.checked) I.selected.add(box.dataset.idsel); else I.selected.delete(box.dataset.idsel);
    ctx.render();
  });

  return {
    setUser, openGroup, closeGroup, tab, accountHtml, viewShare,
    /** Before this person leaves a group: take their ID back from it. */
    leaving: (gid) => unshare(gid, true),
    /** When an admin removes someone: delete that person's shared copy too. */
    removed: (gid, userId) => unshareIdFromGroup(gid, userId, false).catch(() => {}),
  };
}
