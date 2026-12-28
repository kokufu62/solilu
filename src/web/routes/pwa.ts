import fs from "node:fs/promises";
import path from "node:path";
import type { Context, Hono } from "hono";
import type { DatabaseContext } from "../../db/index.js";
import { siteSettings } from "../../db/schema.js";
import { PUBLIC_DIR, assetUrl, hashAssetBuffer, renderServiceWorkerScript } from "../assets.js";

const PUBLIC_DIR_WITH_SEP = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;

function setVersionedAssetCacheControl(c: Context, buf: Buffer, fallbackHeader: string): void {
  const requestedVersion = c.req.query("v");
  if (!requestedVersion) {
    c.header("Cache-Control", fallbackHeader);
    return;
  }
  if (requestedVersion === hashAssetBuffer(buf)) {
    c.header("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    // Never cache mismatched ?v= responses (e.g. rolling deploy hitting an older revision)
    c.header("Cache-Control", "no-cache");
  }
}

async function readPublicFile(relPath: string): Promise<Buffer | null> {
  if (!relPath || relPath.includes("\0") || relPath.includes("\\")) return null;
  const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(PUBLIC_DIR, normalized);
  if (!full.startsWith(PUBLIC_DIR_WITH_SEP)) return null;
  try {
    return await fs.readFile(full);
  } catch {
    return null;
  }
}

export function registerPwaAndStaticRoutes(app: Hono, dbCtx: DatabaseContext): void {
  // Dynamic Web App Manifest tied to operator's site_settings
  app.get("/manifest.webmanifest", async (c) => {
    const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
    const name = settings?.siteName || "solilu";
    const shortName = name.length > 12 ? name.slice(0, 12) : name;
    const themeColor = settings?.themeColor || "#22c55e";
    const backgroundColor = settings?.colorMode === "dark" ? "#111312" : "#f4fbf6";
    const icon192 =
      settings?.siteAppIconUrl || settings?.siteIconUrl || assetUrl("/icons/icon-192.png");
    const icon512 =
      settings?.siteAppIcon512Url || settings?.siteIcon512Url || assetUrl("/icons/icon-512.png");
    const iconMaskable512 =
      settings?.siteAppIcon512Url ||
      settings?.siteIcon512Url ||
      assetUrl("/icons/icon-maskable-512.png");

    const manifest = {
      name,
      short_name: shortName,
      description: settings?.siteDescription || "Solo ActivityPub microblog",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: backgroundColor,
      theme_color: themeColor,
      icons: [
        {
          src: icon192,
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: icon512,
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: iconMaskable512,
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    };

    c.header("Content-Type", "application/manifest+json; charset=utf-8");
    c.header("Cache-Control", "public, max-age=300");
    return c.body(JSON.stringify(manifest, null, 2));
  });

  app.get("/favicon.ico", async (c) => {
    const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
    c.header("Cache-Control", "no-cache");
    return c.redirect(settings?.siteIconUrl || assetUrl("/icons/solilu-mark.svg"), 302);
  });

  app.get("/sw.js", async (c) => {
    const buf = await readPublicFile("sw.js");
    if (!buf) return c.notFound();
    const rendered = renderServiceWorkerScript(buf.toString("utf-8"));
    c.header("Content-Type", "application/javascript; charset=utf-8");
    c.header("Cache-Control", "no-cache");
    return c.body(rendered);
  });

  app.get("/styles.css", async (c) => {
    const buf = await readPublicFile("styles.css");
    if (!buf) return c.notFound();
    c.header("Content-Type", "text/css; charset=utf-8");
    setVersionedAssetCacheControl(c, buf, "no-cache");
    return c.body(new Uint8Array(buf));
  });

  app.get("/assets/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9._-]+\.js$/.test(file)) return c.notFound();
    const buf = await readPublicFile(path.join("assets", file));
    if (!buf) return c.notFound();
    c.header("Content-Type", "application/javascript; charset=utf-8");
    setVersionedAssetCacheControl(c, buf, "no-cache");
    return c.body(new Uint8Array(buf));
  });

  app.get("/icons/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9._-]+\.(png|svg)$/.test(file)) return c.notFound();
    const buf = await readPublicFile(path.join("icons", file));
    if (!buf) return c.notFound();
    const isSvg = file.endsWith(".svg");
    c.header("Content-Type", isSvg ? "image/svg+xml; charset=utf-8" : "image/png");
    setVersionedAssetCacheControl(c, buf, "public, max-age=86400");
    return c.body(new Uint8Array(buf));
  });
}
