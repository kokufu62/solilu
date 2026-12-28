import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, postAttachments, siteSettings } from "../src/db/schema.js";

function makeTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://thumbs.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

describe("Media thumbnail size setting (large / small)", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;
  let cookieHeader: string;
  let csrfToken: string;

  beforeEach(async () => {
    config = makeTestConfig();
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
    await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Author",
      siteName: "Solo Notes",
    });
    instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    const session = await createAdminSession(dbCtx, actorRow!.id);
    cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;
    csrfToken = session.csrfToken;
  });

  afterEach(async () => {
    instance.localQueue?.stop();
    await dbCtx.close();
  });

  async function createPostWithMedia(
    contentMarkdown: string,
    items: Array<{ mediaType: string; ext: string }>,
  ) {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown,
    });
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      await dbCtx.db.insert(postAttachments).values({
        id: `${post.id}-att-${i}`,
        postId: post.id,
        storagePath: `posts/${post.id}-${i}.${item.ext}`,
        publicUrl: `https://thumbs.solilu.example/media/posts/${post.id}-${i}.${item.ext}`,
        mediaType: item.mediaType,
        altText: `alt ${i}`,
        width: 800,
        height: 600,
        sortOrder: i,
      });
    }
    return post;
  }

  async function saveSettings(overrides: Record<string, string>) {
    const fd = new FormData();
    const fields: Record<string, string> = {
      csrf_token: csrfToken,
      site_name: "Solo Notes",
      site_description: "",
      contact_email: "",
      locale: "ja",
      timezone: "Asia/Tokyo",
      color_mode: "system",
      theme_color: "#22c55e",
      default_visibility: "public",
      ...overrides,
    };
    for (const [k, v] of Object.entries(fields)) {
      fd.append(k, v);
    }
    return instance.app.request("https://thumbs.solilu.example/admin/settings", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
      },
      body: fd,
    });
  }

  it("defaults to large thumbnails and renders large classes on timeline, partial, and thread", async () => {
    const singleImg = await createPostWithMedia("One image", [
      { mediaType: "image/webp", ext: "webp" },
    ]);
    await createPostWithMedia("Three images", [
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
    ]);

    const [row] = await dbCtx.db.select().from(siteSettings).where(eq(siteSettings.id, 1));
    expect(row?.mediaThumbnailSize).toBe("large");

    const homeHtml = await (await instance.app.request("https://thumbs.solilu.example/")).text();
    expect(homeHtml).toContain('data-media-size="large"');
    expect(homeHtml).toContain("max-h-96 w-full object-cover");
    expect(homeHtml).toContain("col-span-2");

    const partialJson = (await (
      await instance.app.request("https://thumbs.solilu.example/?partial=1")
    ).json()) as { html: string };
    expect(partialJson.html).toContain('data-media-size="large"');

    const threadHtml = await (
      await instance.app.request(`https://thumbs.solilu.example/posts/${singleImg.id}`)
    ).text();
    expect(threadHtml).toContain('data-media-size="large"');
    expect(threadHtml).toContain("max-h-96 w-full object-cover");
  });

  it("persists small thumbnail size via /admin/settings and applies compact layout across image and video counts", async () => {
    const oneImg = await createPostWithMedia("One image #photo", [
      { mediaType: "image/webp", ext: "webp" },
    ]);
    await createPostWithMedia("Two images", [
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
    ]);
    await createPostWithMedia("Three images", [
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
    ]);
    await createPostWithMedia("Four images", [
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
      { mediaType: "image/webp", ext: "webp" },
    ]);
    await createPostWithMedia("One video", [{ mediaType: "video/mp4", ext: "mp4" }]);
    await createPostWithMedia("Mixed media", [
      { mediaType: "video/mp4", ext: "mp4" },
      { mediaType: "image/webp", ext: "webp" },
    ]);

    const saveRes = await saveSettings({ media_thumbnail_size: "small" });
    expect(saveRes.status).toBe(302);

    const [row] = await dbCtx.db.select().from(siteSettings).where(eq(siteSettings.id, 1));
    expect(row?.mediaThumbnailSize).toBe("small");

    // Admin settings page reflects selected option in Japanese
    const adminHtmlJa = await (
      await instance.app.request("https://thumbs.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtmlJa).toContain('name="media_thumbnail_size"');
    expect(adminHtmlJa).toContain("メディアサムネイル");
    expect(adminHtmlJa).toMatch(/<option value="small" selected(?:="")?>小<\/option>/);

    // Timeline renders compact classes for all attachment layouts
    const homeHtml = await (await instance.app.request("https://thumbs.solilu.example/")).text();
    expect(homeHtml).toContain('data-media-size="small"');
    expect(homeHtml).not.toContain('data-media-size="large"');
    expect(homeHtml).toContain("max-w-[15rem]");
    expect(homeHtml).toContain("max-h-44 w-full object-cover");
    expect(homeHtml).toContain("max-w-[20rem]");
    expect(homeHtml).toContain("max-w-[28rem] grid-cols-3");
    expect(homeHtml).toContain("max-w-[20rem] grid-cols-2 gap-1.5 sm:max-w-none sm:grid-cols-4");
    expect(homeHtml).toContain("h-28 w-full object-cover");
    expect(homeHtml).toContain("max-w-[18rem]");
    expect(homeHtml).toContain("max-h-48 w-full bg-stone-950 object-contain");
    expect(homeHtml).toContain("max-w-lg grid-cols-2");
    expect(homeHtml).toContain("h-32 w-full bg-stone-950 object-contain sm:h-36");
    expect(homeHtml).toContain("h-32 w-full object-cover sm:h-36");
    expect(homeHtml).not.toContain("col-span-2");

    // Tag timeline, partial & thread pages also reflect small setting
    const tagHtml = await (
      await instance.app.request("https://thumbs.solilu.example/tags/photo")
    ).text();
    expect(tagHtml).toContain('data-media-size="small"');

    const partialJson = (await (
      await instance.app.request("https://thumbs.solilu.example/?partial=1")
    ).json()) as { html: string };
    expect(partialJson.html).toContain('data-media-size="small"');

    const threadHtml = await (
      await instance.app.request(`https://thumbs.solilu.example/posts/${oneImg.id}`)
    ).text();
    expect(threadHtml).toContain('data-media-size="small"');
    expect(threadHtml).toContain("max-w-[15rem]");

    // Switching back to large and English locale works
    const saveEnRes = await saveSettings({ locale: "en", media_thumbnail_size: "large" });
    expect(saveEnRes.status).toBe(302);

    const adminHtmlEn = await (
      await instance.app.request("https://thumbs.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtmlEn).toContain("Media thumbnail size");
    expect(adminHtmlEn).toMatch(/<option value="large" selected(?:="")?>Large<\/option>/);
    expect(adminHtmlEn).toContain('<option value="small">Small</option>');
  });

  it("handles invalid and omitted media_thumbnail_size values safely", async () => {
    // Save small first
    const res1 = await saveSettings({ media_thumbnail_size: "small" });
    expect(res1.status).toBe(302);

    // Omitting field preserves existing value
    const res2 = await saveSettings({});
    expect(res2.status).toBe(302);
    let [row] = await dbCtx.db.select().from(siteSettings).where(eq(siteSettings.id, 1));
    expect(row?.mediaThumbnailSize).toBe("small");

    // Invalid value falls back safely to large
    const res3 = await saveSettings({ media_thumbnail_size: "huge" });
    expect(res3.status).toBe(302);
    [row] = await dbCtx.db.select().from(siteSettings).where(eq(siteSettings.id, 1));
    expect(row?.mediaThumbnailSize).toBe("large");
  });
});
