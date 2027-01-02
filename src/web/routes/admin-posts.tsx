import { eq } from "drizzle-orm";
import { setCookie } from "hono/cookie";
import { getUnreadFollowCount } from "../../ap/federation.js";
import {
  createAndFederatePost,
  deleteAndFederatePost,
  findRemainingThreadPostId,
  getPostWithAttachments,
  MAX_POST_MARKDOWN_LEN,
  toggleSelfLike,
  updateAndFederatePost,
} from "../../ap/posts.js";
import { verifyCsrfRequest } from "../../auth/session.js";
import { isFederationActive } from "../../config.js";
import { actor, posts } from "../../db/schema.js";
import { getMessages } from "../../i18n/index.js";
import { renderMarkdownToSafeHtml, sanitizeReturnTo } from "../../security/sanitize.js";
import { AdminComposePage, AdminEditPostPage } from "../views/admin-pages.js";
import {
  adminLogger,
  collectPreUploadedStorageKeys,
  deleteStorageKeysQuietly,
  extractPairedDirectMediaFiles,
  firstStr,
  normalizeLineEndings,
  parsePreUploadedAttachments,
  processDirectMediaFiles,
  resolveAdminPageBase,
  storeProcessedAndPreUploadedMedia,
  strList,
  type AdminHono,
  type AdminRouteDeps,
  type StoredPostAttachmentInput,
} from "./admin-helpers.js";
import { getOrDefaultSiteSettings } from "./public.js";

