import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { parseDateBoundaryInTimeZone } from "../src/ap/posts.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig } from "../src/config.js";
import { createDatabase } from "../src/db/index.js";
import { siteSettings } from "../src/db/schema.js";
import { formatDateTimeForLocale } from "../src/i18n/index.js";

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: "https://en.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
  });
}

describe("i18n (Japanese / English) & Timezone support", () => {
  it("initializes English defaults (locale, UTC timezone, English legal pages) and renders English HTML", async () => {
    const config = makeTestConfig();
    const dbCtx = await createDatabase("memory");
    await dbCtx.migrate();

    await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Author",
      siteName: "Solo Notes",
      locale: "en",
    });

    const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(settings?.locale).toBe("en");
    expect(settings?.timezone).toBe("UTC");
    expect(settings?.aboutMarkdown).toContain("## Federation Policy & Limitations");
    expect(settings?.aboutMarkdown).toContain("anonymous count");
    expect(settings?.privacyMarkdown).toContain("## 1. Information Collected & Purpose");
    expect(settings?.privacyMarkdown).toContain("HMAC-SHA256");

    const { app } = createApp(dbCtx, config);

    const homeRes = await app.request("https://en.solilu.example/");
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('<html lang="en"');
    expect(homeHtml).toContain("Timeline");
    expect(homeHtml).toContain("No posts yet");
    expect(homeHtml).toContain("Date range");

    const aboutRes = await app.request("https://en.solilu.example/about");
    expect(aboutRes.status).toBe(200);
    const aboutHtml = await aboutRes.text();
    expect(aboutHtml).toContain("About &amp; Federation Policy");
    expect(aboutHtml).toContain("single-author ActivityPub microblog");

    await dbCtx.close();
  });

  it("formats dates and computes date-range boundaries respecting site timezone", () => {
    const utcDate = new Date("2026-06-15T18:30:00.000Z");
    const jaStr = formatDateTimeForLocale(utcDate, "ja", "Asia/Tokyo");
    const enStr = formatDateTimeForLocale(utcDate, "en", "UTC");

    expect(jaStr).toBe("2026/06/16 03:30");
    expect(enStr).toContain("Jun 15, 2026");
    expect(enStr).toContain("18:30");

    const tokyoStart = parseDateBoundaryInTimeZone("2026-06-15", false, "Asia/Tokyo");
    const utcStart = parseDateBoundaryInTimeZone("2026-06-15", false, "UTC");
    expect(tokyoStart?.toISOString()).toBe("2026-06-14T15:00:00.000Z");
    expect(utcStart?.toISOString()).toBe("2026-06-15T00:00:00.000Z");
  });
});
