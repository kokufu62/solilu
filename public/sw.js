// CACHE_VERSION and APP_SHELL_URLS are injected dynamically by GET /sw.js (src/web/assets.ts).
const CACHE_VERSION = "__SOLILU_CACHE_VERSION__";
const APP_SHELL_CACHE = `${CACHE_VERSION}-shell`;
const PAGES_CACHE = `${CACHE_VERSION}-pages`;

const APP_SHELL_URLS = /* __SOLILU_APP_SHELL_URLS__ */ [];

// Paths and Accept headers that MUST NEVER be cached by the Service Worker (per SPEC.md)
const EXCLUDED_PATH_PREFIXES = [
  "/admin",
  "/api/",
  "/internal",
  "/.well-known",
  "/nodeinfo",
  "/users/",
  "/inbox",
  "/media/",
  "/follow/",
];

function isActivityPubRequest(request) {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  return (
    accept.includes("application/activity+json") ||
    accept.includes("application/ld+json") ||
    accept.includes("application/jrd+json")
  );
}

function isExcludedPath(pathname) {
  return EXCLUDED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL_URLS)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => !k.startsWith(CACHE_VERSION))
          .map((k) => caches.delete(k)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept or cache ActivityPub requests or authenticated admin/internal endpoints
  if (isActivityPubRequest(request) || isExcludedPath(url.pathname)) {
    return;
  }

  // Static app shell assets:
  // - Content-hashed URLs (?v=<sha256>) are immutable -> Cache-First for instant page transitions
  //   (only store in cache when server confirms `immutable` so mismatched ?v= never poisons cache)
  // - Bare URLs without ?v= -> Network-First with Cache Fallback
  if (
    url.pathname === "/styles.css" ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/")
  ) {
    if (url.searchParams.get("v")) {
      event.respondWith(
        caches.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            const cc = (response.headers.get("cache-control") || "").toLowerCase();
            if (response.ok && cc.includes("immutable")) {
              const copy = response.clone();
              event.waitUntil(
                caches
                  .open(APP_SHELL_CACHE)
                  .then((cache) => cache.put(request, copy))
                  .catch(() => {}),
              );
            }
            return response;
          });
        }),
      );
      return;
    }

    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              caches
                .open(APP_SHELL_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch(() => {}),
            );
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || Response.error())),
    );
    return;
  }

  // Public timeline & posts HTML: Network-First + Cache Fallback for offline reading
  // Never cache private / no-store responses (e.g. authenticated views containing followers-only posts)
  if (request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const cc = (response.headers.get("cache-control") || "").toLowerCase();
          const ct = (response.headers.get("content-type") || "").toLowerCase();
          if (
            response.ok &&
            ct.includes("text/html") &&
            !cc.includes("no-store") &&
            !cc.includes("private")
          ) {
            const copy = response.clone();
            event.waitUntil(
              caches
                .open(PAGES_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch(() => {}),
            );
          }
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((cached) => cached || caches.match("/"))
            .then((fallback) => fallback || Response.error()),
        ),
    );
  }
});
