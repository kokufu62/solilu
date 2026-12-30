import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { count, desc, eq, gt, inArray, like, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { uuidv7 } from "uuidv7";
import {
  approveFollowRequest,
  blockActorAndReject,
  federateActorProfileUpdate,
  getUnreadFollowCount,
  rejectFollowRequest,
  removeFollower,
  type AppFederation,
} from "../../ap/federation.js";
import {
  MAX_POST_MARKDOWN_LEN,
  createAndFederatePost,
  deleteAndFederatePost,
  findRemainingThreadPostId,
  getPostWithAttachments,
  toggleSelfLike,
  updateAndFederatePost,
} from "../../ap/posts.js";
import { resolveActorUriForBlock } from "../../ap/remote-follow.js";
import { requireAdminAuth, type AdminVariables } from "../../auth/middleware.js";
import {
  createAdminSession,
  destroyAdminSession,
  getAdminSession,
  setSessionCookie,
  verifyCsrfRequest,
} from "../../auth/session.js";
import {
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  startPasskeyAuthentication,
  startPasskeyRegistration,
  validateSetupToken,
} from "../../auth/webauthn.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import {
  actor,
  blockedActors,
  blockedDomains,
  followers,
  followRequests,
  passkeys,
  posts,
  siteSettings,
  type FollowPolicy,
  type LikeCountVisibility,
  type MediaThumbnailSize,
} from "../../db/schema.js";
import {
  defaultTimezoneForLocale,
  getDefaultLegalMarkdown,
  getMessages,
  normalizeLocale,
  normalizeTimezone,
} from "../../i18n/index.js";
import { getAppLogger } from "../../logging.js";
import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_VIDEO_UPLOAD_BYTES,
  isVideoMimeType,
  processUploadedImage,
  processUploadedSiteIcon,
  processUploadedVideo,
} from "../../media/processor.js";
import type { MediaStorage } from "../../media/storage.js";
import { inspectMp4RangeReader } from "../../media/video-mp4.js";
import { inspectWebmPrefix } from "../../media/video-webm.js";
import { decryptSecret, encryptSecret, type EncryptedPayload } from "../../security/crypto.js";
import { renderMarkdownToSafeHtml, sanitizePlainText } from "../../security/sanitize.js";
import {
  AdminComposePage,
  AdminEditPostPage,
  AdminLoginPage,
  AdminSettingsPage,
  AdminSetupPage,
} from "../views/admin-pages.js";
import { getOrDefaultSiteSettings } from "./public.js";

const DOMAIN_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@?&#/\\]+@[^\s@?&#/\\]+\.[^\s@?&#/\\]+$/;
const MAX_LEGAL_MARKDOWN_LEN = 50_000;

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
const DIRECT_GCS_UPLOAD_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MiB (safely below Cloud Run 32 MiB limit)
const UPLOADED_MEDIA_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const SAFE_VIDEO_STORAGE_KEY_REGEX = /^posts\/[a-zA-Z0-9_-]+\.(mp4|webm)$/;
const SAFE_POSTER_STORAGE_KEY_REGEX = /^posts\/[a-zA-Z0-9_-]+\.webp$/;

interface DirectUploadTicketPayload {
  v: 1;
  kind: "direct-upload-ticket";
  actorId: number;
  exp: number;
  storagePath: string;
  mediaType: "video/mp4" | "video/webm";
}

interface UploadedMediaTokenPayload {
  v: 1;
  actorId: number;
  exp: number;
  storagePath: string;
  publicUrl: string;
  mediaType: "video/mp4" | "video/webm";
  width: number;
  height: number;
  blurhash: string | null;
  posterStoragePath: string | null;
  posterUrl: string | null;
}

function encodeDirectUploadTicket(
  payload: DirectUploadTicketPayload,
  encryptionKey: string,
): string {
  const encrypted = encryptSecret(JSON.stringify(payload), encryptionKey);
  return Buffer.from(JSON.stringify(encrypted), "utf8").toString("base64url");
}

