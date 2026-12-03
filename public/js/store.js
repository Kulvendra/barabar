// All Firebase access for Barabar lives here: sign-in and the database.
// The rest of the app never touches the SDK.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut,
  signInWithPhoneNumber, RecaptchaVerifier, updateProfile, connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  doc, collection, onSnapshot, getDoc, getDocs, getDocFromServer, getDocsFromServer, waitForPendingWrites, setDoc, deleteDoc, writeBatch,
  Bytes, Timestamp, updateDoc, serverTimestamp, deleteField, arrayUnion, arrayRemove,
  query, where, orderBy, limit,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// Web config is public by design; access is controlled by firestore.rules.
const firebaseConfig = {
  projectId: "number-collector-4aa415",
  appId: "1:579739705927:web:b3154572b285cf709a8762",
  apiKey: "AIzaSyAyMPhyentUKY6KgzHzYy0scSDXiU4MOlo",
  // Sign-in runs on the app's own domain, so the Google window says "barabar.web.app".
  authDomain: "barabar.web.app",
  storageBucket: "number-collector-4aa415.firebasestorage.app",
  messagingSenderId: "579739705927",
};

// Local development only: `http://localhost:5055/?emu` talks to the Firebase emulators
// instead of the live project. It can never switch on for the real site.
// Adding `&phone` also tries out phone sign-in there.
const devFlag = (name) => location.hostname === "localhost" && (() => {
  try {
    if (new URLSearchParams(location.search).has(name)) sessionStorage.setItem(`barabar:${name}`, "1");
    return sessionStorage.getItem(`barabar:${name}`) === "1";
  } catch { return false; }
})();
const EMULATED = devFlag("emu");

/**
 * Barabar is email-only for now: people sign in with Google and are invited by email address.
 *
 * Everything for mobile numbers is built but dormant: sign-in with a one-time code sent by
 * SMS, and finding or inviting people by number. Firebase only sends those texts for projects
 * on its paid (Blaze) plan. To turn it all on: upgrade the project to Blaze, enable the Phone
 * provider in Firebase console → Authentication → Sign-in method, then set LIVE_PHONE_LOGIN
 * to true.
 */
const LIVE_PHONE_LOGIN = false;
export const PHONE_LOGIN = LIVE_PHONE_LOGIN || (EMULATED && devFlag("phone"));

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
if (EMULATED) {
  db = getFirestore(app);
  connectFirestoreEmulator(db, "localhost", 8765);
  connectAuthEmulator(auth, "http://localhost:9199", { disableWarnings: true });
  auth.settings.appVerificationDisabledForTesting = true; // no reCAPTCHA against the emulator
  window.__barabarTestSignIn = (p) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
    sub: p.sub, email: p.email, email_verified: true, name: p.name, picture: p.picture || "",
  })));
} else {
  try {
    // Offline-first: data is cached on the device and edits made offline sync when back online.
    db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch {
    db = getFirestore(app); // e.g. private browsing without storage
  }
}

// ─────────────────────────── sign-in ───────────────────────────

const toUser = (u) => (u ? {
  uid: u.uid,
  name: u.displayName || "",
  // Someone who signed in with a phone code has no name yet; the app asks for one.
  needsName: !u.displayName,
  email: u.email && u.emailVerified ? u.email.toLowerCase() : "",
  phone: u.phoneNumber || "",
  photo: u.photoURL || "",
} : null);

const userListeners = new Set();
/** Calls back with the signed-in person, or null. Fires once on load and on every change. */
export function onUser(cb) {
  userListeners.add(cb);
  return onAuthStateChanged(auth, (u) => cb(toUser(u)));
}

/** Set the name shown to other people. Used after a first sign-in by phone. */
export async function setMyName(name) {
  await updateProfile(auth.currentUser, { displayName: name });
  userListeners.forEach((cb) => cb(toUser(auth.currentUser)));
}

// ─────────────────────────── phone sign-in ───────────────────────────

let recaptcha = null;
/**
 * Text a one-time code to `phone` (in +91… form). Resolves to an object whose
 * `confirm(code)` finishes the sign-in. Google's invisible reCAPTCHA guards the request.
 */
export async function sendOtp(phone) {
  let host = document.getElementById("recaptcha-host");
  if (!host) {
    host = document.createElement("div");
    host.id = "recaptcha-host";
    document.body.append(host);
  }
  if (!recaptcha) recaptcha = new RecaptchaVerifier(auth, host, { size: "invisible" });
  try {
    return await signInWithPhoneNumber(auth, phone, recaptcha);
  } catch (e) {
    try { recaptcha.clear(); } catch { /* already gone */ }
    recaptcha = null;
    host.replaceChildren();
    throw e;
  }
}

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  await signInWithPopup(auth, provider);
}

