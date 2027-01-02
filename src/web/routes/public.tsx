import fsSync from "node:fs";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { inArray } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { getUnreadFollowCount } from "../../ap/federation.js";
import {
  countThreadReplies,
  getPostWithAttachments,
  getThreadForPost,
  listPublicPostsPage,
} from "../../ap/posts.js";
import {
  getDomainAndParents,
  parseRemoteFollowInput,
  resolveRemoteSubscribeUrl,
} from "../../ap/remote-follow.js";
import { getAdminSession } from "../../auth/session.js";
import { isFederationActive, type AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor, blockedDomains, siteSettings, type SiteSettingsRow } from "../../db/schema.js";
import { getDefaultLegalMarkdown, getMessages } from "../../i18n/index.js";
import type { MediaStorage } from "../../media/storage.js";
import { hmacActorForLike } from "../../security/crypto.js";
import { renderMarkdownToSafeHtml, sanitizeReturnTo } from "../../security/sanitize.js";
import { PostCard } from "../views/components.js";
import { LegalPage, ThreadPage, TimelinePage, TombstonePage } from "../views/public-pages.js";

export async function getOrDefaultSiteSettings(dbCtx: DatabaseContext): Promise<SiteSettingsRow> {
  const [row] = await dbCtx.db.select().from(siteSettings).limit(1);
  if (row) return row;
  const defaultLegal = getDefaultLegalMarkdown("ja");
  return {
    id: 1,
    siteName: "solilu",
    siteDescription: "Solo ActivityPub microblog",
    siteIconUrl: null,
    siteIcon512Url: null,
    siteAppIconUrl: null,
    siteAppIcon512Url: null,
    locale: "ja",
    timezone: "Asia/Tokyo",
    colorMode: "system",
    themeColor: "#22c55e",
    fontSize: "md",
    defaultVisibility: "public",
    mediaThumbnailSize: "large",
    likeCountVisibility: "public",
    expandCwByDefault: false,
    showSensitiveWithoutCw: false,
    federationEnabled: true,
    followersLastSeenAt: new Date(),
    contactEmail: "",
    aboutMarkdown: defaultLegal.aboutMarkdown,
    privacyMarkdown: defaultLegal.privacyMarkdown,
    updatedAt: new Date(),
  };
}

function parseTimelineQuery(c: Context) {
  const q = (c.req.query("q") ?? "").trim().slice(0, 200);
  const rawFrom = (c.req.query("from") ?? "").trim();
  const rawTo = (c.req.query("to") ?? "").trim();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";
  const sort: "desc" | "asc" = c.req.query("sort") === "asc" ? "asc" : "desc";
  return { q, from, to, sort };
}

function getCurrentRelativeUrl(c: Context): string {
  const url = new URL(c.req.url);
  url.searchParams.delete("partial");
  url.searchParams.delete("cursor");
  const qs = url.searchParams.toString();
  return qs ? `${url.pathname}?${qs}` : url.pathname;
}