export function registerAdminPostRoutes(adminApp: AdminHono, deps: AdminRouteDeps): void {
  const { dbCtx, config, federation, mediaStorage } = deps;

  // Dedicated posting screen
  adminApp.get("/compose", async (c) => {
    const session = c.get("adminSession");
    const replyToId = (c.req.query("replyTo") ?? "").trim();
    const { settings, actorRow } = await resolveAdminPageBase(c, dbCtx);
    const federationActive = isFederationActive(settings.federationEnabled, config);

    const [replyRows, followBadgeCount] = await Promise.all([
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
      federationActive
        ? getUnreadFollowCount(dbCtx, settings.followersLastSeenAt)
        : Promise.resolve(0),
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
        federationActive={federationActive}
      />,
    );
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

  // Create new post (or self-reply) with optional multiple EXIF-stripped images and/or sanitized videos (up to 4)
  adminApp.post("/posts", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody({ all: true });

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

    const parsedPre = await parsePreUploadedAttachments(
      form,
      session.actorId,
      config.APP_ENCRYPTION_KEY,
      mediaStorage,
    );
    if (!parsedPre.ok) {
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashInvalidMedia));
    }
    const preUploadedAttachments = parsedPre.items;
    const cleanupPreUploaded = () =>
      deleteStorageKeysQuietly(mediaStorage, collectPreUploadedStorageKeys(preUploadedAttachments));

    if (contentMarkdown.length > MAX_POST_MARKDOWN_LEN) {
      await cleanupPreUploaded();
      return c.redirect(composeBackUrl + encodeURIComponent(t.postTooLong(MAX_POST_MARKDOWN_LEN)));
    }

    const remainingSlots = Math.max(0, 4 - preUploadedAttachments.length);
    const pairedFiles = extractPairedDirectMediaFiles(form, remainingSlots);

    if (!contentMarkdown.trim() && pairedFiles.length === 0 && preUploadedAttachments.length === 0) {
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostEmpty));
    }

    if (inReplyToPostId) {
      const parent = await getPostWithAttachments(dbCtx, inReplyToPostId, {
        includeLikeCounts: false,
      });
      if (!parent || parent.deletedAt) {
        await cleanupPreUploaded();
        return c.text("Parent post not found", 404);
      }
    }

    let processedFiles;
    try {
      processedFiles = await processDirectMediaFiles(pairedFiles);
    } catch (err) {
      adminLogger.warn("Media upload validation failed: {error}", { error: err });
      await cleanupPreUploaded();
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashInvalidMedia));
    }

    let uploadedKeys: string[] = [];
    try {
      const stored = await storeProcessedAndPreUploadedMedia(
        mediaStorage,
        processedFiles,
        preUploadedAttachments,
      );
      uploadedKeys = stored.uploadedKeys;

      const created = await createAndFederatePost(dbCtx, config, federation, {
        contentMarkdown,
        cwSummary,
        isSensitive,
        visibility,
        inReplyToPostId,
        attachments: stored.attachments,
      });

      // Signal client composer to clear its local draft only after confirmed publish
      const draftKey = inReplyToPostId ? `reply:${inReplyToPostId}` : "current";
      setCookie(c, "solilu_clear_draft", draftKey, {
        path: "/",
        maxAge: 120,
        sameSite: "Lax",
        secure: config.APP_ORIGIN.startsWith("https://") && !config.ALLOW_INSECURE_LOCAL_COOKIES,
      });

      if (rawReturnTo) {
        return c.redirect(sanitizeReturnTo(rawReturnTo, "/"));
      }
      if (inReplyToPostId) {
        return c.redirect(`/posts/${created.id}`);
      }
      return c.redirect("/");
    } catch (err) {
      await deleteStorageKeysQuietly(mediaStorage, uploadedKeys);
      adminLogger.error("Failed to publish post: {error}", { error: err });
      return c.redirect(composeBackUrl + encodeURIComponent(t.flashPostFailed));
    }
  });

  adminApp.get("/posts/:id/data", async (c) => {
    const post = await getPostWithAttachments(dbCtx, c.req.param("id"), {
      includeLikeCounts: false,
    });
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
    const { settings, actorRow } = await resolveAdminPageBase(c, dbCtx);
    const federationActive = isFederationActive(settings.federationEnabled, config);
    const [post, followBadgeCount] = await Promise.all([
      getPostWithAttachments(dbCtx, c.req.param("id"), { includeLikeCounts: false }),
      federationActive
        ? getUnreadFollowCount(dbCtx, settings.followersLastSeenAt)
        : Promise.resolve(0),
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
        federationActive={federationActive}
      />,
    );
  });

  adminApp.post("/posts/:id/edit", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody({ all: true });

    if (!verifyCsrfRequest(c, config, session, firstStr(form.csrf_token))) {
      return c.text("Invalid CSRF token", 403);
    }

    const postId = c.req.param("id");
    const existing = await getPostWithAttachments(dbCtx, postId, { includeLikeCounts: false });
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

    const parsedPre = await parsePreUploadedAttachments(
      form,
      session.actorId,
      config.APP_ENCRYPTION_KEY,
      mediaStorage,
    );
    if (!parsedPre.ok) {
      return c.text(t.flashInvalidMedia, 400);
    }
    const preUploadedAttachments = parsedPre.items;
    const cleanupPreUploaded = () =>
      deleteStorageKeysQuietly(mediaStorage, collectPreUploadedStorageKeys(preUploadedAttachments));

    if (contentMarkdown.length > MAX_POST_MARKDOWN_LEN) {
      await cleanupPreUploaded();
      return c.text(t.postTooLong(MAX_POST_MARKDOWN_LEN), 400);
    }

    let attachmentsUpdate:
      | {
          keep: Array<{ id: string; altText: string }>;
          added: StoredPostAttachmentInput[];
        }
      | undefined;
    let uploadedKeys: string[] = [];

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
        await deleteStorageKeysQuietly(
          mediaStorage,
          collectPreUploadedStorageKeys(droppedPreUploaded),
        );
      }

      const remainingDirectSlots = Math.max(0, maxAddedSlots - validPreUploaded.length);
      const pairedFiles = extractPairedDirectMediaFiles(form, remainingDirectSlots);

      const totalAfter = keptList.length + validPreUploaded.length + pairedFiles.length;
      if (!contentMarkdown.trim() && totalAfter === 0) {
        await cleanupPreUploaded();
        return c.text(t.flashPostEmpty, 400);
      }

      let processedFiles;
      try {
        processedFiles = await processDirectMediaFiles(pairedFiles);
      } catch (err) {
        adminLogger.warn("Media upload validation failed on edit: {error}", { error: err });
        await cleanupPreUploaded();
        return c.text(t.flashInvalidMedia, 400);
      }

      try {
        const stored = await storeProcessedAndPreUploadedMedia(
          mediaStorage,
          processedFiles,
          validPreUploaded,
        );
        uploadedKeys = stored.uploadedKeys;
        attachmentsUpdate = { keep: keptList, added: stored.attachments };
      } catch (err) {
        adminLogger.error("Failed to store media on post edit: {error}", { error: err });
        return c.text(t.flashInvalidMedia, 500);
      }
    } else {
      await cleanupPreUploaded();
      if (!contentMarkdown.trim() && existing.attachments.length === 0) {
        return c.text(t.flashPostEmpty, 400);
      }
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
      await deleteStorageKeysQuietly(mediaStorage, uploadedKeys);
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
    const existing = await getPostWithAttachments(dbCtx, postId, { includeLikeCounts: false });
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
      const remainingId = existing ? await findRemainingThreadPostId(dbCtx, existing) : null;
      finalReturn = remainingId ? `/posts/${remainingId}` : "/";
    }
    return c.redirect(finalReturn);
  });
}