export const signOutUser = () => signOut(auth);
/** Test sign-in by phone without Google or SMS. Only exists against the local emulators. */
if (EMULATED) window.__barabarOtp = { sendOtp };
const uid = () => auth.currentUser?.uid || "";

// ─────────────────────────── ids ───────────────────────────

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Unguessable ID. 22 characters from 62 symbols is about 131 bits. */
export function newId(length = 22) {
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const b of bytes) {
      const v = b & 63;
      if (v < 62) out += ALPHABET[v];
      if (out.length === length) break;
    }
  }
  return out;
}

export const isGroupId = (s) => /^[A-Za-z0-9]{20,40}$/.test(s || "");

const groupRef = (gid) => doc(db, "groups", gid);
const recordsRef = (gid) => collection(db, "groups", gid, "records");
const activityRef = (gid) => collection(db, "groups", gid, "activity");

function addActivity(batch, gid, { by, type, title = "", amount = null, extra = "" }) {
  batch.set(doc(activityRef(gid)), {
    at: serverTimestamp(),
    by: String(by || "Someone").slice(0, 60),
    uid: uid(),
    type,
    title: String(title).slice(0, 200),
    amount,
    extra: String(extra).slice(0, 200),
  });
}

// Writes resolve only once the server confirms them. Offline, they are queued and applied
// to the local cache at once, so callers must not wait on these promises before updating the UI.

const selfMember = (user, order) => ({ name: user.name.slice(0, 40), order, uid: user.uid, photo: user.photo || "" });

/**
 * Create a group. The creator is its admin. `people` are the others to start with:
 *   { name, uid, photo }  someone already on Barabar: they get access at once;
 *   { name, invite }      someone who is not: their name is reserved and the hash of their
 *                         email is remembered, so they can join when they sign in with it.
 */
