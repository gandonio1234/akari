const CACHE_NAME = "akari-web-shell-v6.1.7";
const SHELL_ASSETS = [
  "/app/",
  "/app/index.html",
  "/app/manifest.webmanifest",
  "/app/akari_core.wasm",
  "/app/akari-icon.svg",
  "/avatars/icon-classic.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL_ASSETS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.headers.has("range")) return;
  const url = new URL(req.url);

  // Never intercept cross-origin video streams, APIs, or Firebase Auth/Firestore.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/version.json") return;

  if (
    url.pathname.startsWith("/app/") ||
    url.pathname.startsWith("/avatars/") ||
    url.pathname.startsWith("/icons/")
  ) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.status === 200 && resp.type === "basic") {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() =>
          caches
            .match(req)
            .then(
              (hit) =>
                hit ||
                (req.mode === "navigate"
                  ? caches.match("/app/index.html").then((idx) => idx || Response.error())
                  : Response.error())
            )
        )
    );
  }
});
