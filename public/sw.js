// Barabar service worker: lets the app open without a connection.
// Data itself is cached by Firestore; this only caches the app's own files.
const CACHE = "barabar-shell-v12";
const SHELL = [
  "/", "/css/app.css", "/js/app.js", "/js/store.js", "/js/money.js", "/js/ui.js", "/js/export.js", "/js/categorize.js", "/js/ids.js",
  "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png", "/fonts/material-symbols-rounded-5.woff2",
];
const SDK = "https://www.gstatic.com/firebasejs/";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, fallbackKey) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(fallbackKey || request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(fallbackKey || request);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Versioned Firebase SDK files never change, so serve them from cache.
  if (request.url.startsWith(SDK)) return event.respondWith(cacheFirst(request));
  if (url.origin !== self.location.origin) return;
  // Firebase's own pages (the Google sign-in helper lives under /__/auth/) must come straight
  // from the network. Answering them with the app shell breaks sign-in.
  if (url.pathname.startsWith("/__/")) return;

  // Every page is the same app shell; always try the network first so updates arrive at once.
  if (request.mode === "navigate") return event.respondWith(networkFirst(new Request("/"), "/"));
  event.respondWith(networkFirst(request));
});