export function createGroup({ name, user, people = [] }) {
  const gid = newId(22);
  const members = { [newId(10)]: selfMember(user, 0) };
  const uids = [user.uid];
  const invited = [];
  people.forEach((p, i) => {
    const entry = { name: String(p.name || "Member").slice(0, 40), order: i + 1 };
    if (p.uid && !uids.includes(p.uid)) {
      uids.push(p.uid);
      entry.uid = p.uid;
      entry.photo = p.photo || "";
    } else if (p.invite) {
      entry.invite = p.invite;
      if (!invited.includes(p.invite)) invited.push(p.invite);
    }
    members[newId(10)] = entry;
  });
  const batch = writeBatch(db);
  batch.set(groupRef(gid), {
    name, members, uids, admins: [user.uid], invited, open: true, simplify: true, createdBy: user.uid,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  addActivity(batch, gid, { by: user.name, type: "group_created", title: name });
  return { gid, done: batch.commit() };
}

/**
 * Join a group through its link. `claimId` is the member entry this person already has
 * (someone added their name earlier); without it they are added as a new member.
 */
export function joinGroup(gid, { user, claimId, order, keys = [], legacy = false }) {
  const id = claimId || newId(10);
  const batch = writeBatch(db);
  const patch = {
    uids: arrayUnion(user.uid),
    [`members.${id}`]: selfMember(user, order),
    updatedAt: serverTimestamp(),
  };
  if (keys.length) patch.invited = arrayRemove(...keys); // the invitation has been used
  if (legacy) {
    // A group made before sign-in existed: whoever claims it first runs it.
    patch.open = true;
    patch.admins = [user.uid];
  }
  batch.update(groupRef(gid), patch);
  addActivity(batch, gid, { by: user.name, type: "member_joined", title: user.name });
  return { id, done: batch.commit() };
}

export function updateGroup(gid, patch, activity) {
  const batch = writeBatch(db);
  batch.update(groupRef(gid), { ...patch, updatedAt: serverTimestamp() });
  if (activity) addActivity(batch, gid, activity);
  return batch.commit();
}

export function addMember(gid, name, order, by) {
  const id = newId(10);
  const done = updateGroup(gid, { [`members.${id}`]: { name, order } }, { by, type: "member_added", title: name });
  return { id, done };
}

/** Add someone who is already on Barabar. They see the group in their list straight away. */
export function addExistingUser(gid, { person, memberId, order, key, by }) {
  const id = memberId || newId(10);
  const patch = {
    uids: arrayUnion(person.uid),
    [`members.${id}`]: { name: String(person.name || "Member").slice(0, 40), order, uid: person.uid, photo: person.photo || "" },
  };
  if (key) patch.invited = arrayRemove(key);
  return updateGroup(gid, patch, { by, type: "member_added", title: person.name });
}

/**
 * Invite someone who is not on Barabar yet. Their name goes into the group now, and the
 * hash of their email or number is remembered so they can join when they sign in with it.
 */
export function invitePerson(gid, { name, key, order, by }) {
  const id = newId(10);
  const done = updateGroup(gid, { [`members.${id}`]: { name, order, invite: key }, invited: arrayUnion(key) },
    { by, type: "member_invited", title: name });
  return { id, done };
}

export function renameMember(gid, id, name, oldName, by) {
  return updateGroup(gid, { [`members.${id}.name`]: name }, { by, type: "member_renamed", title: name, extra: oldName });
}

/** Remove a member who has no expenses. If they had joined with an account, it loses access too. */
export function removeMember(gid, member, by, admins = null) {
  const patch = { [`members.${member.id}`]: deleteField() };
  if (admins) patch.admins = admins; // the complete admin list afterwards
  if (member.uid) patch.uids = arrayRemove(member.uid);
  if (member.invite) patch.invited = arrayRemove(member.invite);
  return updateGroup(gid, patch, { by, type: "member_removed", title: member.name });
}

/**
 * Leave a group. The person's name stays (their expenses still refer to it) but their
 * account is detached and can no longer open the group.
 */
export function leaveGroup(gid, member, by, admins = null) {
  const batch = writeBatch(db);
  batch.update(groupRef(gid), {
    ...(admins ? { admins } : {}), // only sent when an admin leaves: the list without them
    uids: arrayRemove(member.uid),
    [`members.${member.id}.uid`]: deleteField(),
    [`members.${member.id}.photo`]: deleteField(),
    updatedAt: serverTimestamp(),
  });
  addActivity(batch, gid, { by, type: "member_left", title: member.name });
  return batch.commit();
}

/** Make a member an admin or an ordinary member again. `admins` is the complete new list. */
export function setAdmins(gid, admins, { by, type, name }) {
  return updateGroup(gid, { admins }, { by, type, title: name });
}

/**
 * Take away someone's access but keep their name, because expenses still refer to it.
 * `admins` is the complete admin list afterwards.
 */
export function revokeAccess(gid, member, admins, by) {
  return updateGroup(gid, {
    admins,
    uids: arrayRemove(member.uid),
    [`members.${member.id}.uid`]: deleteField(),
    [`members.${member.id}.photo`]: deleteField(),
  }, { by, type: "member_removed", title: member.name });
}

/** Delete a group and everything in it, for everyone. Admins only; needs a connection. */
export async function deleteGroup(gid) {
  // Shared IDs and hotel links first: they hold people's documents.
  const links = await getDocs(collection(db, "groups", gid, "hotelLinks"));
  for (const l of links.docs) await revokeHotelLink(gid, { token: l.id, ...l.data() }).catch(() => {});
  const shared = await getDocs(collection(db, "groups", gid, "ids"));
  for (const d of shared.docs) {
    await deleteChunks(collection(db, "groups", gid, "ids", d.id, "chunks"), d.data().chunks);
    await deleteDoc(d.ref).catch(() => {});
  }
  for (const ref of [recordsRef(gid), activityRef(gid)]) {
    const snap = await getDocs(ref);
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  const batch = writeBatch(db);
  batch.delete(groupRef(gid));
  await batch.commit();
}

/**
 * Create or replace an expense or settlement. `record.id` is set for edits and restores.
 * A new entry is stamped with the account adding it; that never changes afterwards.
 */
export function saveRecord(gid, record, { by, activityType, activityTitle }) {
  const { id, ...data } = record;
  if (!id) data.createdBy = uid();
  const ref = id ? doc(recordsRef(gid), id) : doc(recordsRef(gid));
  const batch = writeBatch(db);
  batch.set(ref, { ...data, updatedAt: serverTimestamp(), createdAt: data.createdAt || serverTimestamp() });
  addActivity(batch, gid, { by, type: activityType, title: activityTitle ?? data.title, amount: data.amount });
  return { id: ref.id, done: batch.commit() };
}

export function deleteRecord(gid, record, { by, activityType, activityTitle }) {
  const batch = writeBatch(db);
  batch.delete(doc(recordsRef(gid), record.id));
  addActivity(batch, gid, { by, type: activityType, title: activityTitle ?? record.title, amount: record.amount });
  return batch.commit();
}

/**
 * Sync now: send anything still waiting on this device, then fetch the group, its entries
 * and its history fresh from the server. The live listeners pick the results up by
 * themselves. Rejects when there is no connection.
 */
export async function syncGroup(gid) {
  await waitForPendingWrites(db);
  await Promise.all([
    getDocFromServer(groupRef(gid)),
    getDocsFromServer(recordsRef(gid)),
    getDocsFromServer(query(activityRef(gid), orderBy("at", "desc"), limit(200))),
  ]);
}

// ─────────────────────────── finding people ───────────────────────────

/**
 * The key under which an email address or phone number is stored: a SHA-256 hash, so the
 * address itself is never written to the database. firestore.rules computes the same value.
 * `kind` is "email" (lower-case address) or "tel" (number in +91… form).
 */
export async function idKey(kind, value) {
  const bytes = new TextEncoder().encode(`${kind}:${value}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The keys for the signed-in person's own verified email and phone. */
export async function myKeys(user) {
  const keys = [];
  if (user?.email) keys.push(await idKey("email", user.email));
  if (user?.phone) keys.push(await idKey("tel", user.phone));
  return keys;
}

// ── suggestions as you type ──
// Each person has an entry in `people` holding their name, photo and a list of search
// tokens: hashes of the first few letters of each word of their name and of the part of
// their email before the "@". Typing "sne" or "memoryl" produces one of those hashes, so
// matching people can be found without anyone's email address being stored or shown.
const searchToken = async (text) => (await idKey("s", text)).slice(0, 20);
const firstWord = (text) => String(text || "").trim().toLowerCase().split("@")[0].split(/\s+/)[0] || "";

async function searchTokens(user) {
  const parts = new Set();
  for (const w of user.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    for (let i = 3; i <= Math.min(w.length, 15); i++) parts.add(w.slice(0, i));
  }
  if (user.email) {
    const local = user.email.split("@")[0];
    for (let i = 3; i <= Math.min(local.length, 24); i++) parts.add(local.slice(0, i));
  }
  return Promise.all([...parts].slice(0, 80).map(searchToken));
}

/** Publish this person's name and photo so friends can find them and confirm an address. */
export async function publishSelf(user, keys) {
  if (!user?.name) return;
  const profile = { name: user.name.slice(0, 60), photo: user.photo || "", updatedAt: serverTimestamp() };
  await Promise.all([
    ...keys.map((key) => setDoc(doc(db, "directory", key), { uid: user.uid, ...profile })),
    setDoc(doc(db, "people", user.uid), { ...profile, search: await searchTokens(user) }),
  ]);
}

/** People on Barabar whose name or email starts with what was typed (three letters or more). */
export async function searchPeople(text) {
  const q = firstWord(text);
  if (q.length < 3) return [];
  const snap = await getDocs(query(collection(db, "people"), where("search", "array-contains", await searchToken(q.slice(0, 24))), limit(6)));
  return snap.docs.map((d) => ({ uid: d.id, name: d.data().name || "Member", photo: d.data().photo || "" }));
}

/** Who (if anyone) is on Barabar under this exact email or number. Null when nobody is. */
export async function lookupPerson(key) {
  const snap = await getDoc(doc(db, "directory", key));
  return snap.exists() ? snap.data() : null;
}

/** Groups this person has been invited to and has not joined yet, kept up to date. */
export function watchInvitations(userId, keys, onGroups, onError) {
  const found = new Map(); // key -> groups
  const emit = () => {
    const byId = new Map();
    for (const list of found.values()) for (const g of list) byId.set(g.id, g);
    onGroups([...byId.values()].filter((g) => !(g.uids || []).includes(userId)));
  };
  const stops = keys.map((key) => onSnapshot(
    query(collection(db, "groups"), where("invited", "array-contains", key)),
    (snap) => { found.set(key, snap.docs.map((d) => ({ id: d.id, ...d.data(opts) }))); emit(); },
    onError,
  ));
  return () => stops.forEach((stop) => stop());
}

// ─────────────────────────── live data ───────────────────────────

const millis = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : null);
const opts = { serverTimestamps: "estimate" };

/** Every group this account belongs to, kept up to date. */
export function watchMyGroups(userId, onGroups, onError) {
  return onSnapshot(query(collection(db, "groups"), where("uids", "array-contains", userId)), (snap) => {
    onGroups(snap.docs.map((d) => {
      const data = d.data(opts);
      return { id: d.id, ...data, updatedMs: millis(data.updatedAt) ?? Date.now() };
    }));
  }, onError);
}

/**
 * One group's own document: name, members, who has access.
 * Calls back with the group, `null` when it does not exist, or `undefined` when offline
 * and not cached (which is not proof that it does not exist).
 */
export function watchGroup(gid, onGroup, onError) {
  return onSnapshot(groupRef(gid), { includeMetadataChanges: true }, (snap) => {
    if (!snap.exists() && snap.metadata.fromCache) return onGroup(undefined, {});
    // `pending` is true while a change made on this device has not reached the server yet.
    onGroup(snap.exists() ? { id: snap.id, ...snap.data(opts) } : null, { pending: snap.metadata.hasPendingWrites });
  }, onError);
}

/** A group's expenses, payments and history. Only members are allowed to listen. */
export function watchGroupData(gid, { onRecords, onActivity, onError }) {
  const stops = [
    onSnapshot(recordsRef(gid), (snap) => {
      onRecords(snap.docs.map((d) => {
        const data = d.data(opts);
        return { id: d.id, ...data, createdMs: millis(data.createdAt) ?? Date.now() };
      }));
    }, onError),
    onSnapshot(query(activityRef(gid), orderBy("at", "desc"), limit(200)), (snap) => {
      onActivity(snap.docs.map((d) => {
        const data = d.data(opts);
        return { id: d.id, ...data, atMs: millis(data.at) ?? Date.now() };
      }));
    }, onError),
  ];
  return () => stops.forEach((stop) => stop());
}

// ─────────────────────────── ID documents ───────────────────────────
// People keep one ID document (for hotel check-ins) on their profile. It is private until
// they share it with a group, which puts a copy where that group's admins can read it.
// An admin can then make a time-limited link for a hotel, which holds its own copies.
//
// Files are stored in the database itself, cut into pieces, because Firebase's file
// storage needs the paid plan. Each piece stays under Firestore's 1 MB document limit.

export const ID_MAX_BYTES = 5 * 1024 * 1024;
export const ID_TYPES = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const CHUNK_BYTES = 700_000;
const pad = (i) => String(i).padStart(3, "0");
const chunkCount = (size) => Math.max(1, Math.ceil(size / CHUNK_BYTES));

async function writeChunks(col, bytes, { prefix = "", extra = {} } = {}) {
  const n = chunkCount(bytes.length);
  for (let i = 0; i < n; i++) {
    await setDoc(doc(col, prefix + pad(i)), { ...extra, data: Bytes.fromUint8Array(bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)) });
  }
  return n;
}
async function readChunks(col, n, prefix = "") {
  const parts = await Promise.all(Array.from({ length: n }, (_, i) => getDoc(doc(col, prefix + pad(i)))));
  if (parts.some((p) => !p.exists())) throw new Error("This document is no longer available.");
  const arrays = parts.map((p) => p.data().data.toUint8Array());
  const out = new Uint8Array(arrays.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
}
async function deleteChunks(col, n = 10, prefix = "") {
  await Promise.all(Array.from({ length: n }, (_, i) => deleteDoc(doc(col, prefix + pad(i))).catch(() => {})));
}

/**
 * The super user, known only by the hash of their email address (firestore.rules holds the
 * same hash and is what actually enforces it). In any group they belong to they have an
 * admin's powers, and they can upload an ID on behalf of someone else.
 */
export const SUPER_KEY = "18ca9a081f275fe143fd5928cf1059de30cd0cf9ba7975fe3348bbc258d47249";

const myIdRef = (userId) => doc(db, "ids", userId);
const groupIdRef = (gid, userId) => doc(db, "groups", gid, "ids", userId);
const metaOf = (m) => ({ fileName: m.fileName, type: m.type, size: m.size, chunks: m.chunks });

/** This person's own ID document: its details, or null when they have not uploaded one. */
export function watchMyId(userId, onMeta, onError) {
  return onSnapshot(myIdRef(userId), (snap) => onMeta(snap.exists() ? snap.data(opts) : null), onError);
}

/** Save (or replace) the ID on the profile. `bytes` is the whole file. Returns its details. */
export async function saveMyId(userId, { fileName, type, bytes }, previous = null, by = "") {
  const col = collection(db, "ids", userId, "chunks");
  const chunks = await writeChunks(col, bytes);
  if (previous && previous.chunks > chunks) {
    await Promise.all(Array.from({ length: previous.chunks - chunks }, (_, k) => deleteDoc(doc(col, pad(chunks + k))).catch(() => {})));
  }
  const meta = { fileName: String(fileName).slice(0, 120), type, size: bytes.length, chunks };
  // `by` is set only when the super user uploads for someone else, so the owner can see who did.
  await setDoc(myIdRef(userId), { ...meta, sharedWith: previous?.sharedWith || [], updatedAt: serverTimestamp(), ...(by ? { by: String(by).slice(0, 60) } : {}) });
  return meta;
}
/** Someone else's profile ID details (super user only), or null when they have none. */
export async function loadIdMeta(userId) {
  const snap = await getDocFromServer(myIdRef(userId));
  return snap.exists() && snap.data().fileName ? snap.data() : null;
}
export const loadMyId = (userId, meta) => readChunks(collection(db, "ids", userId, "chunks"), meta.chunks);
export async function removeMyId(userId, meta) {
  await deleteChunks(collection(db, "ids", userId, "chunks"), meta.chunks);
  await deleteDoc(myIdRef(userId));
}

/**
 * Put a copy of this person's ID where the admins of one group can read it. `profile` is
 * false for a name that has no account (and so no profile): the copy lives only in the group.
 */
export async function shareIdWithGroup(gid, userId, name, meta, bytes, { profile = true } = {}) {
  const before = await getDoc(groupIdRef(gid, userId)).catch(() => null);
  const col = collection(db, "groups", gid, "ids", userId, "chunks");
  const chunks = await writeChunks(col, bytes);
  const old = before?.exists() ? before.data() : null;
  if (old && old.chunks > chunks) {
    await Promise.all(Array.from({ length: old.chunks - chunks }, (_, k) => deleteDoc(doc(col, pad(chunks + k))).catch(() => {})));
  }
  await setDoc(groupIdRef(gid, userId), { uid: userId, name: String(name).slice(0, 60), ...metaOf({ ...meta, chunks }), links: old?.links || [], sharedAt: serverTimestamp() });
  if (profile) await setDoc(myIdRef(userId), { sharedWith: arrayUnion(gid) }, { merge: true }).catch(() => {});
}

/**
 * Take this person's ID back from a group. Also removes it from any hotel links that were
 * made from it, so withdrawing really withdraws. `byOwner` is false when an admin does it.
 */
export async function unshareIdFromGroup(gid, userId, byOwner = true) {
  const snap = await getDoc(groupIdRef(gid, userId)).catch(() => null);
  if (snap?.exists()) {
    const d = snap.data();
    for (const token of d.links || []) await deleteChunks(collection(db, "shares", token, "chunks"), 10, `${userId}_`);
    await deleteChunks(collection(db, "groups", gid, "ids", userId, "chunks"), d.chunks);
    await deleteDoc(groupIdRef(gid, userId));
  }
  if (byOwner) await setDoc(myIdRef(userId), { sharedWith: arrayRemove(gid) }, { merge: true }).catch(() => {});
}

/** Who in a group has shared an ID (details only; the files are read separately, by admins). */
export function watchGroupIds(gid, onList, onError) {
  return onSnapshot(collection(db, "groups", gid, "ids"), (snap) => onList(snap.docs.map((d) => ({ ...d.data(opts), uid: d.id }))), onError);
}
export const loadGroupId = (gid, meta) => readChunks(collection(db, "groups", gid, "ids", meta.uid, "chunks"), meta.chunks);

/** The hotel links made for a group. Admins only. */
export function watchHotelLinks(gid, onList, onError) {
  return onSnapshot(collection(db, "groups", gid, "hotelLinks"), (snap) => onList(snap.docs.map((d) => {
    const data = d.data(opts);
    return { token: d.id, ...data, expiresMs: millis(data.expiresAt) ?? 0, createdMs: millis(data.createdAt) ?? Date.now() };
  })), onError);
}

/**
 * Make a link a hotel can open without signing in. It carries its own copies of the chosen
 * documents and stops working at `hours` from now. `files` is [{ uid, name, fileName, type, size, bytes }].
 */
export async function createHotelLink(gid, { label, groupName, hours, files, by }, onProgress = () => {}) {
  const token = newId(32);
  const expiresAt = Timestamp.fromMillis(Date.now() + hours * 3_600_000);
  const list = files.map((f) => ({ uid: f.uid, name: String(f.name).slice(0, 60), fileName: f.fileName, type: f.type, size: f.size, chunks: chunkCount(f.bytes.length) }));
  await setDoc(doc(db, "shares", token), {
    gid, createdBy: uid(), by: String(by).slice(0, 60), label: String(label || "").slice(0, 80), groupName: String(groupName).slice(0, 80),
    expiresAt, createdAt: serverTimestamp(), files: list,
  });
  try {
    let done = 0;
    for (const f of files) {
      await writeChunks(collection(db, "shares", token, "chunks"), f.bytes, { prefix: `${f.uid}_`, extra: { uid: f.uid } });
      onProgress(++done, files.length);
    }
    await setDoc(doc(db, "groups", gid, "hotelLinks", token), {
      label: String(label || "").slice(0, 80), by: String(by).slice(0, 60), expiresAt, createdAt: serverTimestamp(),
      files: list.map((f) => ({ uid: f.uid, name: f.name, chunks: f.chunks })),
    });
    // Remember on each person's shared copy which links hold it, so they can pull it back.
    await Promise.all(files.map((f) => updateDoc(groupIdRef(gid, f.uid), { links: arrayUnion(token) }).catch(() => {})));
  } catch (e) {
    await revokeHotelLink(gid, { token, files: list }).catch(() => {});
    throw e;
  }
  return { token, expiresMs: expiresAt.toMillis() };
}

/** Switch a hotel link off and delete the copies it holds. */
export async function revokeHotelLink(gid, link) {
  const col = collection(db, "shares", link.token, "chunks");
  for (const f of link.files || []) await deleteChunks(col, f.chunks || 10, `${f.uid}_`);
  await deleteDoc(doc(db, "shares", link.token)).catch(() => {});
  await deleteDoc(doc(db, "groups", gid, "hotelLinks", link.token)).catch(() => {});
}

/** What a hotel sees: the link's details, or null when it has expired or been switched off. */
export async function loadShare(token) {
  try {
    const snap = await getDocFromServer(doc(db, "shares", token));
    if (!snap.exists()) return null;
    const d = snap.data();
    return { ...d, expiresMs: millis(d.expiresAt) ?? 0 };
  } catch (e) {
    if (e?.code === "permission-denied") return null; // expired
    throw e;
  }
}
export const loadShareFile = (token, f) => readChunks(collection(db, "shares", token, "chunks"), f.chunks, `${f.uid}_`);