function decodeDirectUploadTicket(
  ticket: string,
  expectedActorId: number,
  encryptionKey: string,
): DirectUploadTicketPayload | null {
  try {
    const raw = Buffer.from(ticket, "base64url").toString("utf8");
    const encrypted = JSON.parse(raw) as EncryptedPayload;
    if (
      !encrypted ||
      typeof encrypted.encryptedPrivateKey !== "string" ||
      typeof encrypted.iv !== "string" ||
      typeof encrypted.authTag !== "string"
    ) {
      return null;
    }
    const plaintext = decryptSecret(encrypted, encryptionKey);
    const data = JSON.parse(plaintext) as DirectUploadTicketPayload;
    if (
      data.v !== 1 ||
      data.kind !== "direct-upload-ticket" ||
      data.actorId !== expectedActorId ||
      typeof data.exp !== "number" ||
      data.exp < Date.now() ||
      typeof data.storagePath !== "string" ||
      !SAFE_VIDEO_STORAGE_KEY_REGEX.test(data.storagePath) ||
      (data.mediaType !== "video/mp4" && data.mediaType !== "video/webm")
    ) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function encodeUploadedMediaToken(
  payload: UploadedMediaTokenPayload,
  encryptionKey: string,
): string {
  const encrypted = encryptSecret(JSON.stringify(payload), encryptionKey);
  return Buffer.from(JSON.stringify(encrypted), "utf8").toString("base64url");
}

function decodeUploadedMediaToken(
  token: string,
  expectedActorId: number,
  encryptionKey: string,
): UploadedMediaTokenPayload | null {
  try {
    const raw = Buffer.from(token, "base64url").toString("utf8");
    const encrypted = JSON.parse(raw) as EncryptedPayload;
    if (
      !encrypted ||
      typeof encrypted.encryptedPrivateKey !== "string" ||
      typeof encrypted.iv !== "string" ||
      typeof encrypted.authTag !== "string"
    ) {
      return null;
    }
    const plaintext = decryptSecret(encrypted, encryptionKey);
    const data = JSON.parse(plaintext) as UploadedMediaTokenPayload;
    if (
      data.v !== 1 ||
      data.actorId !== expectedActorId ||
      typeof data.exp !== "number" ||
      data.exp < Date.now() ||
      typeof data.storagePath !== "string" ||
      !SAFE_VIDEO_STORAGE_KEY_REGEX.test(data.storagePath) ||
      typeof data.publicUrl !== "string" ||
      !ALLOWED_VIDEO_MIME_TYPES.has(data.mediaType) ||
      typeof data.width !== "number" ||
      data.width <= 0 ||
      typeof data.height !== "number" ||
      data.height <= 0
    ) {
      return null;
    }
    if (
      data.posterStoragePath !== null &&
      (typeof data.posterStoragePath !== "string" ||
        !SAFE_POSTER_STORAGE_KEY_REGEX.test(data.posterStoragePath))
    ) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function normalizeDomainInput(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const host = new URL(withScheme).hostname.toLowerCase();
    return DOMAIN_REGEX.test(host) ? host : "";
  } catch {
    return "";
  }
}

export function sanitizeReturnTo(raw: string | undefined | null, fallback = "/"): string {
  const trimmed = (raw ?? "").trim();
  // Reject control characters (CR/LF/TAB/etc.) and backslashes to prevent open redirects & header errors
  if (
    !trimmed ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "https://solilu.invalid");
    if (parsed.origin !== "https://solilu.invalid") {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

function extractManagedMediaKey(
  publicUrl: string | null | undefined,
  config: AppConfig,
  allowedPrefix: "profile/" | "site/",
): string | null {
  if (!publicUrl) return null;
  let key: string | null = null;
  const localPrefix = `${config.APP_ORIGIN}/media/`;
  if (publicUrl.startsWith(localPrefix)) {
    key = publicUrl.slice(localPrefix.length);
  } else if (config.MEDIA_BACKEND === "gcs" && config.GCS_BUCKET_NAME) {
    const gcsBase = (
      config.GCS_PUBLIC_BASE_URL ?? `https://storage.googleapis.com/${config.GCS_BUCKET_NAME}`
    ).replace(/\/+$/, "");
    if (publicUrl.startsWith(`${gcsBase}/`)) {
      key = publicUrl.slice(gcsBase.length + 1);
    }
  }
  return key && key.startsWith(allowedPrefix) ? key : null;
}

const adminLogger = getAppLogger("admin");

export function registerAdminRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  mediaStorage: MediaStorage,
  options: {
    remoteFollowFetch?: typeof fetch;
    validateRemoteFollowUrl?: (url: string) => Promise<unknown>;
  } = {},
): void {
  // Publicly accessible admin auth pages
  app.get("/admin/login", async (c) => {
    const session = await getAdminSession(c, dbCtx);
    if (session) return c.redirect("/admin/compose");
    const settings = await getOrDefaultSiteSettings(dbCtx);
    c.header("Cache-Control", "no-store");
    return c.html(<AdminLoginPage settings={settings} />);
  });

  app.get("/admin/setup", async (c) => {
    const token = c.req.query("token") ?? "";
    const [settings, valid] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      validateSetupToken(dbCtx, token),
    ]);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(<AdminSetupPage settings={settings} token={token} valid={valid} />);
  });

  // WebAuthn Passkey registration endpoints (requires valid setupToken OR active admin session + CSRF)
  app.post("/admin/auth/register/options", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { setupToken?: string };
    const session = await getAdminSession(c, dbCtx);

    if (session) {
      if (!verifyCsrfRequest(c, config, session)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
    } else {
      const ok = await validateSetupToken(dbCtx, typeof body.setupToken === "string" ? body.setupToken : "");
      if (!ok) {
        return c.json({ error: "Valid setup token or admin session required" }, 403);
      }
    }

    try {
      const result = await startPasskeyRegistration(dbCtx, config);
      return c.json(result);
    } catch (err) {
      adminLogger.error("Passkey registration options error: {error}", { error: err });
      return c.json({ error: "Failed to start Passkey registration" }, 400);
    }
  });

  app.post("/admin/auth/register/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      setupToken?: unknown;
      challengeId?: unknown;
      label?: unknown;
      response?: RegistrationResponseJSON;
    };

    const session = await getAdminSession(c, dbCtx);
    const setupToken = typeof body.setupToken === "string" ? body.setupToken : "";
    if (session) {
      if (!verifyCsrfRequest(c, config, session)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
    } else {
      const ok = await validateSetupToken(dbCtx, setupToken);
      if (!ok) {
        return c.json({ error: "Setup token invalid or expired" }, 403);
      }
    }

    if (
      typeof body.challengeId !== "string" ||
      !body.challengeId ||
      !body.response ||
      typeof body.response !== "object" ||
      typeof body.response.id !== "string"
    ) {
      return c.json({ error: "Missing or invalid challengeId or response" }, 400);
    }

    const label = typeof body.label === "string" ? body.label : undefined;

    try {
      const verified = await finishPasskeyRegistration(
        dbCtx,
        config,
        body.challengeId,
        body.response,
        label,
        session ? undefined : setupToken,
      );

      if (!session) {
        const created = await createAdminSession(dbCtx, verified.actorId);
        setSessionCookie(c, config, created.rawToken, created.expiresAt);
      }

      return c.json({ ok: true, credentialId: verified.credentialId });
    } catch (err) {
      adminLogger.error("Passkey registration verification error: {error}", { error: err });
      const isTokenErr = err instanceof Error && err.message.includes("Setup token");
      return c.json(
        { error: isTokenErr ? "Setup token invalid or expired" : "Passkey registration failed" },
        isTokenErr ? 403 : 400,
      );
    }
  });

  // WebAuthn Passkey login endpoints
  app.post("/admin/auth/login/options", async (c) => {
    try {
      const result = await startPasskeyAuthentication(dbCtx, config);
      return c.json(result);
    } catch (err) {
      adminLogger.error("Passkey login options error: {error}", { error: err });
      return c.json({ error: "Failed to start Passkey authentication" }, 400);
    }
  });

  app.post("/admin/auth/login/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      challengeId?: unknown;
      response?: AuthenticationResponseJSON;
    };

    if (
      typeof body.challengeId !== "string" ||
      !body.challengeId ||
      !body.response ||
      typeof body.response !== "object" ||
      typeof body.response.id !== "string"
    ) {
      return c.json({ error: "Missing or invalid challengeId or response" }, 400);
    }

    try {
      const verified = await finishPasskeyAuthentication(
        dbCtx,
        config,
        body.challengeId,
        body.response,
      );
      const created = await createAdminSession(dbCtx, verified.actorId);
      setSessionCookie(c, config, created.rawToken, created.expiresAt);
      return c.json({ ok: true });
    } catch (err) {
      adminLogger.error("Passkey login verification error: {error}", { error: err });
      return c.json({ error: "Passkey authentication failed" }, 401);
    }
  });

  // Protected admin sub-app with typed AdminVariables and blanket authentication middleware
  const adminApp = new Hono<{ Variables: AdminVariables }>();
  const authMw = requireAdminAuth(dbCtx);

  // Convert POST 3xx redirects into JSON { ok: true, redirectUrl } when client sends X-Solilu-Ajax: 1
  // so client JS can navigate cleanly without leaving compose/edit/settings POSTs in browser history.
  adminApp.use("*", async (c, next) => {
    await next();
    if (
      c.req.method === "POST" &&
      c.req.header("x-solilu-ajax") === "1" &&
      c.res.status >= 300 &&
      c.res.status < 400
    ) {
      const location = c.res.headers.get("location");
      if (location) {
        const headers = new Headers();
        const setCookies =
          typeof c.res.headers.getSetCookie === "function"
            ? c.res.headers.getSetCookie()
            : [];
        for (const cookie of setCookies) {
          headers.append("Set-Cookie", cookie);
        }
        headers.set("Content-Type", "application/json; charset=utf-8");
        headers.set("Cache-Control", "no-store, private");
        c.res = new Response(JSON.stringify({ ok: true, redirectUrl: location }), {
          status: 200,
          headers,
        });
      }
    }
  });

  adminApp.use("*", async (c, next) => {
    const p = c.req.path;
    if (p === "/admin/login" || p === "/admin/setup" || p.startsWith("/admin/auth/")) {
      await next();
      return;
    }
    return authMw(c, next);
  });

  // Dedicated posting screen
  adminApp.get("/compose", async (c) => {
    const session = c.get("adminSession");
    const base = c.get("adminPageBase");
    const replyToId = (c.req.query("replyTo") ?? "").trim();
    const settings = base ? base.settings : await getOrDefaultSiteSettings(dbCtx);

    const [actorRow, replyRows, followBadgeCount] = await Promise.all([
      base
        ? Promise.resolve(base.actorRow)
        : dbCtx.db
            .select()
            .from(actor)
            .limit(1)
            .then((r) => r[0] ?? null),
      replyToId
        ? dbCtx.db
            .select({
              id: posts.id,
              visibility: posts.visibility,
              contentMarkdown: posts.contentMarkdown,
              deletedAt: posts.deletedAt,
            })
            .from(posts)
            .where(eq(posts.id, replyToId))
            .limit(1)
        : Promise.resolve([]),
      getUnreadFollowCount(dbCtx, settings.followersLastSeenAt),
    ]);

    if (!actorRow) {
      return c.text("Actor not initialized. Run pnpm cli init.", 500);
    }

    const replyTarget = replyRows[0] && !replyRows[0].deletedAt ? replyRows[0] : null;
    const returnTo = sanitizeReturnTo(c.req.query("returnTo"), "/");
    const flash = c.req.query("msg");

    return c.html(
      <AdminComposePage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        replyTarget={replyTarget}
        returnTo={returnTo}
        csrfToken={session.csrfToken}
        flashMessage={flash}
        followBadgeCount={followBadgeCount}
      />,
    );
  });

  // Dedicated administration & settings screen
  adminApp.get("/", async (c) => {
    const session = c.get("adminSession");
    const base = c.get("adminPageBase");
    const settings = base ? base.settings : await getOrDefaultSiteSettings(dbCtx);
    const prevFollowersLastSeenAt = settings.followersLastSeenAt;
    const secPurpose = (c.req.header("sec-purpose") ?? "").toLowerCase();
    const isNonViewRequest =
      c.req.method === "HEAD" ||
      secPurpose.includes("prefetch") ||
      secPurpose.includes("prerender") ||
      secPurpose.includes("preview") ||
      (c.req.header("purpose") ?? "").toLowerCase() === "prefetch";

    const [
      actorRow,
      followerCounts,
      [newFollowerCountRow],
      [pendingCountRow],
      followerList,
      pendingRequests,
      blocked,
      blockedActorList,
      registeredPasskeys,
    ] = await Promise.all([
      base
        ? Promise.resolve(base.actorRow)
        : dbCtx.db
            .select()
            .from(actor)
            .limit(1)
            .then((r) => r[0] ?? null),
      dbCtx.db
        .select({ isDead: followers.isDead, value: count() })
        .from(followers)
        .groupBy(followers.isDead),
      dbCtx.db
        .select({ value: count() })
        .from(followers)
        .where(gt(followers.followedAt, prevFollowersLastSeenAt)),
      dbCtx.db.select({ value: count() }).from(followRequests),
      dbCtx.db.select().from(followers).orderBy(desc(followers.followedAt)).limit(200),
      dbCtx.db.select().from(followRequests).orderBy(desc(followRequests.requestedAt)).limit(200),
      dbCtx.db.select().from(blockedDomains).orderBy(desc(blockedDomains.blockedAt)),
      dbCtx.db.select().from(blockedActors).orderBy(desc(blockedActors.blockedAt)),
      dbCtx.db.select().from(passkeys).orderBy(desc(passkeys.createdAt)),
    ]);

    if (!actorRow) {
      return c.text("Actor not initialized. Run pnpm cli init.", 500);
    }

    let activeFollowers = 0;
    let deadFollowers = 0;
    for (const row of followerCounts) {
      if (row.isDead) {
        deadFollowers = Number(row.value ?? 0);
      } else {
        activeFollowers = Number(row.value ?? 0);
      }
    }

    const pendingCount = Number(pendingCountRow?.value ?? 0);
    const newFollowerActorUris: string[] = [];
    for (const f of followerList) {
      if (f.followedAt.getTime() > prevFollowersLastSeenAt.getTime()) {
        newFollowerActorUris.push(f.actorUri);
      }
    }
    const newFollowerCount = Math.max(
      Number(newFollowerCountRow?.value ?? 0),
      newFollowerActorUris.length,
    );

    // Mark displayed new followers as seen atomically & monotonically (preserving Postgres microsecond precision
    // and never swallowing concurrent followers that arrive after this query snapshot).
    if (newFollowerActorUris.length > 0 && !isNonViewRequest) {
      await dbCtx.db
        .update(siteSettings)
        .set({
          followersLastSeenAt: sql`GREATEST(${siteSettings.followersLastSeenAt}, COALESCE((SELECT MAX(${followers.followedAt}) FROM ${followers} WHERE ${inArray(followers.actorUri, newFollowerActorUris)}), ${siteSettings.followersLastSeenAt}))`,
        })
        .where(eq(siteSettings.id, 1));
    }

    const followBadgeCount = isNonViewRequest ? pendingCount + newFollowerCount : pendingCount;
    const flash = c.req.query("msg");

    return c.html(
      <AdminSettingsPage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        followerStats={{
          active: activeFollowers,
          dead: deadFollowers,
          pending: pendingCount,
        }}
        followerList={followerList}
        pendingRequests={pendingRequests}
        newFollowerCount={newFollowerCount}
        newFollowerActorUris={newFollowerActorUris}
        blocked={blocked}
        blockedActorList={blockedActorList}
        registeredPasskeys={registeredPasskeys}
        csrfToken={session.csrfToken}
        flashMessage={flash}
        followBadgeCount={followBadgeCount}
      />,
    );
  });

  adminApp.post("/logout", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }
    await destroyAdminSession(c, config, dbCtx);
    return c.redirect("/");
  });

  // Render live Markdown/HTML formatting preview using the exact same sanitizer as published posts
  adminApp.post("/preview", async (c) => {
    const session = c.get("adminSession");
    if (!verifyCsrfRequest(c, config, session)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { contentMarkdown?: unknown };
    const raw =
      typeof body.contentMarkdown === "string"
        ? normalizeLineEndings(body.contentMarkdown).slice(0, MAX_POST_MARKDOWN_LEN)
        : "";
    const html = raw.trim() ? renderMarkdownToSafeHtml(raw, config.APP_ORIGIN) : "";
    c.header("Cache-Control", "no-store");
    return c.json({ html });
  });

  // Video pre-upload APIs (supports both server-side processing and direct GCS uploads for >20 MiB videos)
  adminApp.post("/media/video/init", async (c) => {
    const session = c.get("adminSession");
    if (!verifyCsrfRequest(c, config, session)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      contentType?: unknown;
      size?: unknown;
      preferDirect?: unknown;
    };
    const contentType =
      typeof body.contentType === "string" ? body.contentType.trim().toLowerCase() : "";
    const size = typeof body.size === "number" ? body.size : Number(body.size);

    if (!ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
      return c.json({ error: "Unsupported video MIME type (expected MP4 or WebM)" }, 400);
    }
    if (!Number.isFinite(size) || size <= 0 || size > MAX_VIDEO_UPLOAD_BYTES) {
      return c.json(
        { error: `Video size must be between 1 byte and ${MAX_VIDEO_UPLOAD_BYTES} bytes` },
        400,
      );
    }

    const ext = contentType === "video/webm" ? "webm" : "mp4";
    const useDirectGcs =
      config.MEDIA_BACKEND === "gcs" &&
      typeof mediaStorage.createDirectUploadUrl === "function" &&
      (size > DIRECT_GCS_UPLOAD_THRESHOLD_BYTES || body.preferDirect === true);

    if (useDirectGcs) {
      try {
        const storageKey = `posts/${uuidv7()}.${ext}`;
        const target = await mediaStorage.createDirectUploadUrl!(
          storageKey,
          contentType,
          config.APP_ORIGIN,
        );
        const uploadTicket = encodeDirectUploadTicket(
          {
            v: 1,
            kind: "direct-upload-ticket",
            actorId: session.actorId,
            exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
            storagePath: target.storagePath,
            mediaType: contentType as "video/mp4" | "video/webm",
          },
          config.APP_ENCRYPTION_KEY,
        );
        return c.json({
          mode: "direct-gcs" as const,
          uploadUrl: target.uploadUrl,
          uploadTicket,
          storagePath: target.storagePath,
          publicUrl: target.publicUrl,
        });
      } catch (err) {
        adminLogger.error("Failed to create direct GCS video upload session: {error}", { error: err });
        if (size > DIRECT_GCS_UPLOAD_THRESHOLD_BYTES) {
          return c.json({ error: "Failed to initialize direct GCS video upload" }, 500);
        }
        // Fall back to server upload for videos small enough for Cloud Run
      }
    }

    return c.json({
      mode: "server" as const,
      uploadUrl: "/admin/media/video/upload",
    });
  });

  adminApp.post("/media/video/upload", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    const submittedCsrf =
      typeof form.csrf_token === "string" ? form.csrf_token : undefined;
    if (!verifyCsrfRequest(c, config, session, submittedCsrf)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const videoFile = form.video;
    if (!(videoFile instanceof File) || videoFile.size === 0) {
      return c.json({ error: "Missing video file" }, 400);
    }

    let processedVideo: Awaited<ReturnType<typeof processUploadedVideo>>;
    try {
      const rawBuf = Buffer.from(await videoFile.arrayBuffer());
      processedVideo = await processUploadedVideo(rawBuf, videoFile.type);
    } catch (err) {
      adminLogger.warn("Video upload validation failed: {error}", { error: err });
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid video file" },
        400,
      );
    }

    let processedPoster: Awaited<ReturnType<typeof processUploadedImage>> | null = null;
    if (form.poster instanceof File && form.poster.size > 0) {
      try {
        const posterBuf = Buffer.from(await form.poster.arrayBuffer());
        processedPoster = await processUploadedImage(posterBuf, form.poster.type);
      } catch (err) {
        adminLogger.warn("Ignoring invalid video poster image: {error}", { error: err });
      }
    }

    const uploadedKeys: string[] = [];
    try {
      const videoKey = `posts/${uuidv7()}.${processedVideo.extension}`;
      const storedVideo = await mediaStorage.put(
        videoKey,
        processedVideo.buffer,
        processedVideo.mediaType,
      );
      uploadedKeys.push(storedVideo.storagePath);

      let posterStoragePath: string | null = null;
      let posterUrl: string | null = null;
      let blurhash: string | null = null;

      if (processedPoster) {
        const posterKey = `posts/${uuidv7()}.${processedPoster.extension}`;
        const storedPoster = await mediaStorage.put(
          posterKey,
          processedPoster.buffer,
          processedPoster.mediaType,
        );
        uploadedKeys.push(storedPoster.storagePath);
        posterStoragePath = storedPoster.storagePath;
        posterUrl = storedPoster.publicUrl;
        blurhash = processedPoster.blurhash;
      }

      const payload: UploadedMediaTokenPayload = {
        v: 1,
        actorId: session.actorId,
        exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
        storagePath: storedVideo.storagePath,
        publicUrl: storedVideo.publicUrl,
        mediaType: processedVideo.mediaType,
        width: processedVideo.width,
        height: processedVideo.height,
        blurhash,
        posterStoragePath,
        posterUrl,
      };

      const token = encodeUploadedMediaToken(payload, config.APP_ENCRYPTION_KEY);
      return c.json({
        token,
        publicUrl: payload.publicUrl,
        posterUrl: payload.posterUrl,
        mediaType: payload.mediaType,
        width: payload.width,
        height: payload.height,
      });
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      adminLogger.error("Failed to store uploaded video: {error}", { error: err });
      return c.json({ error: "Failed to store uploaded video" }, 500);
    }
  });

  adminApp.post("/media/video/complete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    const submittedCsrf =
      typeof form.csrf_token === "string" ? form.csrf_token : undefined;
    if (!verifyCsrfRequest(c, config, session, submittedCsrf)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const rawTicket = String(form.upload_ticket ?? "").trim();
    const ticket = decodeDirectUploadTicket(
      rawTicket,
      session.actorId,
      config.APP_ENCRYPTION_KEY,
    );
    if (!ticket) {
      return c.json({ error: "Invalid or expired upload ticket" }, 400);
    }
    const { storagePath, mediaType } = ticket;

    if (!mediaStorage.getObjectInfo || !mediaStorage.readRange) {
      return c.json({ error: "Direct upload verification is not supported by storage backend" }, 400);
    }

    const info = await mediaStorage.getObjectInfo(storagePath);
    if (!info || info.size <= 0 || info.size > MAX_VIDEO_UPLOAD_BYTES) {
      await mediaStorage.delete(storagePath).catch(() => {});
      return c.json({ error: "Uploaded video is missing or exceeds size limit" }, 400);
    }

    let width = 0;
    let height = 0;
    try {
      if (mediaType === "video/mp4") {
        const inspected = await inspectMp4RangeReader({
          size: info.size,
          async read(start: number, end: number): Promise<Uint8Array> {
            const chunk = await mediaStorage.readRange!(storagePath, start, end);
            if (!chunk) throw new Error("Failed to read MP4 byte range from storage");
            return chunk;
          },
        });
        if (inspected.hasMetadata) {
          throw new Error("MP4 still contains unstripped metadata boxes");
        }
        width = inspected.width;
        height = inspected.height;
      } else {
        const prefixLen = Math.min(info.size, 256 * 1024);
        const prefix = await mediaStorage.readRange(storagePath, 0, prefixLen);
        if (!prefix) throw new Error("Failed to read WebM prefix from storage");
        const inspected = inspectWebmPrefix(prefix);
        width = inspected.width;
        height = inspected.height;
      }
    } catch (err) {
      await mediaStorage.delete(storagePath).catch(() => {});
      adminLogger.warn("Direct video upload verification failed: {error}", { error: err });
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid uploaded video" },
        400,
      );
    }

    let posterStoragePath: string | null = null;
    let posterUrl: string | null = null;
    let blurhash: string | null = null;

    if (form.poster instanceof File && form.poster.size > 0) {
      try {
        const posterBuf = Buffer.from(await form.poster.arrayBuffer());
        const processedPoster = await processUploadedImage(posterBuf, form.poster.type);
        const posterKey = `posts/${uuidv7()}.${processedPoster.extension}`;
        const storedPoster = await mediaStorage.put(
          posterKey,
          processedPoster.buffer,
          processedPoster.mediaType,
        );
        posterStoragePath = storedPoster.storagePath;
        posterUrl = storedPoster.publicUrl;
        blurhash = processedPoster.blurhash;
      } catch (err) {
        adminLogger.warn("Ignoring invalid video poster image: {error}", { error: err });
      }
    }

    const payload: UploadedMediaTokenPayload = {
      v: 1,
      actorId: session.actorId,
      exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
      storagePath,
      publicUrl: info.publicUrl,
      mediaType,
      width,
      height,
      blurhash,
      posterStoragePath,
      posterUrl,
    };

    const token = encodeUploadedMediaToken(payload, config.APP_ENCRYPTION_KEY);
    return c.json({
      token,
      publicUrl: payload.publicUrl,
      posterUrl: payload.posterUrl,
      mediaType: payload.mediaType,
      width: payload.width,
      height: payload.height,
    });
  });

  // Create new post (or self-reply) with optional multiple EXIF-stripped images and/or sanitized videos (up to 4)
  adminApp.post("/posts", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody({ all: true });
    const firstStr = (val: unknown): string => {
      if (Array.isArray(val)) return String(val[0] ?? "");
      return String(val ?? "");
    };

    if (!verifyCsrfRequest(c, config, session, firstStr(form.csrf_token))) {
      return c.text("Invalid CSRF token", 403);
    }

    const [settings, [actorRow]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
    ]);
    const t = getMessages(settings.locale);

    const contentMarkdown = normalizeLineEndings(firstStr(form.content_markdown));
    const cwSummary = firstStr(form.cw_summary).trim() || null;
    const sensitiveVal = firstStr(form.is_sensitive);
    const isSensitive = sensitiveVal === "1" || sensitiveVal === "on";
    const rawVisibility = firstStr(form.visibility);
    const visibility = rawVisibility === "followers" ? "followers" : "public";
    const inReplyToPostId = firstStr(form.in_reply_to_post_id).trim() || null;
    const rawReturnTo = firstStr(form.return_to);
    const composeBackUrl = inReplyToPostId
      ? `/admin/compose?replyTo=${encodeURIComponent(inReplyToPostId)}&msg=`
      : "/admin/compose?msg=";

    if (!actorRow || actorRow.state !== "active") {
      return c.redirect(
        composeBackUrl + encodeURIComponent(t.postingPausedStatus(actorRow?.state ?? "inactive")),
      );
    }

    // Parse pre-uploaded media tokens (from client-side video uploader)
    const rawTokens = Array.isArray(form.uploaded_media_tokens)
      ? form.uploaded_media_tokens.map((v) => String(v ?? ""))
      : form.uploaded_media_tokens !== undefined
        ? [String(form.uploaded_media_tokens ?? "")]
        : [];
    const rawTokenAlts = Array.isArray(form.uploaded_media_alts)
      ? form.uploaded_media_alts.map((v) => String(v ?? ""))
      : form.uploaded_media_alts !== undefined
        ? [String(form.uploaded_media_alts ?? "")]
        : [];

    const preUploadedAttachments: Array<{
      payload: UploadedMediaTokenPayload;
      alt: string;
    }> = [];
    const seenPreUploadedPaths = new Set<string>();
    for (let i = 0; i < rawTokens.length && preUploadedAttachments.length < 4; i++) {
      const tokenStr = rawTokens[i]?.trim();
      if (!tokenStr) continue;
      const decoded = decodeUploadedMediaToken(
        tokenStr,
        session.actorId,
        config.APP_ENCRYPTION_KEY,
      );
      if (!decoded) {
        return c.redirect(composeBackUrl + encodeURIComponent(t.flashInvalidMedia));
      }
      if (seenPreUploadedPaths.has(decoded.storagePath)) continue;
      seenPreUploadedPaths.add(decoded.storagePath);
      preUploadedAttachments.push({ payload: decoded, alt: rawTokenAlts[i] ?? "" });
    }

    const cleanupPreUploadedAttachments = async () => {
      const cleanupKeys: string[] = [];
      for (const pre of preUploadedAttachments) {
        cleanupKeys.push(pre.payload.storagePath);
        if (pre.payload.posterStoragePath) cleanupKeys.push(pre.payload.posterStoragePath);
      }
      if (cleanupKeys.length > 0) {
        await Promise.allSettled(cleanupKeys.map((k) => mediaStorage.delete(k)));
      }
    };

    if (contentMarkdown.length > MAX_POST_MARKDOWN_LEN) {
      await cleanupPreUploadedAttachments();
      return c.redirect(
        composeBackUrl + encodeURIComponent(t.postTooLong(MAX_POST_MARKDOWN_LEN)),
      );
    }

    // Preserve pairing between directly uploaded files (images or videos) and ALT texts before filtering empty slots
    const rawMediaFields = [
      ...(Array.isArray(form.images) ? form.images : form.images ? [form.images] : []),
      ...(Array.isArray(form.image) ? form.image : form.image ? [form.image] : []),
      ...(Array.isArray(form.media) ? form.media : form.media ? [form.media] : []),
    ];
    const rawAlts = Array.isArray(form.image_alts)
      ? form.image_alts.map((v) => String(v ?? ""))
      : form.image_alts !== undefined
        ? [String(form.image_alts ?? "")]
        : form.image_alt !== undefined
          ? [firstStr(form.image_alt)]
          : [];

    const remainingSlots = Math.max(0, 4 - preUploadedAttachments.length);
    const pairedFiles: Array<{ file: File; alt: string }> = [];
    for (let i = 0; i < rawMediaFields.length && pairedFiles.length < remainingSlots; i++) {
      const candidate = rawMediaFields[i];
      if (candidate instanceof File && candidate.size > 0) {
        pairedFiles.push({ file: candidate, alt: rawAlts[i] ?? "" });
      }
    }

    if (!contentMarkdown.trim() && pairedFiles.length === 0 && preUploadedAttachments.length === 0) {
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostEmpty));
    }

    if (inReplyToPostId) {
      const parent = await getPostWithAttachments(dbCtx, inReplyToPostId);
      if (!parent || parent.deletedAt) {
        return c.text("Parent post not found", 404);
      }
    }

    // Process all directly uploaded media in memory before writing anything to storage
    const processedFiles: Array<{
      buffer: Buffer;
      mediaType: string;
      extension: string;
      width: number;
      height: number;
      blurhash: string | null;
      alt: string;
    }> = [];
    try {
      for (const { file, alt } of pairedFiles) {
        const rawBuf = Buffer.from(await file.arrayBuffer());
        if (isVideoMimeType(file.type)) {
          const processed = await processUploadedVideo(rawBuf, file.type);
          processedFiles.push({
            buffer: processed.buffer,
            mediaType: processed.mediaType,
            extension: processed.extension,
            width: processed.width,
            height: processed.height,
            blurhash: null,
            alt,
          });
        } else {
          const processed = await processUploadedImage(rawBuf, file.type);
          processedFiles.push({
            buffer: processed.buffer,
            mediaType: processed.mediaType,
            extension: processed.extension,
            width: processed.width,
            height: processed.height,
            blurhash: processed.blurhash,
            alt,
          });
        }
      }
    } catch (err) {
      adminLogger.warn("Media upload validation failed: {error}", { error: err });
      await cleanupPreUploadedAttachments();
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashInvalidMedia));
    }

    const uploadedKeys: string[] = [];
    for (const pre of preUploadedAttachments) {
      uploadedKeys.push(pre.payload.storagePath);
      if (pre.payload.posterStoragePath) uploadedKeys.push(pre.payload.posterStoragePath);
    }

    const attachments: Array<{
      storagePath: string;
      publicUrl: string;
      mediaType: string;
      altText: string;
      width: number;
      height: number;
      blurhash: string | null;
      posterStoragePath?: string | null;
      posterUrl?: string | null;
    }> = [];

    try {
      for (const item of processedFiles) {
        const storageKey = `posts/${uuidv7()}.${item.extension}`;
        const stored = await mediaStorage.put(storageKey, item.buffer, item.mediaType);
        uploadedKeys.push(stored.storagePath);
        attachments.push({
          storagePath: stored.storagePath,
          publicUrl: stored.publicUrl,
          mediaType: item.mediaType,
          altText: item.alt,
          width: item.width,
          height: item.height,
          blurhash: item.blurhash,
        });
      }

      for (const { payload, alt } of preUploadedAttachments) {
        attachments.push({
          storagePath: payload.storagePath,
          publicUrl: payload.publicUrl,
          mediaType: payload.mediaType,
          altText: alt,
          width: payload.width,
          height: payload.height,
          blurhash: payload.blurhash,
          posterStoragePath: payload.posterStoragePath,
          posterUrl: payload.posterUrl,
        });
      }

      const created = await createAndFederatePost(dbCtx, config, federation, {
        contentMarkdown,
        cwSummary,
        isSensitive,
        visibility,
        inReplyToPostId,
        attachments,
      });

      // Signal client composer to clear its local draft only after confirmed publish
      const draftKey = inReplyToPostId ? `reply:${inReplyToPostId}` : "current";
      setCookie(c, "solilu_clear_draft", draftKey, {
        path: "/",
        maxAge: 120,
        sameSite: "Lax",
        secure: !config.ALLOW_INSECURE_LOCAL_COOKIES,
      });

      if (rawReturnTo) {
        return c.redirect(sanitizeReturnTo(rawReturnTo, "/"));
      }
      if (inReplyToPostId) {
        return c.redirect(`/posts/${created.id}`);
      }
      return c.redirect("/");
    } catch (err) {
      // Clean up any newly uploaded files if DB insert/federation failed
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      adminLogger.error("Failed to publish post: {error}", { error: err });
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostEmpty));
    }
  });

  adminApp.get("/posts/:id/data", async (c) => {
    const post = await getPostWithAttachments(dbCtx, c.req.param("id"));
    if (!post || post.deletedAt) {
      return c.json({ error: "Not found" }, 404);
    }
    c.header("Cache-Control", "no-store, private");
    return c.json({
      id: post.id,
      contentMarkdown: post.contentMarkdown,
      cwSummary: post.cwSummary ?? "",
      isSensitive: post.isSensitive,
      visibility: post.visibility,
      attachmentsCount: post.attachments.length,
      attachments: post.attachments.map((att) => ({
        id: att.id,
        publicUrl: att.publicUrl,
        posterUrl: att.posterUrl ?? null,
        mediaType: att.mediaType,
        altText: att.altText,
      })),
    });
  });

  adminApp.get("/posts/:id/edit", async (c) => {
    const session = c.get("adminSession");
    const base = c.get("adminPageBase");
    const settings = base ? base.settings : await getOrDefaultSiteSettings(dbCtx);
    const [actorRow, post, followBadgeCount] = await Promise.all([
      base
        ? Promise.resolve(base.actorRow)
        : dbCtx.db
            .select()
            .from(actor)
            .limit(1)
            .then((r) => r[0] ?? null),
      getPostWithAttachments(dbCtx, c.req.param("id")),
      getUnreadFollowCount(dbCtx, settings.followersLastSeenAt),
    ]);
    if (!post || post.deletedAt) return c.notFound();
    const returnTo = sanitizeReturnTo(c.req.query("returnTo"), `/posts/${post.id}`);
    return c.html(
      <AdminEditPostPage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        post={post}
        returnTo={returnTo}
        csrfToken={session.csrfToken}
        followBadgeCount={followBadgeCount}
      />,
    );
  });

  adminApp.post("/posts/:id/edit", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody({ all: true });
    const firstStr = (val: unknown): string => {
      if (Array.isArray(val)) return String(val[0] ?? "");
      return String(val ?? "");
    };
    const strList = (val: unknown): string[] => {
      if (Array.isArray(val)) return val.map((v) => String(v ?? ""));
      if (val !== undefined) return [String(val ?? "")];
      return [];
    };

    if (!verifyCsrfRequest(c, config, session, firstStr(form.csrf_token))) {
      return c.text("Invalid CSRF token", 403);
    }

    const postId = c.req.param("id");
    const existing = await getPostWithAttachments(dbCtx, postId);
    if (!existing || existing.deletedAt) {
      return c.notFound();
    }

    const [settings, [actorRow]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
    ]);
    const t = getMessages(settings.locale);

    if (!actorRow || actorRow.state !== "active") {
      return c.text("Cannot update post in current state", 409);
    }

    const contentMarkdown = normalizeLineEndings(firstStr(form.content_markdown));
    const hasAttachmentEdits = firstStr(form.edit_attachments_present) === "1";

    // Parse pre-uploaded media tokens (from client-side video uploader)
    const rawTokens = strList(form.uploaded_media_tokens);
    const rawTokenAlts = strList(form.uploaded_media_alts);
    const preUploadedAttachments: Array<{
      payload: UploadedMediaTokenPayload;
      alt: string;
    }> = [];
    const seenPreUploadedPaths = new Set<string>();
    for (let i = 0; i < rawTokens.length && preUploadedAttachments.length < 4; i++) {
      const tokenStr = rawTokens[i]?.trim();
      if (!tokenStr) continue;
      const decoded = decodeUploadedMediaToken(
        tokenStr,
        session.actorId,
        config.APP_ENCRYPTION_KEY,
      );
      if (!decoded) {
        return c.text(t.flashInvalidMedia, 400);
      }
      if (seenPreUploadedPaths.has(decoded.storagePath)) continue;
      seenPreUploadedPaths.add(decoded.storagePath);
      preUploadedAttachments.push({ payload: decoded, alt: rawTokenAlts[i] ?? "" });
    }

    const cleanupPreUploaded = async () => {
      const keys: string[] = [];
      for (const pre of preUploadedAttachments) {
        keys.push(pre.payload.storagePath);
        if (pre.payload.posterStoragePath) keys.push(pre.payload.posterStoragePath);
      }
      if (keys.length > 0) {
        await Promise.allSettled(keys.map((k) => mediaStorage.delete(k)));
      }
    };

    if (contentMarkdown.length > MAX_POST_MARKDOWN_LEN) {
      await cleanupPreUploaded();
      return c.text(t.postTooLong(MAX_POST_MARKDOWN_LEN), 400);
    }

    let attachmentsUpdate:
      | {
          keep: Array<{ id: string; altText: string }>;
          added: Array<{
            storagePath: string;
            publicUrl: string;
            mediaType: string;
            altText: string;
            width: number;
            height: number;
            blurhash: string | null;
            posterStoragePath?: string | null;
            posterUrl?: string | null;
          }>;
        }
      | undefined;

    const uploadedKeys: string[] = [];

    if (hasAttachmentEdits) {
      const existingAttIdSet = new Set(existing.attachments.map((a) => a.id));
      const rawKeepIds = strList(form.keep_attachment_ids);
      const rawKeepAlts = strList(form.keep_attachment_alts);
      const keptList: Array<{ id: string; altText: string }> = [];
      const seenKeepIds = new Set<string>();
      for (let i = 0; i < rawKeepIds.length && keptList.length < 4; i++) {
        const kid = rawKeepIds[i]?.trim();
        if (!kid || seenKeepIds.has(kid) || !existingAttIdSet.has(kid)) continue;
        seenKeepIds.add(kid);
        keptList.push({ id: kid, altText: rawKeepAlts[i] ?? "" });
      }

      const maxAddedSlots = Math.max(0, 4 - keptList.length);
      const validPreUploaded = preUploadedAttachments.slice(0, maxAddedSlots);
      const droppedPreUploaded = preUploadedAttachments.slice(maxAddedSlots);
      if (droppedPreUploaded.length > 0) {
        const dropKeys: string[] = [];
        for (const d of droppedPreUploaded) {
          dropKeys.push(d.payload.storagePath);
          if (d.payload.posterStoragePath) dropKeys.push(d.payload.posterStoragePath);
        }
        await Promise.allSettled(dropKeys.map((k) => mediaStorage.delete(k)));
      }

      const rawMediaFields = [
        ...(Array.isArray(form.images) ? form.images : form.images ? [form.images] : []),
        ...(Array.isArray(form.image) ? form.image : form.image ? [form.image] : []),
        ...(Array.isArray(form.media) ? form.media : form.media ? [form.media] : []),
      ];
      const rawAlts =
        form.image_alts !== undefined
          ? strList(form.image_alts)
          : form.image_alt !== undefined
            ? [firstStr(form.image_alt)]
            : [];

      const remainingDirectSlots = Math.max(0, maxAddedSlots - validPreUploaded.length);
      const pairedFiles: Array<{ file: File; alt: string }> = [];
      for (let i = 0; i < rawMediaFields.length && pairedFiles.length < remainingDirectSlots; i++) {
        const candidate = rawMediaFields[i];
        if (candidate instanceof File && candidate.size > 0) {
          pairedFiles.push({ file: candidate, alt: rawAlts[i] ?? "" });
        }
      }

      const totalAfter = keptList.length + validPreUploaded.length + pairedFiles.length;
      if (!contentMarkdown.trim() && totalAfter === 0) {
        await cleanupPreUploaded();
        return c.text(t.flashPostEmpty, 400);
      }

      const processedFiles: Array<{
        buffer: Buffer;
        mediaType: string;
        extension: string;
        width: number;
        height: number;
        blurhash: string | null;
        alt: string;
      }> = [];
      try {
        for (const { file, alt } of pairedFiles) {
          const rawBuf = Buffer.from(await file.arrayBuffer());
          if (isVideoMimeType(file.type)) {
            const processed = await processUploadedVideo(rawBuf, file.type);
            processedFiles.push({
              buffer: processed.buffer,
              mediaType: processed.mediaType,
              extension: processed.extension,
              width: processed.width,
              height: processed.height,
              blurhash: null,
              alt,
            });
          } else {
            const processed = await processUploadedImage(rawBuf, file.type);
            processedFiles.push({
              buffer: processed.buffer,
              mediaType: processed.mediaType,
              extension: processed.extension,
              width: processed.width,
              height: processed.height,
              blurhash: processed.blurhash,
              alt,
            });
          }
        }
      } catch (err) {
        adminLogger.warn("Media upload validation failed on edit: {error}", { error: err });
        await cleanupPreUploaded();
        return c.text(t.flashInvalidMedia, 400);
      }

      for (const pre of validPreUploaded) {
        uploadedKeys.push(pre.payload.storagePath);
        if (pre.payload.posterStoragePath) uploadedKeys.push(pre.payload.posterStoragePath);
      }

      const addedList: NonNullable<typeof attachmentsUpdate>["added"] = [];
      try {
        for (const item of processedFiles) {
          const storageKey = `posts/${uuidv7()}.${item.extension}`;
          const stored = await mediaStorage.put(storageKey, item.buffer, item.mediaType);
          uploadedKeys.push(stored.storagePath);
          addedList.push({
            storagePath: stored.storagePath,
            publicUrl: stored.publicUrl,
            mediaType: item.mediaType,
            altText: item.alt,
            width: item.width,
            height: item.height,
            blurhash: item.blurhash,
          });
        }
        for (const { payload, alt } of validPreUploaded) {
          addedList.push({
            storagePath: payload.storagePath,
            publicUrl: payload.publicUrl,
            mediaType: payload.mediaType,
            altText: alt,
            width: payload.width,
            height: payload.height,
            blurhash: payload.blurhash,
            posterStoragePath: payload.posterStoragePath,
            posterUrl: payload.posterUrl,
          });
        }
      } catch (err) {
        await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
        adminLogger.error("Failed to store media on post edit: {error}", { error: err });
        return c.text(t.flashInvalidMedia, 500);
      }

      attachmentsUpdate = { keep: keptList, added: addedList };
    } else if (!contentMarkdown.trim() && existing.attachments.length === 0) {
      return c.text("Post must contain text or at least one image", 400);
    }

    const sensitiveVal = firstStr(form.is_sensitive);
    try {
      await updateAndFederatePost(
        dbCtx,
        config,
        federation,
        postId,
        {
          contentMarkdown,
          cwSummary: firstStr(form.cw_summary).trim() || null,
          isSensitive: sensitiveVal === "1" || sensitiveVal === "on",
          attachmentsUpdate,
        },
        mediaStorage,
      );
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      adminLogger.error("Failed to update post: {error}", { error: err });
      return c.text("Cannot update post in current state", 409);
    }

    const returnTo = sanitizeReturnTo(firstStr(form.return_to), `/posts/${postId}`);
    return c.redirect(returnTo);
  });

  adminApp.post("/posts/:id/like", async (c) => {
    const session = c.get("adminSession");
    if (!verifyCsrfRequest(c, config, session)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }
    const postId = c.req.param("id");
    const result = await toggleSelfLike(dbCtx, config, postId);
    if (!result) {
      return c.json({ error: "Not found" }, 404);
    }
    c.header("Cache-Control", "no-store, private");
    return c.json({ ok: true, liked: result.liked, likeCount: result.likeCount });
  });

  adminApp.post("/posts/:id/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const postId = c.req.param("id");
    const existing = await getPostWithAttachments(dbCtx, postId);
    try {
      await deleteAndFederatePost(dbCtx, config, federation, postId, mediaStorage);
    } catch (err) {
      adminLogger.error("Failed to delete post: {error}", { error: err });
      return c.text("Cannot delete post in current state", 409);
    }

    const requestedReturn = sanitizeReturnTo(String(form.return_to ?? ""), "/");
    let isViewingDeletedPost = false;
    try {
      const parsedReturn = new URL(requestedReturn, "https://solilu.invalid");
      isViewingDeletedPost = parsedReturn.pathname === `/posts/${postId}`;
    } catch {
      isViewingDeletedPost = requestedReturn === `/posts/${postId}`;
    }

    let finalReturn = requestedReturn;
    if (isViewingDeletedPost) {
      const remainingId = existing
        ? await findRemainingThreadPostId(dbCtx, existing)
        : null;
      finalReturn = remainingId ? `/posts/${remainingId}` : "/";
    }
    return c.redirect(finalReturn);
  });

  // Domain blocklist management
  adminApp.post("/blocks", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);

    const domain = normalizeDomainInput(String(form.domain ?? ""));
    const ownHost = new URL(config.APP_ORIGIN).hostname.toLowerCase();
    if (!domain || domain === ownHost) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidDomain));
    }

    const reason = sanitizePlainText(String(form.reason ?? ""), 200);
    await dbCtx.db.transaction(async (tx) => {
      await tx
        .insert(blockedDomains)
        .values({ domain, reason })
        .onConflictDoUpdate({
          target: blockedDomains.domain,
          set: { reason, blockedAt: new Date() },
        });
      // Immediately drop existing followers and pending requests from the blocked domain and its subdomains
      await tx
        .delete(followers)
        .where(or(eq(followers.domain, domain), like(followers.domain, `%.${domain}`)));
      await tx
        .delete(followRequests)
        .where(or(eq(followRequests.domain, domain), like(followRequests.domain, `%.${domain}`)));
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashDomainBlocked(domain)));
  });

  // Follow policy management (auto / manual / closed)
  adminApp.post("/follow-policy", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const rawPolicy = String(form.follow_policy ?? "auto").trim();
    const followPolicy: FollowPolicy =
      rawPolicy === "manual" || rawPolicy === "closed" ? rawPolicy : "auto";

    await dbCtx.db
      .update(actor)
      .set({
        followPolicy,
        updatedAt: new Date(),
      })
      .where(eq(actor.id, session.actorId));

    await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
      adminLogger.warn("Failed to federate follow policy update: {error}", { error: err });
    });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashFollowPolicyUpdated));
  });

  // Approve pending follow request
  adminApp.post("/follow-requests/approve", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const approved = actorUri
      ? await approveFollowRequest(dbCtx, config, federation, actorUri)
      : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" +
        encodeURIComponent(approved ? t.flashFollowRequestApproved : t.flashFollowRequestNotFound),
    );
  });

  // Reject pending follow request
  adminApp.post("/follow-requests/reject", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const rejected = actorUri
      ? await rejectFollowRequest(dbCtx, config, federation, actorUri)
      : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" +
        encodeURIComponent(rejected ? t.flashFollowRequestRejected : t.flashFollowRequestNotFound),
    );
  });

  // Remove existing follower (sends Reject(Follow) and deletes from followers)
  adminApp.post("/followers/remove", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const removed = actorUri ? await removeFollower(dbCtx, config, federation, actorUri) : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" + encodeURIComponent(removed ? t.flashFollowerRemoved : t.flashFollowerNotFound),
    );
  });

  // Account-level blocklist management
  adminApp.post("/actor-blocks", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    const rawTarget = String(form.actor_uri ?? form.account ?? "").trim();
    const reason = sanitizePlainText(String(form.reason ?? ""), 200);
    const localHost = new URL(config.APP_ORIGIN).hostname.toLowerCase();

    const resolved = await resolveActorUriForBlock({
      rawInput: rawTarget,
      localHost,
      allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
      safeFetch: options.remoteFollowFetch,
      validateUrl: options.validateRemoteFollowUrl,
    });

    if (!resolved.ok) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidActorBlock));
    }

    await blockActorAndReject(dbCtx, config, federation, {
      actorUri: resolved.actorUri,
      domain: resolved.domain,
      reason,
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashActorBlocked));
  });

  adminApp.post("/actor-blocks/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    if (actorUri) {
      await dbCtx.db.delete(blockedActors).where(eq(blockedActors.actorUri, actorUri));
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashActorUnblocked));
  });

  adminApp.post("/blocks/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    const domain = normalizeDomainInput(String(form.domain ?? ""));
    if (!domain) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidDomain));
    }
    await dbCtx.db.delete(blockedDomains).where(eq(blockedDomains.domain, domain));
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashDomainUnblocked(domain)));
  });

  // Profile settings (display name, bio, avatar, header)
  adminApp.post("/profile", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const [settings, [prevActor]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).where(eq(actor.id, session.actorId)).limit(1),
    ]);
    const t = getMessages(settings.locale);

    const displayName = sanitizePlainText(String(form.display_name ?? ""), 80);
    const summary = String(form.summary ?? "")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
      .trim()
      .slice(0, 500);

    let processedAvatar: Awaited<ReturnType<typeof processUploadedImage>> | undefined;
    let processedHeader: Awaited<ReturnType<typeof processUploadedImage>> | undefined;
    try {
      if (form.avatar instanceof File && form.avatar.size > 0) {
        processedAvatar = await processUploadedImage(
          Buffer.from(await form.avatar.arrayBuffer()),
          form.avatar.type,
        );
      }
      if (form.header instanceof File && form.header.size > 0) {
        processedHeader = await processUploadedImage(
          Buffer.from(await form.header.arrayBuffer()),
          form.header.type,
        );
      }
    } catch (err) {
      adminLogger.warn("Profile image validation failed: {error}", { error: err });
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidImage));
    }

    let avatarUrl: string | undefined;
    let headerUrl: string | undefined;
    const uploadedKeys: string[] = [];

    try {
      if (processedAvatar) {
        const stored = await mediaStorage.put(
          `profile/avatar-${uuidv7()}.${processedAvatar.extension}`,
          processedAvatar.buffer,
          processedAvatar.mediaType,
        );
        uploadedKeys.push(stored.storagePath);
        avatarUrl = stored.publicUrl;
      }

      if (processedHeader) {
        const stored = await mediaStorage.put(
          `profile/header-${uuidv7()}.${processedHeader.extension}`,
          processedHeader.buffer,
          processedHeader.mediaType,
        );
        uploadedKeys.push(stored.storagePath);
        headerUrl = stored.publicUrl;
      }

      await dbCtx.db
        .update(actor)
        .set({
          ...(displayName ? { displayName } : {}),
          summary,
          ...(avatarUrl ? { avatarUrl } : {}),
          ...(headerUrl ? { headerUrl } : {}),
          updatedAt: new Date(),
        })
        .where(eq(actor.id, session.actorId));
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      throw err;
    }

    // Purge replaced profile images after DB commit
    if (avatarUrl) {
      const oldKey = extractManagedMediaKey(prevActor?.avatarUrl, config, "profile/");
      if (oldKey) await mediaStorage.delete(oldKey).catch(() => {});
    }
    if (headerUrl) {
      const oldKey = extractManagedMediaKey(prevActor?.headerUrl, config, "profile/");
      if (oldKey) await mediaStorage.delete(oldKey).catch(() => {});
    }

    await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
      adminLogger.warn("Failed to federate profile update: {error}", { error: err });
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashProfileUpdated));
  });

  // Fediverse consent signals (discoverable / indexable) in Advanced Settings
  adminApp.post("/federation", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const discoverable = form.discoverable === "1" || form.discoverable === "on";
    const indexable = form.indexable === "1" || form.indexable === "on";

    await dbCtx.db
      .update(actor)
      .set({
        discoverable,
        indexable,
        updatedAt: new Date(),
      })
      .where(eq(actor.id, session.actorId));

    await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
      adminLogger.warn("Failed to federate consent update: {error}", { error: err });
    });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashFederationUpdated));
  });

  // Site settings (name, description, contact email, locale, timezone, color mode, theme color, icon, default visibility)
  adminApp.post("/settings", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const prevSettings = await getOrDefaultSiteSettings(dbCtx);
    const locale = normalizeLocale(String(form.locale ?? prevSettings.locale));
    const t = getMessages(locale);

    const siteName = sanitizePlainText(String(form.site_name ?? ""), 60) || "solilu";
    const siteDescription = sanitizePlainText(String(form.site_description ?? ""), 200);
    const contactEmail = sanitizePlainText(String(form.contact_email ?? ""), 120);
    if (contactEmail && !SIMPLE_EMAIL_REGEX.test(contactEmail)) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidEmail));
    }

    const timezone = normalizeTimezone(
      String(form.timezone ?? ""),
      defaultTimezoneForLocale(locale),
    );
    const rawColorMode = String(form.color_mode ?? "system").trim();
    const colorMode: "system" | "light" | "dark" =
      rawColorMode === "dark" || rawColorMode === "light" ? rawColorMode : "system";
    const themeColorRaw = String(form.theme_color ?? "#22c55e").trim();
    const themeColor = /^#[0-9a-fA-F]{6}$/.test(themeColorRaw) ? themeColorRaw : "#22c55e";
    const defaultVisibility =
      String(form.default_visibility ?? "public") === "followers" ? "followers" : "public";
    const mediaThumbnailSize: MediaThumbnailSize =
      String(form.media_thumbnail_size ?? prevSettings.mediaThumbnailSize ?? "large") === "small"
        ? "small"
        : "large";
    const rawLikeVis = String(
      form.like_count_visibility ?? prevSettings.likeCountVisibility ?? "public",
    ).trim();
    const likeCountVisibility: LikeCountVisibility =
      rawLikeVis === "admin" || rawLikeVis === "hidden" ? rawLikeVis : "public";
    const expandCwByDefault =
      form.expand_cw_by_default === "1" || form.expand_cw_by_default === "on";
    const showSensitiveWithoutCw =
      form.show_sensitive_without_cw === "1" || form.show_sensitive_without_cw === "on";
    const resetSiteIcon = form.reset_site_icon === "1" || form.reset_site_icon === "on";
    const resetSiteAppIcon =
      form.reset_site_app_icon === "1" || form.reset_site_app_icon === "on";

    let processedSiteIcon: Awaited<ReturnType<typeof processUploadedSiteIcon>> | undefined;
    let processedSiteAppIcon: Awaited<ReturnType<typeof processUploadedSiteIcon>> | undefined;
    try {
      if (form.site_icon instanceof File && form.site_icon.size > 0) {
        processedSiteIcon = await processUploadedSiteIcon(
          Buffer.from(await form.site_icon.arrayBuffer()),
          form.site_icon.type,
          { fit: "contain" },
        );
      }
      if (form.site_app_icon instanceof File && form.site_app_icon.size > 0) {
        processedSiteAppIcon = await processUploadedSiteIcon(
          Buffer.from(await form.site_app_icon.arrayBuffer()),
          form.site_app_icon.type,
          { fit: "cover" },
        );
      }
    } catch (err) {
      adminLogger.warn("Site icon validation failed: {error}", { error: err });
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidImage));
    }

    const uploadedKeys: string[] = [];
    let siteIconPatch: { siteIconUrl: string | null; siteIcon512Url: string | null } | undefined;
    let siteAppIconPatch:
      | { siteAppIconUrl: string | null; siteAppIcon512Url: string | null }
      | undefined;

    try {
      if (processedSiteIcon) {
        const iconId = uuidv7();
        const [stored192, stored512] = await Promise.all([
          mediaStorage.put(`site/icon-192-${iconId}.png`, processedSiteIcon.png192, "image/png"),
          mediaStorage.put(`site/icon-512-${iconId}.png`, processedSiteIcon.png512, "image/png"),
        ]);
        uploadedKeys.push(stored192.storagePath, stored512.storagePath);
        siteIconPatch = {
          siteIconUrl: stored192.publicUrl,
          siteIcon512Url: stored512.publicUrl,
        };
      } else if (resetSiteIcon) {
        siteIconPatch = {
          siteIconUrl: null,
          siteIcon512Url: null,
        };
      }

      if (processedSiteAppIcon) {
        const iconId = uuidv7();
        const [stored192, stored512] = await Promise.all([
          mediaStorage.put(
            `site/app-icon-192-${iconId}.png`,
            processedSiteAppIcon.png192,
            "image/png",
          ),
          mediaStorage.put(
            `site/app-icon-512-${iconId}.png`,
            processedSiteAppIcon.png512,
            "image/png",
          ),
        ]);
        uploadedKeys.push(stored192.storagePath, stored512.storagePath);
        siteAppIconPatch = {
          siteAppIconUrl: stored192.publicUrl,
          siteAppIcon512Url: stored512.publicUrl,
        };
      } else if (resetSiteAppIcon) {
        siteAppIconPatch = {
          siteAppIconUrl: null,
          siteAppIcon512Url: null,
        };
      }

      const defaultLegal = getDefaultLegalMarkdown(locale);
      await dbCtx.db
        .insert(siteSettings)
        .values({
          id: 1,
          siteName,
          siteDescription,
          contactEmail,
          locale,
          timezone,
          colorMode,
          themeColor,
          defaultVisibility,
          mediaThumbnailSize,
          likeCountVisibility,
          expandCwByDefault,
          showSensitiveWithoutCw,
          aboutMarkdown: defaultLegal.aboutMarkdown,
          privacyMarkdown: defaultLegal.privacyMarkdown,
          ...(siteIconPatch ?? {}),
          ...(siteAppIconPatch ?? {}),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: siteSettings.id,
          set: {
            siteName,
            siteDescription,
            contactEmail,
            locale,
            timezone,
            colorMode,
            themeColor,
            defaultVisibility,
            mediaThumbnailSize,
            likeCountVisibility,
            expandCwByDefault,
            showSensitiveWithoutCw,
            ...(siteIconPatch ?? {}),
            ...(siteAppIconPatch ?? {}),
            updatedAt: new Date(),
          },
        });
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      throw err;
    }

    // Purge previous custom site icons when replaced or reset
    if (siteIconPatch) {
      const old192 = extractManagedMediaKey(prevSettings.siteIconUrl, config, "site/");
      const old512 = extractManagedMediaKey(prevSettings.siteIcon512Url, config, "site/");
      if (old192) await mediaStorage.delete(old192).catch(() => {});
      if (old512) await mediaStorage.delete(old512).catch(() => {});
    }
    if (siteAppIconPatch) {
      const oldApp192 = extractManagedMediaKey(prevSettings.siteAppIconUrl, config, "site/");
      const oldApp512 = extractManagedMediaKey(prevSettings.siteAppIcon512Url, config, "site/");
      if (oldApp192) await mediaStorage.delete(oldApp192).catch(() => {});
      if (oldApp512) await mediaStorage.delete(oldApp512).catch(() => {});
    }

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashSiteSettingsSaved));
  });

  // Legal pages (About / Terms & Privacy Policy)
  adminApp.post("/legal", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const aboutMarkdown = String(form.about_markdown ?? "").slice(0, MAX_LEGAL_MARKDOWN_LEN);
    const privacyMarkdown = String(form.privacy_markdown ?? "").slice(0, MAX_LEGAL_MARKDOWN_LEN);

    await dbCtx.db
      .insert(siteSettings)
      .values({
        id: 1,
        aboutMarkdown,
        privacyMarkdown,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: siteSettings.id,
        set: {
          aboutMarkdown,
          privacyMarkdown,
          updatedAt: new Date(),
        },
      });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashLegalSaved));
  });

  // Reset About & Privacy Policy to default templates for the current site language
  adminApp.post("/legal/reset", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const locale = normalizeLocale(settings.locale);
    const defaultLegal = getDefaultLegalMarkdown(locale);

    await dbCtx.db
      .insert(siteSettings)
      .values({
        id: 1,
        aboutMarkdown: defaultLegal.aboutMarkdown,
        privacyMarkdown: defaultLegal.privacyMarkdown,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: siteSettings.id,
        set: {
          aboutMarkdown: defaultLegal.aboutMarkdown,
          privacyMarkdown: defaultLegal.privacyMarkdown,
          updatedAt: new Date(),
        },
      });

    const t = getMessages(locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashLegalReset));
  });

  // Delete backup Passkey (atomically prevent removing the last Passkey)
  adminApp.post("/passkeys/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const passkeyId = String(form.passkey_id ?? "").trim();
    const deleted = await dbCtx.db.transaction(async (tx) => {
      const all = await tx.select({ id: passkeys.id }).from(passkeys);
      if (all.length <= 1 || !passkeyId) {
        return false;
      }
      const res = await tx.delete(passkeys).where(eq(passkeys.id, passkeyId)).returning();
      return res.length > 0;
    });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" + encodeURIComponent(deleted ? t.flashPasskeyDeleted : t.flashPasskeyKeepOne),
    );
  });

  app.route("/admin", adminApp);
}
