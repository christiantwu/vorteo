import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WEB_PUSH_WORKER_URL } from "./browser";

/**
 * Drives the real published service worker in Chromium against a local HTTP server that
 * reproduces the coordinator's static-release, Accept-header gating (`wantsPage`), 302
 * interface redirects (`?interface=safe`, `?interface=live`, `/moved`), on-demand lazy
 * script chunks, and Live Dev responses from docs/development.md ("App web deploys").
 */
function loadLazyChunkOnPage(
  page: import("@playwright/test").Page,
  suffix: string,
): Promise<string> {
  return page.evaluate((chunkSuffix) => {
    const w = window as unknown as { v?: string; lazy?: string };
    w.lazy = undefined;
    const currentVersion = w.v;
    return new Promise<string>((resolveLoad) => {
      const script = document.createElement("script");
      script.src = `/_expo/static/js/web/${currentVersion}${chunkSuffix}.js`;
      script.addEventListener("load", () => resolveLoad(w.lazy ?? "NOT LOADED"), { once: true });
      script.addEventListener("error", () => resolveLoad("NOT LOADED"), { once: true });
      document.head.append(script);
    });
  }, suffix);
}

describe("app-shell service worker upgrade safety", () => {
  const rawWorkerSource = readFileSync(
    join(__dirname, "../../public", WEB_PUSH_WORKER_URL),
    "utf8",
  );
  // Only disable the localhost bypass in the test copy so Chromium can register the worker
  // on http://localhost:<port> (a secure context) and exercise the production fetch paths.
  const testableWorkerSource = rawWorkerSource.replace(
    /function isLocalDevHostname\(hostname\) \{[\s\S]*?\n\}/,
    "function isLocalDevHostname() {\n  return false;\n}",
  );

  let server: Server;
  let origin: string;
  let state = {
    version: "v1",
    liveDev: false,
    liveDevViaMeta: false,
    availableScripts: new Set<string>(["v1"]),
    includeStyle: false,
    serveWorkerUnmodified: false,
  };

  function renderHtml(options: { wantsHtml: boolean; safeCookie: boolean }): string {
    // Mirrors live-dev/proxy.ts `wantsPage`: only requests with `Accept: text/html` receive
    // Live Dev or Live Dev safe-mode indicator HTML; non-HTML requests fall through to static.
    if (state.liveDev && options.wantsHtml && !options.safeCookie) {
      return state.liveDevViaMeta
        ? `<!doctype html><html><head><meta name="vorteo-live-revision" content="deadbeef1234"></head><body><div id="root"></div><script>window.v="LIVE DEV"</script></body></html>`
        : `<!doctype html><html><body><div id="root"></div><details id="vorteo-live-dev-marker" data-state="live"></details><script>window.v="LIVE DEV"</script></body></html>`;
    }
    const safeMarker =
      state.liveDev && options.wantsHtml && options.safeCookie
        ? `<details id="vorteo-live-dev-marker" data-state="safe"></details>`
        : "";
    const styleTag = state.includeStyle
      ? `<link rel="stylesheet" href="/_expo/static/css/${state.version}.css">`
      : "";
    return `<!doctype html><html><head>${styleTag}</head><body><div id="root"></div>${safeMarker}<script src="/_expo/static/js/web/${state.version}.js" defer></script></body></html>`;
  }

  beforeAll(async () => {
    expect(testableWorkerSource).not.toBe(rawWorkerSource);
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const wantsHtml = (req.headers.accept ?? "").includes("text/html");
      const cookieHeader = req.headers.cookie ?? "";
      const safeCookie = cookieHeader.includes("vorteo_interface=safe");

      if (url.pathname === WEB_PUSH_WORKER_URL) {
        res
          .writeHead(200, { "content-type": "application/javascript" })
          .end(state.serveWorkerUnmodified ? rawWorkerSource : testableWorkerSource);
        return;
      }

      if (url.pathname === "/moved") {
        res.writeHead(302, { location: "/settings" }).end();
        return;
      }

      const interfaceChoice = url.searchParams.get("interface");
      if (interfaceChoice === "safe" || interfaceChoice === "live") {
        const cookieValue =
          interfaceChoice === "safe"
            ? "vorteo_interface=safe; Path=/"
            : "vorteo_interface=live; Path=/; Max-Age=0";
        res.writeHead(302, { location: "/", "set-cookie": cookieValue }).end();
        return;
      }

      const jsMatch = url.pathname.match(/^\/_expo\/static\/js\/web\/(v\d+)(-[a-z0-9-]+)?\.js$/);
      if (jsMatch && state.availableScripts.has(jsMatch[1])) {
        const suffix = jsMatch[2];
        const body = suffix ? `window.lazy="${jsMatch[1]}${suffix}";` : `window.v="${jsMatch[1]}";`;
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" }).end(body);
        return;
      }

      const cssMatch = url.pathname.match(/^\/_expo\/static\/css\/(v\d+)\.css$/);
      if (cssMatch && state.availableScripts.has(cssMatch[1])) {
        res
          .writeHead(200, { "content-type": "text/css; charset=utf-8" })
          .end(`body { --v: "${cssMatch[1]}"; }`);
        return;
      }

      if (url.pathname !== "/" && !jsMatch && !cssMatch && !wantsHtml) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found");
        return;
      }

      // Mirrors the coordinator's SPA fallback: unknown paths (including removed static
      // scripts from older Host releases) return 200 text/html.
      res
        .writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        })
        .end(renderHtml({ wantsHtml, safeCookie }));
    });
    await new Promise<void>((resolveListen) => {
      server.listen(0, "127.0.0.1", resolveListen);
    });
    const address = server.address() as AddressInfo;
    origin = `http://localhost:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  test("handles redirects, Accept-gated Live Dev, lazy chunks, Host installs, reloads, and SPA HTML fallbacks", async () => {
    state = {
      version: "v1",
      liveDev: false,
      liveDevViaMeta: false,
      availableScripts: new Set(["v1"]),
      includeStyle: true,
      serveWorkerUnmodified: false,
    };

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      const page = await context.newPage();

      const readVersion = async () => {
        await page.waitForTimeout(250);
        return page.evaluate(() => (window as unknown as { v?: string }).v ?? null);
      };

      const loadLazyChunk = (suffix: string) => loadLazyChunkOnPage(page, suffix);

      // 1. Register worker, verify Accept-gated non-root route and 302 redirect with no cached shell.
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v1");
      await page.evaluate(async (workerUrl) => {
        await navigator.serviceWorker.register(workerUrl, { scope: "/" });
        await navigator.serviceWorker.ready;
      }, WEB_PUSH_WORKER_URL);

      const movedRes = await page.goto(`${origin}/moved`, { waitUntil: "load" });
      expect(movedRes?.status()).toBe(200);
      expect(page.url()).toBe(`${origin}/settings`);
      expect(await readVersion()).toBe("v1");

      // 2. Load an on-demand lazy screen chunk on v1, refresh /, and verify it is NOT pruned.
      expect(await loadLazyChunk("-lazy")).toBe("v1-lazy");
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v1");
      expect(await loadLazyChunk("-lazy")).toBe("v1-lazy");

      // 3. v2 published alongside v1; tapping Reload loads v2 on the FIRST reload.
      state.version = "v2";
      state.availableScripts = new Set(["v1", "v2"]);
      await page.reload({ waitUntil: "load" });
      expect(await readVersion()).toBe("v2");
      expect(await loadLazyChunk("-lazy")).toBe("v2-lazy");

      // 4. Host installs v3 (v1 and v2 scripts deleted on the server).
      // Cached v2 shell + cached v2.js + cached v2-lazy.js all keep working cleanly!
      state.version = "v3";
      state.availableScripts = new Set(["v3"]);
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v2");
      expect(await loadLazyChunk("-lazy")).toBe("v2-lazy");

      // 5. Requesting a NEVER-VISITED lazy chunk from superseded v2 triggers one-shot
      // automatic recovery reload onto live v3 instead of stranding the user on a broken screen.
      const navPromise = page.waitForNavigation({ waitUntil: "load", timeout: 8_000 });
      void loadLazyChunk("-unvisited");
      await navPromise;
      expect(await readVersion()).toBe("v3");
      expect(await loadLazyChunk("-unvisited")).toBe("v3-unvisited");

      // 6. Missing static script returns 200 text/html SPA fallback:
      //    (a) programmatic fetch is never stored in asset cache, and
      //    (b) half-published v4 whose script returns 200 text/html does not overwrite v3.
      state.version = "v4";
      state.availableScripts = new Set(["v3"]);
      const missingStatus = await page.evaluate(async () => {
        const res = await fetch("/_expo/static/js/web/v4.js");
        const cache = await caches.open("vorteo-static-assets-v2");
        const cached = await cache.match(new URL("/_expo/static/js/web/v4.js", location.origin));
        return { contentType: res.headers.get("content-type"), wasCached: Boolean(cached) };
      });
      expect(missingStatus.contentType).toContain("text/html");
      expect(missingStatus.wasCached).toBe(false);

      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v3");
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v3");

      // 7. StaleInterfaceNotice bypass message forces network-first on plain navigation.
      state.version = "v4";
      state.availableScripts = new Set(["v4"]);
      await page.evaluate(() => {
        navigator.serviceWorker.controller?.postMessage({ type: "vorteo:bypass-shell-once" });
      });
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v4");

      // 8. Evicting a script from asset cache invalidates the orphaned shell rather than going blank.
      await page.evaluate(async () => {
        const cache = await caches.open("vorteo-static-assets-v2");
        await cache.delete(new URL("/_expo/static/js/web/v4.js", location.origin));
      });
      state.version = "v5";
      state.availableScripts = new Set(["v5"]);
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v5");

      // 9. Live Dev switched on (Accept: text/html required on server!):
      // First open forwards Accept: text/html in background, sees Live Dev marker, and deletes
      // cached shell; second open loads LIVE DEV immediately.
      state.liveDev = true;
      state.liveDevViaMeta = false;
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v5");
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("LIVE DEV");

      // 10. ?interface=safe and ?interface=live 302 redirects with a saved shell already cached:
      // First re-cache a static shell while liveDev is off, then switch liveDev on and visit
      // /?interface=safe -> 302 sets cookie & lands cleanly on / with safe static page (not stored
      // as redirected response), and /?interface=live -> 302 clears cookie & lands on LIVE DEV.
      state.liveDev = false;
      state.version = "v6";
      state.availableScripts = new Set(["v6"]);
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v6");

      state.liveDev = true;
      const safeRes = await page.goto(`${origin}/?interface=safe`, { waitUntil: "load" });
      expect(safeRes?.status()).toBe(200);
      expect(page.url()).toBe(`${origin}/`);
      expect(await readVersion()).toBe("v6");
      const hasSafeMarker = await page.evaluate(() =>
        Boolean(document.querySelector('#vorteo-live-dev-marker[data-state="safe"]')),
      );
      expect(hasSafeMarker).toBe(true);

      const liveRes = await page.goto(`${origin}/?interface=live`, { waitUntil: "load" });
      expect(liveRes?.status()).toBe(200);
      expect(page.url()).toBe(`${origin}/`);
      expect(await readVersion()).toBe("LIVE DEV");

      // 11. Live Dev detection via <meta name="vorteo-live-revision"> with Accept gating.
      state.liveDev = false;
      state.version = "v7";
      state.availableScripts = new Set(["v7"]);
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v7");
      state.liveDev = true;
      state.liveDevViaMeta = true;
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("v7");
      await page.goto(`${origin}/`, { waitUntil: "load" });
      expect(await readVersion()).toBe("LIVE DEV");

      await context.close();
    } finally {
      await browser.close();
    }
  }, 30_000);

  test("unmodified worker bypasses app-shell caching on localhost origins", async () => {
    state = {
      version: "v1",
      liveDev: false,
      liveDevViaMeta: false,
      availableScripts: new Set(["v1"]),
      includeStyle: false,
      serveWorkerUnmodified: true,
    };

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      const page = await context.newPage();

      await page.goto(`${origin}/`, { waitUntil: "load" });
      await page.evaluate(async (workerUrl) => {
        await navigator.serviceWorker.register(workerUrl, { scope: "/" });
        await navigator.serviceWorker.ready;
      }, WEB_PUSH_WORKER_URL);

      await page.goto(`${origin}/`, { waitUntil: "load" });
      const cacheNames = await page.evaluate(() => caches.keys());
      expect(cacheNames).not.toContain("vorteo-app-shell-v2");
      expect(cacheNames).not.toContain("vorteo-static-assets-v2");

      await context.close();
    } finally {
      await browser.close();
    }
  }, 30_000);
});
