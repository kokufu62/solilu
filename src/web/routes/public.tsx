import type { Context, Hono } from "hono";
import { getThreadForPost, listPublicPostsPage } from "../../ap/posts.js";
import { getAdminSession } from "../../auth/session.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor, siteSettings, type SiteSettingsRow } from "../../db/schema.js";
import { getDefaultLegalMarkdown, getMessages } from "../../i18n/index.js";
import type { MediaStorage } from "../../media/storage.js";
import { renderMarkdownToSafeHtml } from "../../security/sanitize.js";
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
    locale: "ja",
    timezone: "Asia/Tokyo",
    colorMode: "system",
    themeColor: "#22c55e",
    defaultVisibility: "public",
    showSensitiveWithoutCw: false,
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
    if (isAdmin) {
      c.header("Cache-Control", "private, no-store");
    }

    const page = await listPublicPostsPage(dbCtx, {
      tag: activeTag,
      cursor,
      query: filter.q || undefined,
      fromDate: filter.from || undefined,
      toDate: filter.to || undefined,
      timeZone: settings.timezone,
      sort: filter.sort,
      includeFollowersOnly: isAdmin,
    });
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
                  showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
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
    if (isAdmin) {
      c.header("Cache-Control", "private, no-store");
    }
    const thread = await getThreadForPost(dbCtx, postId, {
      includeFollowersOnly: isAdmin,
    });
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
      />,
    );
  });

  // Legal pages (required by SPEC.md Section 2)
  app.get("/about", async (c) => {
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);
    if (session) {
      c.header("Cache-Control", "private, no-store");
    }
    const t = getMessages(settings.locale);
    const html = renderMarkdownToSafeHtml(settings.aboutMarkdown, config.APP_ORIGIN);
    return c.html(
      <LegalPage
        kind="about"
        title={t.aboutPageTitle}
        htmlContent={html}
        settings={settings}
        actorRow={actorRow ?? null}
        origin={config.APP_ORIGIN}
        isAdmin={Boolean(session)}
      />,
    );
  });

  app.get("/privacy", async (c) => {
    const [settings, [actorRow], session] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).limit(1),
      getAdminSession(c, dbCtx),
    ]);
    if (session) {
      c.header("Cache-Control", "private, no-store");
    }
    const t = getMessages(settings.locale);
    const html = renderMarkdownToSafeHtml(settings.privacyMarkdown, config.APP_ORIGIN);
    return c.html(
      <LegalPage
        kind="privacy"
        title={t.privacyPageTitle}
        htmlContent={html}
        settings={settings}
        actorRow={actorRow ?? null}
        origin={config.APP_ORIGIN}
        isAdmin={Boolean(session)}
      />,
    );
  });

  // Local media serving (used when MEDIA_BACKEND=local)
  app.get("/media/*", async (c) => {
    if (!mediaStorage.getLocalFile) {
      return c.notFound();
    }
    const relPath = c.req.path.replace(/^\/media\//, "");
    const buf = await mediaStorage.getLocalFile(relPath);
    if (!buf) return c.notFound();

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
              : "application/octet-stream";

    c.header("Content-Type", mime);
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    return c.body(new Uint8Array(buf));
  });
}
