import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/index.js";
import {
  APP_SHELL_ASSET_PATHS,
  assetUrl,
  clearAssetHashCache,
  computeSwCacheVersion,
  getPublicFileHash,
  hashAssetBuffer,
  renderServiceWorkerScript,
} from "../src/web/assets.js";

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: "https://assets.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
  });
}

describe("Automatic static asset cache versioning", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    clearAssetHashCache();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempPublicDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-assets-test-"));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(dir, "icons"), { recursive: true });
    fs.writeFileSync(path.join(dir, "styles.css"), "body{color:#333}");
    fs.writeFileSync(path.join(dir, "assets/public-client.js"), "console.log('pub');");
    fs.writeFileSync(path.join(dir, "assets/admin-client.js"), "console.log('adm');");
    fs.writeFileSync(path.join(dir, "icons/solilu-mark.svg"), "<svg/>");
    fs.writeFileSync(path.join(dir, "icons/icon-192.png"), Buffer.from([1, 2, 3, 4]));
    fs.writeFileSync(path.join(dir, "icons/icon-512.png"), Buffer.from([5, 6, 7, 8]));
    return dir;
  }

  it("hashes existing files, falls back when missing, and rejects path traversal", () => {
    const dir = makeTempPublicDir();
    const expected = hashAssetBuffer(Buffer.from("body{color:#333}"));

    expect(assetUrl("/styles.css", dir)).toBe(`/styles.css?v=${expected}`);
    expect(assetUrl("styles.css", dir)).toBe(`/styles.css?v=${expected}`);
    expect(assetUrl("/does-not-exist.css", dir)).toBe("/does-not-exist.css");

    expect(getPublicFileHash("../package.json", dir)).toBeNull();
    expect(getPublicFileHash("icons/../../package.json", dir)).toBeNull();
    expect(getPublicFileHash("icons\\icon-192.png", dir)).toBeNull();
    expect(getPublicFileHash("styles.css\0.png", dir)).toBeNull();
    expect(getPublicFileHash("icons", dir)).toBeNull();
  });

  it("updates asset hash and SW CACHE_VERSION automatically when assets or sw template change", () => {
    const dir = makeTempPublicDir();
    const template = [
      'const CACHE_VERSION = "__SOLILU_CACHE_VERSION__";',
      "const APP_SHELL_URLS = /* __SOLILU_APP_SHELL_URLS__ */ [];",
    ].join("\n");

    const v1 = computeSwCacheVersion(template, dir);
    expect(v1).toMatch(/^solilu-[0-9a-f]{8}$/);

    // Updating styles.css changes both assetUrl and CACHE_VERSION
    const cssPath = path.join(dir, "styles.css");
    fs.writeFileSync(cssPath, "body{color:#111;font-size:14px}");
    const v2 = computeSwCacheVersion(template, dir);
    expect(v2).not.toBe(v1);

    // Updating admin-client.js also rotates CACHE_VERSION even though it is not in APP_SHELL_URLS
    const adminJsPath = path.join(dir, "assets/admin-client.js");
    fs.writeFileSync(adminJsPath, "console.log('adm-v2');");
    const v3 = computeSwCacheVersion(template, dir);
    expect(v3).not.toBe(v2);

    // Updating sw.js template itself also rotates CACHE_VERSION
    const v4 = computeSwCacheVersion(`${template}\n// updated logic`, dir);
    expect(v4).not.toBe(v3);

    const rendered = renderServiceWorkerScript(template, dir);
    expect(rendered).not.toContain("__SOLILU_CACHE_VERSION__");
    expect(rendered).not.toContain("__SOLILU_APP_SHELL_URLS__");
    expect(rendered).toContain(`const CACHE_VERSION = "${v3}";`);
    for (const p of APP_SHELL_ASSET_PATHS) {
      expect(rendered).toContain(`"${assetUrl(p, dir)}"`);
    }
    expect(rendered).not.toContain("/assets/admin-client.js");

    // Missing placeholders fail fast instead of silently breaking cache rotation
    expect(() =>
      renderServiceWorkerScript("const APP_SHELL_URLS = /* __SOLILU_APP_SHELL_URLS__ */ [];", dir),
    ).toThrow(/CACHE_VERSION/);
    expect(() =>
      renderServiceWorkerScript('const CACHE_VERSION = "__SOLILU_CACHE_VERSION__";', dir),
    ).toThrow(/APP_SHELL_URLS/);
  });

  it("injects matching versioned URLs into HTML and /sw.js and sets immutable Cache-Control on matching hash", async () => {
    const config = makeTestConfig();
    const dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
    await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Author",
      siteName: "Solo Notes",
    });

    const { app } = createApp(dbCtx, config, { autoProcessLocalQueue: false });

    const [homeRes, loginRes, swRes, manifestRes, faviconRes] = await Promise.all([
      app.request("https://assets.solilu.example/"),
      app.request("https://assets.solilu.example/admin/login"),
      app.request("https://assets.solilu.example/sw.js"),
      app.request("https://assets.solilu.example/manifest.webmanifest"),
      app.request("https://assets.solilu.example/favicon.ico"),
    ]);

    expect(homeRes.status).toBe(200);
    expect(loginRes.status).toBe(200);
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get("cache-control")).toBe("no-cache");
    expect(manifestRes.status).toBe(200);
    expect(faviconRes.status).toBe(302);

    const homeHtml = await homeRes.text();
    const loginHtml = await loginRes.text();
    const swText = await swRes.text();
    const manifest = (await manifestRes.json()) as { icons: Array<{ src: string }> };

    expect(swText).not.toContain("__SOLILU_CACHE_VERSION__");
    expect(swText).not.toContain("__SOLILU_APP_SHELL_URLS__");
    expect(swText).toMatch(/const CACHE_VERSION = "solilu-[0-9a-f]{8}";/);

    const stylesUrl = assetUrl("/styles.css");
    const publicClientUrl = assetUrl("/assets/public-client.js");
    const adminClientUrl = assetUrl("/assets/admin-client.js");
    const markIconUrl = assetUrl("/icons/solilu-mark.svg");
    const appIconUrl = assetUrl("/icons/icon-192.png");

    // HTML and SW must use the exact same URLs (including ?v=<hash>)
    for (const url of [stylesUrl, publicClientUrl, markIconUrl, appIconUrl]) {
      expect(homeHtml).toContain(url);
      expect(swText).toContain(`"${url}"`);
    }
    expect(loginHtml).toContain(adminClientUrl);
    expect(manifest.icons.map((i) => i.src)).toEqual([
      assetUrl("/icons/icon-192.png"),
      assetUrl("/icons/icon-512.png"),
      assetUrl("/icons/icon-maskable-512.png"),
    ]);
    expect(faviconRes.headers.get("location")).toBe(markIconUrl);

    // Matching ?v=<hash> gets immutable Cache-Control; bare gets fallback; mismatched gets no-cache
    const iconHash = getPublicFileHash("/icons/solilu-mark.svg");
    expect(iconHash).toMatch(/^[0-9a-f]{8}$/);

    const iconImmutable = await app.request(
      `https://assets.solilu.example/icons/solilu-mark.svg?v=${iconHash}`,
    );
    expect(iconImmutable.status).toBe(200);
    expect(iconImmutable.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const iconBare = await app.request("https://assets.solilu.example/icons/solilu-mark.svg");
    expect(iconBare.status).toBe(200);
    expect(iconBare.headers.get("cache-control")).toBe("public, max-age=86400");

    const iconStale = await app.request(
      "https://assets.solilu.example/icons/solilu-mark.svg?v=00000000",
    );
    expect(iconStale.status).toBe(200);
    expect(iconStale.headers.get("cache-control")).toBe("no-cache");

    for (const assetPath of ["/styles.css", "/assets/public-client.js", "/assets/admin-client.js"]) {
      const hash = getPublicFileHash(assetPath);
      if (!hash) continue;

      const immutableRes = await app.request(`https://assets.solilu.example${assetPath}?v=${hash}`);
      expect(immutableRes.status).toBe(200);
      expect(immutableRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

      const bareRes = await app.request(`https://assets.solilu.example${assetPath}`);
      expect(bareRes.status).toBe(200);
      expect(bareRes.headers.get("cache-control")).toBe("no-cache");

      const staleRes = await app.request(`https://assets.solilu.example${assetPath}?v=00000000`);
      expect(staleRes.status).toBe(200);
      expect(staleRes.headers.get("cache-control")).toBe("no-cache");
    }

    await dbCtx.close();
  });
});
