import type { Context, Hono } from "hono";
import { listPublicPosts, type PostWithAttachments } from "../../ap/posts.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor, siteSettings } from "../../db/schema.js";

function escapeXml(str: string): string {
  // Strip XML 1.0 illegal control characters before escaping entities
  return str
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildFeedTitle(post: PostWithAttachments): string {
  if (post.cwSummary) {
    return `[CW: ${post.cwSummary}]`;
  }
  const firstLine = post.contentMarkdown.split("\n")[0] ?? "";
  // Slice by Unicode code points so surrogate pairs (emoji, etc.) are never split mid-pair
  return Array.from(firstLine).slice(0, 60).join("") || "Post";
}

function buildFeedEntryHtml(post: PostWithAttachments): string {
  const mediaHtml =
    post.attachments.length > 0
      ? post.attachments
          .map((att) => {
            if (att.mediaType.toLowerCase().startsWith("video/")) {
              const posterAttr = att.posterUrl ? ` poster="${escapeXml(att.posterUrl)}"` : "";
              const label = att.altText ? escapeXml(att.altText) : "Video";
              return `<p><video controls preload="metadata" src="${escapeXml(att.publicUrl)}"${posterAttr}><a href="${escapeXml(att.publicUrl)}">${label}</a></video></p>`;
            }
            return `<p><img src="${escapeXml(att.publicUrl)}" alt="${escapeXml(att.altText)}" /></p>`;
          })
          .join("")
      : "";
  const fullBody = `${post.contentHtml}${mediaHtml}`;
  if (post.cwSummary && post.cwSummary.trim().length > 0) {
    return `<details><summary>CW: ${escapeXml(post.cwSummary.trim())}</summary>${fullBody}</details>`;
  }
  return fullBody;
}

export function registerFeedRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
): void {
  const loadFeedData = async () => {
    const [[settings], [actorRow]] = await Promise.all([
      dbCtx.db.select().from(siteSettings).limit(1),
      dbCtx.db.select().from(actor).limit(1),
    ]);
    if (actorRow?.state === "tombstoned") {
      return { tombstoned: true as const };
    }
    const items = await listPublicPosts(dbCtx, {
      limit: 30,
      includeThreadReplyCounts: false,
      includeLikeCounts: false,
    });
    return {
      tombstoned: false as const,
      settings,
      actorRow,
      items,
      siteName: settings?.siteName || "solilu",
    };
  };

  const handleAtom = async (c: Context) => {
    const data = await loadFeedData();
    if (data.tombstoned) {
      return c.text("Gone", 410);
    }
    const { settings, actorRow, items, siteName } = data;
    const latestMs = items.reduce(
      (max, p) => Math.max(max, (p.updatedAt ?? p.publishedAt).getTime()),
      0,
    );
    const updated = latestMs > 0 ? new Date(latestMs).toISOString() : new Date().toISOString();
    const selfPath = c.req.path === "/atom.xml" ? "/atom.xml" : "/feed.xml";

    const entries = items
      .map((post) => {
        const title = buildFeedTitle(post);
        const postUrl = `${config.APP_ORIGIN}/posts/${post.id}`;
        const enclosures = post.attachments
          .map(
            (att) =>
              `    <link rel="enclosure" href="${escapeXml(att.publicUrl)}" type="${escapeXml(att.mediaType)}" />`,
          )
          .join("\n");
        const entryHtml = buildFeedEntryHtml(post);
        return `  <entry>
    <id>${escapeXml(postUrl)}</id>
    <title>${escapeXml(title)}</title>
    <link href="${escapeXml(postUrl)}" />
${enclosures ? `${enclosures}\n` : ""}    <published>${post.publishedAt.toISOString()}</published>
    <updated>${(post.updatedAt ?? post.publishedAt).toISOString()}</updated>
    <content type="html">${escapeXml(entryHtml)}</content>
  </entry>`;
      })
      .join("\n");

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${escapeXml(config.APP_ORIGIN)}/</id>
  <title>${escapeXml(siteName)}</title>
  <subtitle>${escapeXml(settings?.siteDescription || "")}</subtitle>
  <link href="${escapeXml(config.APP_ORIGIN)}${selfPath}" rel="self" />
  <link href="${escapeXml(config.APP_ORIGIN)}/" />
  <updated>${updated}</updated>
  <author><name>${escapeXml(actorRow?.displayName || siteName)}</name></author>
${entries}
</feed>
`;

    c.header("Content-Type", "application/atom+xml; charset=utf-8");
    return c.body(xml);
  };

  app.get("/feed.xml", handleAtom);
  app.get("/atom.xml", handleAtom);

  app.get("/rss.xml", async (c) => {
    const data = await loadFeedData();
    if (data.tombstoned) {
      return c.text("Gone", 410);
    }
    const { settings, items, siteName } = data;

    const rssItems = items
      .map((post) => {
        const title = buildFeedTitle(post);
        const postUrl = `${config.APP_ORIGIN}/posts/${post.id}`;
        const firstAtt = post.attachments[0];
        const enclosureTag = firstAtt
          ? `\n      <enclosure url="${escapeXml(firstAtt.publicUrl)}" type="${escapeXml(firstAtt.mediaType)}" length="0" />`
          : "";
        const entryHtml = buildFeedEntryHtml(post);
        return `    <item>
      <guid isPermaLink="true">${escapeXml(postUrl)}</guid>
      <title>${escapeXml(title)}</title>
      <link>${escapeXml(postUrl)}</link>
      <pubDate>${post.publishedAt.toUTCString()}</pubDate>${enclosureTag}
      <description>${escapeXml(entryHtml)}</description>
    </item>`;
      })
      .join("\n");

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(siteName)}</title>
    <link>${escapeXml(config.APP_ORIGIN)}/</link>
    <description>${escapeXml(settings?.siteDescription || "")}</description>
${rssItems}
  </channel>
</rss>
`;

    c.header("Content-Type", "application/rss+xml; charset=utf-8");
    return c.body(xml);
  });
}
