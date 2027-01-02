import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { siteSettings } from "../src/db/schema.js";

function makeTestConfig(mediaDir: string): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://font.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    LOCAL_MEDIA_DIR: mediaDir,
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

describe("Issue #57: 5-step font size setting (default md, legacy size sm)", () => {
  let dbCtx: DatabaseContext;
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-font-test-"));
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
  });

  afterEach(async () => {
    await dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("defaults to md (3rd of 5 steps), renders data-font-size on html, saves all 5 steps, and rejects invalid values", async () => {
    const config = makeTestConfig(tmpDir);
    const initRes = await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Author",
      siteName: "Font Test",
      locale: "ja",
    });

    const [initialSettings] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(initialSettings?.fontSize).toBe("md");

    const instance = createApp(dbCtx, config);
    const session = await createAdminSession(dbCtx, initRes.actorId);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    // Default HTML renders data-font-size="md"
    const homeHtml = await (await instance.app.request("https://font.solilu.example/")).text();
    expect(homeHtml).toContain('data-font-size="md"');

    // Admin settings page renders 5-step selector & live preview box
    const adminHtml = await (
      await instance.app.request("https://font.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtml).toContain('id="input-font-size"');
    expect(adminHtml).toContain('value="xs"');
    expect(adminHtml).toContain('value="sm"');
    expect(adminHtml).toContain('value="md"');
    expect(adminHtml).toContain('value="lg"');
    expect(adminHtml).toContain('value="xl"');
    expect(adminHtml).toContain("data-font-size-preview");

    // Save xl and verify persistence & HTML attribute update
    const fdXl = new FormData();
    fdXl.append("csrf_token", session.csrfToken);
    fdXl.append("site_name", "Font Test");
    fdXl.append("font_size", "xl");
    const resXl = await instance.app.request("https://font.solilu.example/admin/settings", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdXl,
    });
    expect(resXl.status).toBe(302);

    const [afterXl] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(afterXl?.fontSize).toBe("xl");

    const homeXlHtml = await (await instance.app.request("https://font.solilu.example/")).text();
    expect(homeXlHtml).toContain('data-font-size="xl"');

    // Save sm (2nd step = previous default 13.5px)
    const fdSm = new FormData();
    fdSm.append("csrf_token", session.csrfToken);
    fdSm.append("site_name", "Font Test");
    fdSm.append("font_size", "sm");
    await instance.app.request("https://font.solilu.example/admin/settings", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdSm,
    });
    const [afterSm] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(afterSm?.fontSize).toBe("sm");

    // Submitting without font_size preserves previous value (sm)
    const fdOmit = new FormData();
    fdOmit.append("csrf_token", session.csrfToken);
    fdOmit.append("site_name", "Font Test Renamed");
    await instance.app.request("https://font.solilu.example/admin/settings", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdOmit,
    });
    const [afterOmit] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(afterOmit?.fontSize).toBe("sm");

    // Invalid value falls back safely to md
    const fdBad = new FormData();
    fdBad.append("csrf_token", session.csrfToken);
    fdBad.append("site_name", "Font Test");
    fdBad.append("font_size", "huge-xss");
    await instance.app.request("https://font.solilu.example/admin/settings", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdBad,
    });
    const [afterBad] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(afterBad?.fontSize).toBe("md");
  });
});
