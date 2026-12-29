// Vorteo push + atomic app-shell worker.
// Shows Web Push notifications, routes taps into the app, and caches a verified published
// PWA app shell atomically with its referenced `/_expo/static/` scripts and stylesheets so
// Android PWA resumes paint immediately even after Chrome evicts the background tab.
// Its file name carries the first 16 hex characters of the SHA-256 of these bytes, because a
// published interface never changes the bytes behind a URL. After any edit, rename the file and
// update WEB_PUSH_WORKER_URL in packages/app/src/web-push/browser.ts; a test checks they agree.

const FALLBACK = { title: "Vorteo", body: "A thread has a question for you.", data: {} };
const SHELL_CACHE_NAME = "vorteo-app-shell-v2";
const STATIC_ASSET_CACHE_NAME = "vorteo-static-assets-v2";
const ACTIVE_CACHES = new Set([SHELL_CACHE_NAME, STATIC_ASSET_CACHE_NAME]);
const STATIC_ASSET_PREFIX = "/_expo/static/";
const SHELL_CACHE_PATH = "/";
const BYPASS_PREFIXES = ["/api/", "/ws", "/rpc", "/health", "/__", "/live-dev", "/preview"];
const DEFAULT_HTML_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const MAX_STATIC_ASSET_CACHE_ENTRIES = 250;
const STALE_ASSET_RECOVERY_COOLDOWN_MS = 30_000;

let bypassShellOnce = false;
const lastStaleRecoveryByUrl = new Map();

function readMessage(event) {
  try {
    const message = event.data ? event.data.json() : null;
    return message && typeof message.title === "string" ? message : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

function isLocalDevHostname(hostname) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".localhost")
  );
}

