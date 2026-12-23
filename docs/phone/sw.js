// Keeps the phone page's own files on the phone so it opens without a
// connection (it then shows the last copy it fetched). Only this page's files
// are cached: never the relay's answers, which stay encrypted in the page's
// own storage. Bump VERSION when the list changes.
const VERSION = "hireling-phone-v2";
const SHELL = [
  "./",
  "index.html",
  "app.js",
  "config.js",
  "example.json",
  "style.css",
  "manifest.webmanifest",
  "icon-192.png",
  "logo.svg",
  "icon-512.png",
  "apple-touch-icon.png",
  "../fonts/fonts.css",
  "../fonts/atkinson-hyperlegible-latin-7cd82a.woff2",
  "../fonts/atkinson-hyperlegible-latin-fd943e.woff2",
  "../fonts/jetbrains-mono-latin-480c06.woff2",
];
const shellUrls = new Set(SHELL.map((p) => new URL(p, self.location.href).href));

self.addEventListener("install", (ev) => {
  ev.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("hireling-phone-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The network first (so an update shows up straight away), the cached copy
// when it's slow or offline.
async function fromNetworkOrCache(req, cacheKey) {
  const cache = await caches.open(VERSION);
  const network = fetch(req).then((res) => {
    if (res.ok) cache.put(cacheKey, res.clone());
    return res;
  });
  network.catch(() => {});
  const slow = new Promise((r) => setTimeout(r, 4000, null));
  try {
    const res = await Promise.race([network, slow]);
    if (res) return res;
  } catch (_) {}
  const hit = await cache.match(cacheKey);
  return hit || network;
}

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // the relay, links: straight to the network
  const scope = new URL("./", self.location.href).href;
  if (req.mode === "navigate" && url.href.startsWith(scope)) {
    // Any ?query on the page itself is served from the cached page.
    ev.respondWith(fromNetworkOrCache(req, scope));
    return;
  }
  const bare = url.origin + url.pathname;
  if (shellUrls.has(bare)) ev.respondWith(fromNetworkOrCache(req, bare));
});
