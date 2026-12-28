import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PUBLIC_DIR = path.resolve(process.cwd(), "public");

export const APP_SHELL_ASSET_PATHS = [
  "/styles.css",
  "/assets/public-client.js",
  "/icons/solilu-mark.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
] as const;

// Includes non-precached assets that SW may cache dynamically (/assets/*, /icons/*)
// so updates to them also rotate CACHE_VERSION and purge stale entries.
const CACHE_VERSION_ASSET_PATHS = [
  ...APP_SHELL_ASSET_PATHS,
  "/assets/admin-client.js",
  "/icons/icon-maskable-512.png",
] as const;

const CACHE_VERSION_PLACEHOLDER = '"__SOLILU_CACHE_VERSION__"';
const APP_SHELL_URLS_PLACEHOLDER = "/* __SOLILU_APP_SHELL_URLS__ */ []";

interface CachedFileHash {
  mtimeMs: number;
  size: number;
  hash: string;
}

const fileHashCache = new Map<string, CachedFileHash>();

export function hashAssetBuffer(buf: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
}

function resolvePublicFilePath(relPath: string, publicDir = PUBLIC_DIR): string | null {
  const cleaned = relPath.replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("\0") || cleaned.includes("\\")) return null;
  const publicDirResolved = path.resolve(publicDir);
  const publicDirWithSep = publicDirResolved.endsWith(path.sep)
    ? publicDirResolved
    : `${publicDirResolved}${path.sep}`;
  const full = path.resolve(publicDirResolved, cleaned);
  if (!full.startsWith(publicDirWithSep)) return null;
  return full;
}

export function getPublicFileHash(relPath: string, publicDir = PUBLIC_DIR): string | null {
  const full = resolvePublicFilePath(relPath, publicDir);
  if (!full) return null;

  const isProd = process.env.NODE_ENV === "production";
  const cached = fileHashCache.get(full);
  if (isProd && cached) {
    return cached.hash;
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    fileHashCache.delete(full);
    return null;
  }

  if (!stat.isFile()) {
    fileHashCache.delete(full);
    return null;
  }

  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.hash;
  }

  try {
    const buf = fs.readFileSync(full);
    const hash = hashAssetBuffer(buf);
    fileHashCache.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
    return hash;
  } catch {
    fileHashCache.delete(full);
    return null;
  }
}

export function assetUrl(assetPath: string, publicDir = PUBLIC_DIR): string {
  const normalizedPath = assetPath.startsWith("/") ? assetPath : `/${assetPath}`;
  const hash = getPublicFileHash(normalizedPath, publicDir);
  return hash ? `${normalizedPath}?v=${hash}` : normalizedPath;
}

export function getAppShellUrls(publicDir = PUBLIC_DIR): string[] {
  return APP_SHELL_ASSET_PATHS.map((p) => assetUrl(p, publicDir));
}

export function computeSwCacheVersion(swTemplate: string, publicDir = PUBLIC_DIR): string {
  const digest = crypto.createHash("sha256");
  digest.update("sw.js:\n");
  digest.update(swTemplate);
  digest.update("\n");
  for (const assetPath of CACHE_VERSION_ASSET_PATHS) {
    const hash = getPublicFileHash(assetPath, publicDir) ?? "missing";
    digest.update(`${assetPath}:${hash}\n`);
  }
  return `solilu-${digest.digest("hex").slice(0, 8)}`;
}

export function renderServiceWorkerScript(swTemplate: string, publicDir = PUBLIC_DIR): string {
  if (!swTemplate.includes(CACHE_VERSION_PLACEHOLDER)) {
    throw new Error(`Service worker template is missing placeholder: ${CACHE_VERSION_PLACEHOLDER}`);
  }
  if (!swTemplate.includes(APP_SHELL_URLS_PLACEHOLDER)) {
    throw new Error(`Service worker template is missing placeholder: ${APP_SHELL_URLS_PLACEHOLDER}`);
  }
  const cacheVersion = computeSwCacheVersion(swTemplate, publicDir);
  const appShellUrls = getAppShellUrls(publicDir);
  return swTemplate
    .replace(CACHE_VERSION_PLACEHOLDER, () => JSON.stringify(cacheVersion))
    .replace(APP_SHELL_URLS_PLACEHOLDER, () => JSON.stringify(appShellUrls, null, 2));
}

export function clearAssetHashCache(): void {
  fileHashCache.clear();
}
