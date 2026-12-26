import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { listPublicPostsPage } from "../src/ap/posts.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/index.js";
import { posts } from "../src/db/schema.js";
import { renderMarkdownToSafeHtml } from "../src/security/sanitize.js";

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: "https://page.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
  });
}

describe("Cursor-based timeline pagination & infinite scroll API", () => {
  it("paginates cleanly without gaps or duplicates across desc, asc, search, and partial HTML JSON", async () => {
    const config = makeTestConfig();
    const dbCtx = await createDatabase("memory");
    await dbCtx.migrate();

    await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo",
      siteName: "Solilu Test",
    });

    // Insert 60 posts, including 3 sharing the exact same timestamp to test tie-breaking by id
    const baseMs = Date.parse("2026-01-01T00:00:00.000Z");
    for (let i = 1; i <= 60; i++) {
      const id = `post-${String(i).padStart(3, "0")}`;
      const ts = i >= 30 && i <= 32 ? new Date(baseMs + 30 * 60_000) : new Date(baseMs + i * 60_000);
      const md = i % 3 === 0 ? `Special post ${i} #match` : `Regular post ${i}`;
      await dbCtx.db.insert(posts).values({
        id,
        uri: `${config.APP_ORIGIN}/posts/${id}`,
        contentMarkdown: md,
        contentHtml: renderMarkdownToSafeHtml(md, config.APP_ORIGIN),
        visibility: "public",
        hashtags: i % 3 === 0 ? ["match"] : [],
        publishedAt: ts,
      });
    }

    // 1. Walk all pages in desc order via listPublicPostsPage (page size 25)
    const seenDesc: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await listPublicPostsPage(dbCtx, { cursor, limit: 25, sort: "desc" });
      pages++;
      seenDesc.push(...page.posts.map((p) => p.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(pages).toBe(3); // 25 + 25 + 10 = 60
    expect(seenDesc.length).toBe(60);
    expect(new Set(seenDesc).size).toBe(60);
    expect(seenDesc[0]).toBe("post-060");
    expect(seenDesc[seenDesc.length - 1]).toBe("post-001");

    // 2. Walk filtered search pages (20 matching posts, page size 8 => 3 pages: 8 + 8 + 4)
    const seenSearch: string[] = [];
    cursor = undefined;
    let searchPages = 0;
    do {
      const page = await listPublicPostsPage(dbCtx, {
        cursor,
        limit: 8,
        query: "Special",
        sort: "asc",
      });
      searchPages++;
      seenSearch.push(...page.posts.map((p) => p.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(searchPages).toBe(3);
    expect(seenSearch.length).toBe(20);
    expect(seenSearch[0]).toBe("post-003");
    expect(seenSearch[seenSearch.length - 1]).toBe("post-060");

    // 3. Verify HTTP initial render + ?partial=1 JSON infinite-scroll endpoint
    const { app } = createApp(dbCtx, config);
    const firstRes = await app.request("https://page.solilu.example/");
    expect(firstRes.status).toBe(200);
    const firstHtml = await firstRes.text();
    expect(firstHtml).toContain("solilu-timeline-list");
    expect(firstHtml).toContain("solilu-load-more-wrap");
    expect(firstHtml).toContain("Special post 60");
    expect(firstHtml).not.toContain("Regular post 1<");

    const cursorMatch = firstHtml.match(/data-next-cursor="([^"]+)"/);
    expect(cursorMatch?.[1]).toBeTruthy();

    const partialRes = await app.request(
      `https://page.solilu.example/?cursor=${encodeURIComponent(cursorMatch![1]!)}&partial=1`,
      { headers: { Accept: "application/json" } },
    );
    expect(partialRes.status).toBe(200);
    const partialJson = (await partialRes.json()) as {
      html: string;
      nextCursor: string | null;
      count: number;
    };
    expect(partialJson.count).toBe(25);
    expect(partialJson.nextCursor).toBeTruthy();
    expect(partialJson.html).toContain("Regular post 35");
    expect(partialJson.html).not.toContain("Special post 60");

    await dbCtx.close();
  });
});