function hasLiveDevMarker(html) {
  return (
    /<details\b[^>]*\bid=(["'])vorteo-live-dev-marker\1/i.test(html) ||
    /<meta\b[^>]*\bname=(["'])vorteo-live-revision\1/i.test(html)
  );
}

function normalizeStaticAssetPath(rawValue) {
  if (!rawValue) return null;
  try {
    const resolved = new URL(rawValue, self.location.origin);
    if (resolved.origin !== self.location.origin) return null;
    if (!resolved.pathname.startsWith(STATIC_ASSET_PREFIX)) return null;
    return resolved.pathname;
  } catch {
    return null;
  }
}

function extractShellStaticAssets(html) {
  const assets = new Set();
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const src = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(match[1])?.[2];
    const assetPath = normalizeStaticAssetPath(src);
    if (assetPath) assets.add(assetPath);
  }
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    const rel = /\brel\s*=\s*(["'])(.*?)\1/i.exec(attrs)?.[2]?.toLowerCase() ?? "";
    if (!rel.includes("stylesheet") && !rel.includes("modulepreload")) continue;
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(attrs)?.[2];
    const assetPath = normalizeStaticAssetPath(href);
    if (assetPath) assets.add(assetPath);
  }
  return [...assets];
}

function hasPublishedScriptAsset(assetPaths) {
  return assetPaths.some(
    (pathname) => pathname.startsWith("/_expo/static/js/") || /\.m?js$/i.test(pathname),
  );
}

function isRedirectResponse(response) {
  return (
    response.type === "opaqueredirect" ||
    response.redirected === true ||
    (response.status >= 300 && response.status < 400)
  );
}

function isValidStaticAssetResponse(pathname, response) {
  if (!response || !response.ok || response.type !== "basic" || response.redirected) return false;
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType || contentType.includes("text/html")) return false;
  if (pathname.startsWith("/_expo/static/js/") || /\.m?js$/i.test(pathname)) {
    return contentType.includes("javascript") || contentType.includes("ecmascript");
  }
  if (pathname.startsWith("/_expo/static/css/") || /\.css$/i.test(pathname)) {
    return contentType.includes("text/css");
  }
  return true;
}

function shellCacheUrl() {
  return new URL(SHELL_CACHE_PATH, self.location.origin).href;
}

function assetCacheUrl(pathname) {
  return new URL(pathname, self.location.origin).href;
}

function isShellNavigablePath(pathname) {
  if (BYPASS_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  if (pathname.startsWith(STATIC_ASSET_PREFIX) || pathname.startsWith("/push-worker-"))
    return false;
  const lastSegment = pathname.split("/").pop() ?? "";
  return !/\.[a-z0-9]{1,8}$/i.test(lastSegment);
}

async function clearCachedShell() {
  const shellCache = await caches.open(SHELL_CACHE_NAME);
  await shellCache.delete(shellCacheUrl());
}

async function trimStaticAssetCacheIfOversized(assetCache, protectedPaths) {
  const keys = await assetCache.keys();
  if (keys.length <= MAX_STATIC_ASSET_CACHE_ENTRIES) return;
  const protectedUrls = new Set([...protectedPaths].map((pathname) => assetCacheUrl(pathname)));
  let remainingToDelete = keys.length - MAX_STATIC_ASSET_CACHE_ENTRIES;
  const deletions = [];
  for (const request of keys) {
    if (remainingToDelete <= 0) break;
    if (protectedUrls.has(request.url)) continue;
    deletions.push(assetCache.delete(request));
    remainingToDelete -= 1;
  }
  await Promise.all(deletions);
}

async function fetchMissingStaticAssets(assetCache, assetPaths) {
  const fetched = [];
  for (const pathname of assetPaths) {
    const url = assetCacheUrl(pathname);
    const existing = await assetCache.match(url);
    if (existing && isValidStaticAssetResponse(pathname, existing)) continue;
    const response = await fetch(new Request(url, { credentials: "same-origin" }));
    if (!isValidStaticAssetResponse(pathname, response)) return null;
    fetched.push({ url, response });
  }
  return fetched;
}

async function stageAndCommitShell(response, keepAssetPaths) {
  if (
    !response ||
    isRedirectResponse(response) ||
    !response.ok ||
    response.type !== "basic" ||
    response.status < 200 ||
    response.status >= 300
  ) {
    return false;
  }
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) return false;
  const html = await response.clone().text();
  if (hasLiveDevMarker(html)) {
    await clearCachedShell();
    return false;
  }
  if (!html.includes('id="root"')) return false;
  const assetPaths = extractShellStaticAssets(html);
  if (!hasPublishedScriptAsset(assetPaths)) return false;

  const assetCache = await caches.open(STATIC_ASSET_CACHE_NAME);
  const fetchedAssets = await fetchMissingStaticAssets(assetCache, assetPaths);
  if (!fetchedAssets) return false;

  await Promise.all(
    fetchedAssets.map(({ url, response: assetRes }) => assetCache.put(url, assetRes)),
  );
  const shellCache = await caches.open(SHELL_CACHE_NAME);
  await shellCache.put(shellCacheUrl(), response);
  await trimStaticAssetCacheIfOversized(assetCache, new Set([...assetPaths, ...keepAssetPaths]));
  return true;
}

async function getCompleteCachedShell() {
  const shellCache = await caches.open(SHELL_CACHE_NAME);
  const cached = await shellCache.match(shellCacheUrl());
  if (!cached || isRedirectResponse(cached)) return null;
  const html = await cached.clone().text();
  if (hasLiveDevMarker(html)) {
    await clearCachedShell();
    return null;
  }
  const assetPaths = extractShellStaticAssets(html);
  if (!hasPublishedScriptAsset(assetPaths)) {
    await clearCachedShell();
    return null;
  }
  const assetCache = await caches.open(STATIC_ASSET_CACHE_NAME);
  const matches = await Promise.all(
    assetPaths.map(async (pathname) => {
      const hit = await assetCache.match(assetCacheUrl(pathname));
      return Boolean(hit && isValidStaticAssetResponse(pathname, hit));
    }),
  );
  if (matches.some((ok) => !ok)) {
    await clearCachedShell();
    return null;
  }
  return { response: cached, assetPaths };
}

function fetchFreshNavigation(request) {
  const accept = request.headers.get("accept") || DEFAULT_HTML_ACCEPT;
  return fetch(
    new Request(request.url, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "manual",
      headers: { accept },
    }),
  );
}

async function handleNavigate(event, url) {
  const hasInterfaceSwitch = url.searchParams.has("interface");
  const isReload =
    hasInterfaceSwitch ||
    bypassShellOnce ||
    event.request.cache === "reload" ||
    event.request.cache === "no-cache";
  bypassShellOnce = false;

  if (hasInterfaceSwitch) {
    await clearCachedShell();
  }

  if (isReload) {
    try {
      const networkResponse = await fetchFreshNavigation(event.request);
      if (!isRedirectResponse(networkResponse)) {
        event.waitUntil(stageAndCommitShell(networkResponse.clone(), []).catch(() => undefined));
      }
      return networkResponse;
    } catch (error) {
      if (!hasInterfaceSwitch) {
        const fallback = await getCompleteCachedShell();
        if (fallback) return fallback.response;
      }
      throw error;
    }
  }

  const cachedShell = await getCompleteCachedShell();
  if (cachedShell) {
    event.waitUntil(
      fetchFreshNavigation(event.request)
        .then((networkResponse) => {
          if (isRedirectResponse(networkResponse)) return false;
          return stageAndCommitShell(networkResponse, cachedShell.assetPaths);
        })
        .catch(() => undefined),
    );
    return cachedShell.response;
  }

  const networkResponse = await fetchFreshNavigation(event.request);
  if (!isRedirectResponse(networkResponse)) {
    event.waitUntil(stageAndCommitShell(networkResponse.clone(), []).catch(() => undefined));
  }
  return networkResponse;
}

async function recoverFromStaleStaticAsset(clientId, pathname) {
  await clearCachedShell();
  bypassShellOnce = true;
  if (!clientId) return;
  const client = await self.clients.get(clientId);
  if (!client || client.type !== "window") return;
  const now = Date.now();
  const lastAt = lastStaleRecoveryByUrl.get(client.url) ?? 0;
  if (now - lastAt < STALE_ASSET_RECOVERY_COOLDOWN_MS) return;
  lastStaleRecoveryByUrl.set(client.url, now);
  try {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no target origin
    client.postMessage({ type: "vorteo:stale-asset-reload", pathname });
  } catch {
    // Ignore clients that cannot receive messages before reload.
  }
  await client.navigate(client.url).catch(() => undefined);
}

async function handleStaticAsset(event, pathname) {
  const assetCache = await caches.open(STATIC_ASSET_CACHE_NAME);
  const url = assetCacheUrl(pathname);
  const cached = await assetCache.match(url);
  if (cached && isValidStaticAssetResponse(pathname, cached)) {
    return cached;
  }
  const networkResponse = await fetch(event.request);
  if (isValidStaticAssetResponse(pathname, networkResponse)) {
    await assetCache.put(url, networkResponse.clone());
    event.waitUntil(
      trimStaticAssetCacheIfOversized(assetCache, new Set([pathname])).catch(() => undefined),
    );
    return networkResponse;
  }
  const destination = event.request.destination;
  if (destination === "script" || destination === "style") {
    event.waitUntil(recoverFromStaleStaticAsset(event.clientId, pathname).catch(() => undefined));
    return new Response("Stale static asset", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return networkResponse;
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => !ACTIVE_CACHES.has(key)).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "vorteo:bypass-shell-once") {
    bypassShellOnce = true;
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isLocalDevHostname(url.hostname)) return;

  if (request.mode === "navigate" && isShellNavigablePath(url.pathname)) {
    event.respondWith(handleNavigate(event, url));
    return;
  }

  if (url.pathname.startsWith(STATIC_ASSET_PREFIX)) {
    event.respondWith(handleStaticAsset(event, url.pathname));
  }
});

// Browsers require a visible notification for every push, so a malformed one still shows.
self.addEventListener("push", (event) => {
  const message = readMessage(event);
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: typeof message.body === "string" ? message.body : "",
      tag: typeof message.tag === "string" ? message.tag : undefined,
      data: message.data && typeof message.data === "object" ? message.data : {},
      icon: "/pwa-icon-192.png",
      badge: "/pwa-icon-192.png",
      // An urgent notice, such as a signed-out account, stays up until the owner acts on it.
      requireInteraction: message.requireInteraction === true,
    }),
  );
});

async function openApp(data) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const appWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
  if (appWindow) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no target origin
    appWindow.postMessage({ type: "vorteo:notification-click", data });
    // Focus can be refused; the message above still reaches the open app.
    await appWindow.focus().catch(() => undefined);
    return;
  }
  await self.clients.openWindow(`/?notification=${encodeURIComponent(JSON.stringify(data))}`);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data || {}));
});