export function registerPublicRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
  mediaStorage: MediaStorage,
  options: {
    remoteFollowFetch?: typeof fetch;
    validateRemoteFollowUrl?: (url: string) => Promise<unknown>;
  } = {},
): void {
  const handleTimeline = async (c: Context, activeTag?: string) => {
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);

    if (actorRow?.state === "tombstoned") {
      return c.html(<TombstonePage settings={settings} />, 410);
    }

    const filter = parseTimelineQuery(c);
    const cursor = (c.req.query("cursor") ?? "").trim() || undefined;
    const isPartial = c.req.query("partial") === "1";
    const isAdmin = Boolean(session);
    const federationActive = isFederationActive(settings.federationEnabled, config);
    if (isAdmin) {
      c.header("Cache-Control", "private, no-store");
    }
    const viewerActorHash =
      isAdmin && actorRow
        ? hmacActorForLike(`${config.APP_ORIGIN}/users/${actorRow.username}`, config.APP_ENCRYPTION_KEY)
        : null;

    const [page, followBadgeCount] = await Promise.all([
      listPublicPostsPage(dbCtx, {
        tag: activeTag,
        cursor,
        query: filter.q || undefined,
        fromDate: filter.from || undefined,
        toDate: filter.to || undefined,
        timeZone: settings.timezone,
        sort: filter.sort,
        includeFollowersOnly: isAdmin,
        viewerActorHash,
      }),
      isAdmin && !isPartial && federationActive
        ? getUnreadFollowCount(dbCtx, settings.followersLastSeenAt)
        : Promise.resolve(0),
    ]);
    const returnTo = getCurrentRelativeUrl(c);

    if (isPartial) {
      const html = actorRow
        ? page.posts
            .map((post) =>
              String(
                <PostCard
                  key={post.id}
                  post={post}
                  actorRow={actorRow}
                  origin={config.APP_ORIGIN}
                  locale={settings.locale}
                  timezone={settings.timezone}
                  isAdmin={isAdmin}
                  csrfToken={session?.csrfToken}
                  returnTo={returnTo}
                  expandCwByDefault={settings.expandCwByDefault}
                  showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
                  mediaThumbnailSize={settings.mediaThumbnailSize}
                  likeCountVisibility={settings.likeCountVisibility}
                  federationActive={federationActive}
                  collapseLongPost
                />,
              ),
            )
            .join("")
        : "";
      c.header("Cache-Control", isAdmin ? "private, no-store" : "no-cache");
      return c.json({
        html,
        nextCursor: page.nextCursor,
        count: page.posts.length,
      });
    }

    return c.html(
      <TimelinePage
        settings={settings}
        actorRow={actorRow ?? null}
        posts={page.posts}
        nextCursor={page.nextCursor}
        origin={config.APP_ORIGIN}
        activeTag={activeTag}
        filter={filter}
        returnTo={returnTo}
        isAdmin={isAdmin}
        csrfToken={session?.csrfToken}
        followBadgeCount={followBadgeCount}
        federationActive={federationActive}
      />,
    );
  };

  // Home timeline & hashtag timeline
  app.get("/", (c) => handleTimeline(c));
  app.get("/tags/:tag", (c) => {
    const tag = c.req.param("tag").trim().slice(0, 100).toLowerCase();
    return handleTimeline(c, tag);
  });

  // Actor HTML view (AP JSON-LD is handled first by Fedify middleware)
  app.get("/users/:username", async (c) => {
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.username !== c.req.param("username")) {
      return c.notFound();
    }
    if (actorRow.state === "tombstoned") {
      const settings = await getOrDefaultSiteSettings(dbCtx);
      return c.html(<TombstonePage settings={settings} />, 410);
    }
    return c.redirect("/", 302);
  });

  // JSON partial endpoint for in-place timeline card refresh
  // (Kept under /api/ so Fedify's /posts/{id} ActivityPub content negotiation never intercepts Accept: application/json)
  app.get("/api/posts/:id/card", async (c) => {
    const postId = c.req.param("id");
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);
    if (!actorRow || actorRow.state === "tombstoned") {
      return c.json({ error: "Not found" }, 404);
    }
    const isAdmin = Boolean(session);
    const viewerActorHash = isAdmin
      ? hmacActorForLike(`${config.APP_ORIGIN}/users/${actorRow.username}`, config.APP_ENCRYPTION_KEY)
      : null;
    const post = await getPostWithAttachments(dbCtx, postId, { viewerActorHash });
    if (!post || post.deletedAt || (!isAdmin && post.visibility !== "public")) {
      return c.json({ error: "Not found" }, 404);
    }
    const threadReplyCount = !post.inReplyToPostId
      ? await countThreadReplies(dbCtx, postId, { includeFollowersOnly: isAdmin })
      : 0;
    const cardReturnTo = sanitizeReturnTo(c.req.query("returnTo"), "/");
    const federationActive = isFederationActive(settings.federationEnabled, config);
    const html = String(
      <PostCard
        key={post.id}
        post={{ ...post, threadReplyCount }}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        locale={settings.locale}
        timezone={settings.timezone}
        isAdmin={isAdmin}
        csrfToken={session?.csrfToken}
        returnTo={cardReturnTo}
        expandCwByDefault={settings.expandCwByDefault}
        showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
        mediaThumbnailSize={settings.mediaThumbnailSize}
        likeCountVisibility={settings.likeCountVisibility}
        federationActive={federationActive}
        collapseLongPost
        variant="timeline"
      />,
    );
    c.header("Cache-Control", isAdmin ? "private, no-store" : "no-cache");
    return c.json({ id: post.id, html });
  });

  // Individual post & self-thread expansion (HTML; AP JSON-LD handled by Fedify first)
  app.get("/posts/:id", async (c) => {
    const postId = c.req.param("id");
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);

    if (!actorRow) return c.notFound();
    if (actorRow.state === "tombstoned") {
      return c.html(<TombstonePage settings={settings} />, 410);
    }

    const isAdmin = Boolean(session);
    const federationActive = isFederationActive(settings.federationEnabled, config);
    if (isAdmin) {
      c.header("Cache-Control", "private, no-store");
    }

    const viewerActorHash = isAdmin
      ? hmacActorForLike(`${config.APP_ORIGIN}/users/${actorRow.username}`, config.APP_ENCRYPTION_KEY)
      : null;

    const [thread, followBadgeCount] = await Promise.all([
      getThreadForPost(dbCtx, postId, {
        includeFollowersOnly: isAdmin,
        viewerActorHash,
      }),
      isAdmin && federationActive
        ? getUnreadFollowCount(dbCtx, settings.followersLastSeenAt)
        : Promise.resolve(0),
    ]);
    if (thread.length === 0) {
      return c.notFound();
    }

    return c.html(
      <ThreadPage
        settings={settings}
        actorRow={actorRow}
        threadPosts={thread}
        focusPostId={postId}
        origin={config.APP_ORIGIN}
        returnTo={getCurrentRelativeUrl(c)}
        isAdmin={isAdmin}
        csrfToken={session?.csrfToken}
        followBadgeCount={followBadgeCount}
        federationActive={federationActive}
      />,
    );
  });

  // Strip a leading Markdown heading (# / ##) that duplicates the page title shown in header/h1.
  // For backwards compatibility with older default templates (which began with ## Title followed by ### sections),
  // promote ###+ headings by one level when the remaining document has no # / ## headings.
  const prepareLegalMarkdown = (markdown: string, candidateTitles: string[]): string => {
    let body = markdown;
    const match = body.match(/^\s*#{1,2}[ \t]+([^\r\n]+)(?:\r?\n|$)/);
    let strippedLeading = false;
    if (match) {
      const headingText = match[1]!.replace(/[ \t]+#+\s*$/, "").trim().toLowerCase();
      const normalizedCandidates = candidateTitles.map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (normalizedCandidates.includes(headingText)) {
        body = body.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
        strippedLeading = true;
      }
    }

    if (strippedLeading) {
      const segments = body.split(/(```[\s\S]*?```)/g);
      const hasH1OrH2 = segments.some(
        (seg, idx) => idx % 2 === 0 && /^[ \t]*#{1,2}[ \t]+/m.test(seg),
      );
      const hasH3Plus = segments.some(
        (seg, idx) => idx % 2 === 0 && /^[ \t]*#{3,6}[ \t]+/m.test(seg),
      );
      if (!hasH1OrH2 && hasH3Plus) {
        body = segments
          .map((seg, idx) =>
            idx % 2 === 1
              ? seg
              : seg.replace(/^([ \t]*)#(#{2,5}[ \t]+)/gm, "$1$2"),
          )
          .join("");
      }
    }

    return body;
  };

  // Legal pages (required by SPEC.md Section 2)
  app.get("/about", async (c) => {
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);
    const federationActive = isFederationActive(settings.federationEnabled, config);
    let followBadgeCount = 0;
    if (session) {
      c.header("Cache-Control", "private, no-store");
      if (federationActive) {
        followBadgeCount = await getUnreadFollowCount(dbCtx, settings.followersLastSeenAt);
      }
    }
    const t = getMessages(settings.locale);
    const html = renderMarkdownToSafeHtml(
      prepareLegalMarkdown(settings.aboutMarkdown, [
        t.aboutPageTitle,
        t.aboutPageTitleStandalone,
        t.aboutNav,
        "About This Site",
        "このサイトについて",
      ]),
      config.APP_ORIGIN,
    );
    return c.html(
      <LegalPage
        kind="about"
        title={federationActive ? t.aboutPageTitle : t.aboutPageTitleStandalone}
        headerTitle={t.aboutNav}
        htmlContent={html}
        settings={settings}
        actorRow={actorRow ?? null}
        origin={config.APP_ORIGIN}
        isAdmin={Boolean(session)}
        csrfToken={session?.csrfToken}
        followBadgeCount={followBadgeCount}
        federationActive={federationActive}
      />,
    );
  });

  app.get("/privacy", async (c) => {
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);
    const federationActive = isFederationActive(settings.federationEnabled, config);
    let followBadgeCount = 0;
    if (session) {
      c.header("Cache-Control", "private, no-store");
      if (federationActive) {
        followBadgeCount = await getUnreadFollowCount(dbCtx, settings.followersLastSeenAt);
      }
    }
    const t = getMessages(settings.locale);
    const html = renderMarkdownToSafeHtml(
      prepareLegalMarkdown(settings.privacyMarkdown, [
        t.privacyPageTitle,
        t.privacyNav,
        "Privacy Policy",
        "プライバシーポリシー",
      ]),
      config.APP_ORIGIN,
    );
    return c.html(
      <LegalPage
        kind="privacy"
        title={t.privacyPageTitle}
        headerTitle={t.privacyNav}
        htmlContent={html}
        settings={settings}
        actorRow={actorRow ?? null}
        origin={config.APP_ORIGIN}
        isAdmin={Boolean(session)}
        csrfToken={session?.csrfToken}
        followBadgeCount={followBadgeCount}
        federationActive={federationActive}
      />,
    );
  });

  // Remote Follow (OStatus subscribe) resolver: POST /follow/remote
  app.post("/follow/remote", async (c) => {
    c.header("Cache-Control", "no-store");
    const wantsJson = (c.req.header("accept") ?? "").toLowerCase().includes("application/json");
    const originHeader = c.req.header("origin");
    if (originHeader && originHeader !== config.APP_ORIGIN) {
      return wantsJson ? c.json({ error: "Cross-origin request denied" }, 403) : c.text("Forbidden", 403);
    }
    const [settings, [actorRow]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
    ]);
    const t = getMessages(settings.locale);

    const respondError = (message: string, status: 400 | 403 | 404 | 410 | 422) => {
      if (wantsJson) {
        return c.json({ error: message }, status);
      }
      return c.text(message, status);
    };

    if (!actorRow) {
      return respondError(t.remoteFollowErrorUnavailable, 404);
    }
    if (actorRow.state === "tombstoned") {
      return respondError(t.remoteFollowErrorUnavailable, 410);
    }
    if (!isFederationActive(settings.federationEnabled, config)) {
      return respondError(t.remoteFollowErrorUnavailable, 404);
    }
    if (actorRow.followPolicy === "closed") {
      return respondError(t.remoteFollowErrorClosed, 403);
    }

    let rawAccount = "";
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    if (contentType.includes("application/json")) {
      try {
        const body = (await c.req.json()) as { account?: unknown };
        if (typeof body?.account === "string") {
          rawAccount = body.account;
        }
      } catch {
        return respondError(t.remoteFollowErrorInvalid, 400);
      }
    } else {
      try {
        const form = await c.req.parseBody();
        if (typeof form.account === "string") {
          rawAccount = form.account;
        }
      } catch {
        return respondError(t.remoteFollowErrorInvalid, 400);
      }
    }

    const parsed = parseRemoteFollowInput(rawAccount);
    if (!parsed) {
      return respondError(t.remoteFollowErrorInvalid, 400);
    }

    const localHost = new URL(config.APP_ORIGIN).hostname.toLowerCase();
    if (parsed.domain === localHost) {
      return respondError(t.remoteFollowErrorSelf, 400);
    }

    const inputDomainCandidates = getDomainAndParents(parsed.domain);
    if (inputDomainCandidates.length > 0) {
      const [blocked] = await dbCtx.db
        .select()
        .from(blockedDomains)
        .where(inArray(blockedDomains.domain, inputDomainCandidates))
        .limit(1);
      if (blocked) {
        return respondError(t.remoteFollowErrorBlocked, 403);
      }
    }

    const targetActorUrl = `${config.APP_ORIGIN.replace(/\/+$/, "")}/users/${encodeURIComponent(actorRow.username)}`;
    const result = await resolveRemoteSubscribeUrl({
      domain: parsed.domain,
      acct: parsed.acct,
      targetActorUrl,
      localHost,
      safeFetch: options.remoteFollowFetch,
      validateUrl: options.validateRemoteFollowUrl,
    });

    if (!result.ok) {
      if (result.code === "self_domain") {
        return respondError(t.remoteFollowErrorSelf, 400);
      }
      if (result.code === "ssrf_blocked") {
        return respondError(t.remoteFollowErrorInvalid, 400);
      }
      if (result.code === "network_error") {
        return respondError(t.remoteFollowErrorNetwork, 422);
      }
      return respondError(t.remoteFollowErrorNotFound, 422);
    }

    // Re-check resolved host against blocked domains (in case of delegated lrdd)
    const resolvedDomainCandidates = getDomainAndParents(result.resolvedHost);
    if (resolvedDomainCandidates.length > 0) {
      const [blockedResolved] = await dbCtx.db
        .select()
        .from(blockedDomains)
        .where(inArray(blockedDomains.domain, resolvedDomainCandidates))
        .limit(1);
      if (blockedResolved) {
        return respondError(t.remoteFollowErrorBlocked, 403);
      }
    }

    if (wantsJson) {
      return c.json({ redirectUrl: result.redirectUrl }, 200);
    }
    return c.redirect(result.redirectUrl, 303);
  });

  // Local media serving with HTTP Range (206 Partial Content) support for video playback & seeking
  const serveLocalMedia = async (c: Context) => {
    if (!mediaStorage.getLocalFile && !mediaStorage.getLocalFilePath) {
      return c.notFound();
    }
    const relPath = c.req.path.replace(/^\/media\//, "");
    const ext = relPath.split(".").pop()?.toLowerCase();
    const mime =
      ext === "webp"
        ? "image/webp"
        : ext === "png"
          ? "image/png"
          : ext === "jpg" || ext === "jpeg"
            ? "image/jpeg"
            : ext === "avif"
              ? "image/avif"
              : ext === "mp4"
                ? "video/mp4"
                : ext === "webm"
                  ? "video/webm"
                  : "application/octet-stream";

    const isHead = c.req.method === "HEAD";
    const rangeHeader = c.req.header("range");

    const fullPath = mediaStorage.getLocalFilePath?.(relPath);
    if (fullPath) {
      let fileSize: number;
      try {
        const st = await fs.stat(fullPath);
        if (!st.isFile()) return c.notFound();
        fileSize = st.size;
      } catch {
        return c.notFound();
      }

      const baseHeaders = new Headers({
        "Content-Type": mime,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
      });

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match || (!match[1] && !match[2])) {
          baseHeaders.set("Content-Range", `bytes */${fileSize}`);
          return new Response(null, { status: 416, headers: baseHeaders });
        }

        let start: number;
        let end: number;
        if (!match[1]) {
          // Suffix range: bytes=-N
          const suffix = Number(match[2]);
          if (!Number.isFinite(suffix) || suffix <= 0) {
            baseHeaders.set("Content-Range", `bytes */${fileSize}`);
            return new Response(null, { status: 416, headers: baseHeaders });
          }
          start = Math.max(0, fileSize - suffix);
          end = fileSize - 1;
        } else {
          start = Number(match[1]);
          end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
        }

        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start >= fileSize ||
          start > end
        ) {
          baseHeaders.set("Content-Range", `bytes */${fileSize}`);
          return new Response(null, { status: 416, headers: baseHeaders });
        }

        const chunkLen = end - start + 1;
        baseHeaders.set("Content-Range", `bytes ${start}-${end}/${fileSize}`);
        baseHeaders.set("Content-Length", String(chunkLen));
        if (isHead) {
          return new Response(null, { status: 206, headers: baseHeaders });
        }
        const stream = Readable.toWeb(
          fsSync.createReadStream(fullPath, { start, end }),
        ) as ReadableStream;
        return new Response(stream, { status: 206, headers: baseHeaders });
      }

      baseHeaders.set("Content-Length", String(fileSize));
      if (isHead) {
        return new Response(null, { status: 200, headers: baseHeaders });
      }
      const stream = Readable.toWeb(fsSync.createReadStream(fullPath)) as ReadableStream;
      return new Response(stream, { status: 200, headers: baseHeaders });
    }

    // Fallback for custom MediaStorage implementations exposing only getLocalFile()
    const buf = await mediaStorage.getLocalFile?.(relPath);
    if (!buf) return c.notFound();
    c.header("Content-Type", mime);
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    c.header("Accept-Ranges", "bytes");
    if (isHead) {
      c.header("Content-Length", String(buf.length));
      return c.body(null, 200);
    }
    return c.body(new Uint8Array(buf));
  };

  app.get("/media/*", serveLocalMedia);
  app.on("HEAD", "/media/*", serveLocalMedia);
}
