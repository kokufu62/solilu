import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { count, desc, eq, like, or } from "drizzle-orm";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { uuidv7 } from "uuidv7";
import { federateActorProfileUpdate, type AppFederation } from "../../ap/federation.js";
import {
  createAndFederatePost,
  deleteAndFederatePost,
  getPostWithAttachments,
  updateAndFederatePost,
} from "../../ap/posts.js";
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
  blockedDomains,
  followers,
  passkeys,
  siteSettings,
} from "../../db/schema.js";
import {
  defaultTimezoneForLocale,
  getDefaultLegalMarkdown,
  getMessages,
  normalizeLocale,
  normalizeTimezone,
} from "../../i18n/index.js";
import { processUploadedImage, processUploadedSiteIcon } from "../../media/processor.js";
import type { MediaStorage } from "../../media/storage.js";
import { sanitizePlainText } from "../../security/sanitize.js";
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
const MAX_POST_MARKDOWN_LEN = 10_000;
const MAX_LEGAL_MARKDOWN_LEN = 50_000;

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

export function registerAdminRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  mediaStorage: MediaStorage,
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
      console.error("[solilu] Passkey registration options error:", err);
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
      console.error("[solilu] Passkey registration verification error:", err);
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
      console.error("[solilu] Passkey login options error:", err);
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
      console.error("[solilu] Passkey login verification error:", err);
      return c.json({ error: "Passkey authentication failed" }, 401);
    }
  });

  // Protected admin sub-app with typed AdminVariables and blanket authentication middleware
  const adminApp = new Hono<{ Variables: AdminVariables }>();
  const authMw = requireAdminAuth(dbCtx);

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
    const [settings, [actorRow]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
    ]);

    if (!actorRow) {
      return c.text("Actor not initialized. Run pnpm cli init.", 500);
    }

    const replyToId = c.req.query("replyTo");
    const replyTarget = replyToId ? await getPostWithAttachments(dbCtx, replyToId) : null;
    const returnTo = sanitizeReturnTo(c.req.query("returnTo"), "/");
    const flash = c.req.query("msg");

    return c.html(
      <AdminComposePage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        replyTarget={replyTarget && !replyTarget.deletedAt ? replyTarget : null}
        returnTo={returnTo}
        csrfToken={session.csrfToken}
        flashMessage={flash}
      />,
    );
  });

  // Dedicated administration & settings screen
  adminApp.get("/", async (c) => {
    const session = c.get("adminSession");
    const [
      settings,
      [actorRow],
      [activeCount],
      [deadCount],
      blocked,
      registeredPasskeys,
    ] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      dbCtx.db.select({ value: count() }).from(followers).where(eq(followers.isDead, false)),
      dbCtx.db.select({ value: count() }).from(followers).where(eq(followers.isDead, true)),
      dbCtx.db.select().from(blockedDomains).orderBy(desc(blockedDomains.blockedAt)),
      dbCtx.db.select().from(passkeys).orderBy(desc(passkeys.createdAt)),
    ]);

    if (!actorRow) {
      return c.text("Actor not initialized. Run pnpm cli init.", 500);
    }

    const flash = c.req.query("msg");

    return c.html(
      <AdminSettingsPage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        followerStats={{
          active: Number(activeCount?.value ?? 0),
          dead: Number(deadCount?.value ?? 0),
        }}
        blocked={blocked}
        registeredPasskeys={registeredPasskeys}
        csrfToken={session.csrfToken}
        flashMessage={flash}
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

  // Create new post (or self-reply) with optional multiple EXIF-stripped image uploads (up to 4)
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

    const contentMarkdown = firstStr(form.content_markdown).slice(0, MAX_POST_MARKDOWN_LEN);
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

    // Preserve pairing between uploaded files and ALT texts before filtering empty slots
    const rawImageFields = [
      ...(Array.isArray(form.images) ? form.images : form.images ? [form.images] : []),
      ...(Array.isArray(form.image) ? form.image : form.image ? [form.image] : []),
    ];
    const rawAlts = Array.isArray(form.image_alts)
      ? form.image_alts.map((v) => String(v ?? ""))
      : form.image_alts !== undefined
        ? [String(form.image_alts ?? "")]
        : form.image_alt !== undefined
          ? [firstStr(form.image_alt)]
          : [];

    const pairedImages: Array<{ file: File; alt: string }> = [];
    for (let i = 0; i < rawImageFields.length && pairedImages.length < 4; i++) {
      const candidate = rawImageFields[i];
      if (candidate instanceof File && candidate.size > 0) {
        pairedImages.push({ file: candidate, alt: rawAlts[i] ?? "" });
      }
    }

    if (!contentMarkdown.trim() && pairedImages.length === 0) {
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostEmpty));
    }

    if (inReplyToPostId) {
      const parent = await getPostWithAttachments(dbCtx, inReplyToPostId);
      if (!parent || parent.deletedAt) {
        return c.text("Parent post not found", 404);
      }
    }

    // Process all images in memory before writing anything to storage
    const processedImages: Array<{
      processed: Awaited<ReturnType<typeof processUploadedImage>>;
      alt: string;
    }> = [];
    try {
      for (const { file, alt } of pairedImages) {
        const rawBuf = Buffer.from(await file.arrayBuffer());
        const processed = await processUploadedImage(rawBuf, file.type);
        processedImages.push({ processed, alt });
      }
    } catch (err) {
      console.warn("[solilu] Image upload validation failed:", err);
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashInvalidImage));
    }

    const uploadedKeys: string[] = [];
    const attachments: Array<{
      storagePath: string;
      publicUrl: string;
      mediaType: string;
      altText: string;
      width: number;
      height: number;
      blurhash: string | null;
    }> = [];

    try {
      for (const { processed, alt } of processedImages) {
        const storageKey = `posts/${uuidv7()}.${processed.extension}`;
        const stored = await mediaStorage.put(storageKey, processed.buffer, processed.mediaType);
        uploadedKeys.push(stored.storagePath);
        attachments.push({
          storagePath: stored.storagePath,
          publicUrl: stored.publicUrl,
          mediaType: processed.mediaType,
          altText: alt,
          width: processed.width,
          height: processed.height,
          blurhash: processed.blurhash,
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
      console.error("[solilu] Failed to publish post:", err);
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostEmpty));
    }
  });

  adminApp.get("/posts/:id/edit", async (c) => {
    const session = c.get("adminSession");
    const [settings, [actorRow], post] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getPostWithAttachments(dbCtx, c.req.param("id")),
    ]);
    if (!post || post.deletedAt) return c.notFound();
    const returnTo = sanitizeReturnTo(c.req.query("returnTo"), `/posts/${post.id}`);
    return c.html(
      <AdminEditPostPage
        settings={settings}
        actorRow={actorRow ?? null}
        origin={config.APP_ORIGIN}
        post={post}
        returnTo={returnTo}
        csrfToken={session.csrfToken}
      />,
    );
  });

  adminApp.post("/posts/:id/edit", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const postId = c.req.param("id");
    const existing = await getPostWithAttachments(dbCtx, postId);
    if (!existing || existing.deletedAt) {
      return c.notFound();
    }

    const contentMarkdown = String(form.content_markdown ?? "").slice(0, MAX_POST_MARKDOWN_LEN);
    if (!contentMarkdown.trim() && existing.attachments.length === 0) {
      return c.text("Post must contain text or at least one image", 400);
    }

    try {
      await updateAndFederatePost(dbCtx, config, federation, postId, {
        contentMarkdown,
        cwSummary: String(form.cw_summary ?? "").trim() || null,
        isSensitive: form.is_sensitive === "1" || form.is_sensitive === "on",
      });
    } catch (err) {
      console.error("[solilu] Failed to update post:", err);
      return c.text("Cannot update post in current state", 409);
    }

    const returnTo = sanitizeReturnTo(String(form.return_to ?? ""), `/posts/${postId}`);
    return c.redirect(returnTo);
  });

  adminApp.post("/posts/:id/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const postId = c.req.param("id");
    try {
      await deleteAndFederatePost(dbCtx, config, federation, postId, mediaStorage);
    } catch (err) {
      console.error("[solilu] Failed to delete post:", err);
      return c.text("Cannot delete post in current state", 409);
    }

    const requestedReturn = sanitizeReturnTo(String(form.return_to ?? ""), "/");
    // If deleting the exact post currently being viewed, fall back to timeline to avoid 404
    const finalReturn = requestedReturn === `/posts/${postId}` ? "/" : requestedReturn;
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
      // Immediately drop existing followers from the blocked domain and its subdomains
      await tx
        .delete(followers)
        .where(or(eq(followers.domain, domain), like(followers.domain, `%.${domain}`)));
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashDomainBlocked(domain)));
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
      console.warn("[solilu] Profile image validation failed:", err);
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
      console.warn("[solilu] Failed to federate profile update:", err);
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
      console.warn("[solilu] Failed to federate consent update:", err);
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
    const showSensitiveWithoutCw =
      form.show_sensitive_without_cw === "1" || form.show_sensitive_without_cw === "on";
    const resetSiteIcon = form.reset_site_icon === "1" || form.reset_site_icon === "on";

    let processedSiteIcon: Awaited<ReturnType<typeof processUploadedSiteIcon>> | undefined;
    if (form.site_icon instanceof File && form.site_icon.size > 0) {
      try {
        processedSiteIcon = await processUploadedSiteIcon(
          Buffer.from(await form.site_icon.arrayBuffer()),
          form.site_icon.type,
        );
      } catch (err) {
        console.warn("[solilu] Site icon validation failed:", err);
        return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidImage));
      }
    }

    const uploadedKeys: string[] = [];
    let siteIconPatch: { siteIconUrl: string | null; siteIcon512Url: string | null } | undefined;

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
          showSensitiveWithoutCw,
          aboutMarkdown: defaultLegal.aboutMarkdown,
          privacyMarkdown: defaultLegal.privacyMarkdown,
          ...(siteIconPatch ?? {}),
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
            showSensitiveWithoutCw,
            ...(siteIconPatch ?? {}),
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
