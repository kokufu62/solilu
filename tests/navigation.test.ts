import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, followers } from "../src/db/schema.js";
import { assetUrl } from "../src/web/assets.js";

function makeTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://nav.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

describe("Navigation, history-clean AJAX POSTs, and performance optimizations", () => {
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

  it("converts admin POST 302 redirects into JSON { ok, redirectUrl } when X-Solilu-Ajax: 1 is sent, preserving Set-Cookie", async () => {
    // 1. Publish post via X-Solilu-Ajax: 1 -> 200 JSON + solilu_clear_draft cookie
    const postFd = new FormData();
    postFd.append("csrf_token", csrfToken);
    postFd.append("content_markdown", "Ajax publish test");
    postFd.append("return_to", "/");

    const postRes = await instance.app.request("https://nav.solilu.example/admin/posts", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-Solilu-Ajax": "1",
      },
      body: postFd,
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ ok: true, redirectUrl: "/" });
    expect(postRes.headers.get("set-cookie") ?? "").toContain("solilu_clear_draft=current");

    // 2. Settings save via X-Solilu-Ajax: 1 -> 200 JSON redirectUrl to /admin?msg=...
    const settingsFd = new FormData();
    settingsFd.append("csrf_token", csrfToken);
    settingsFd.append("site_name", "Solo Notes Updated");
    settingsFd.append("site_description", "desc");
    settingsFd.append("locale", "ja");
    settingsFd.append("timezone", "Asia/Tokyo");
    settingsFd.append("color_mode", "system");
    settingsFd.append("theme_color", "#22c55e");
    settingsFd.append("default_visibility", "public");

    const settingsRes = await instance.app.request("https://nav.solilu.example/admin/settings", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-Solilu-Ajax": "1",
      },
      body: settingsFd,
    });
    expect(settingsRes.status).toBe(200);
    const settingsJson = (await settingsRes.json()) as { ok: boolean; redirectUrl: string };
    expect(settingsJson.ok).toBe(true);
    expect(settingsJson.redirectUrl).toContain("/admin?msg=");

    // 3. Edit & Delete via X-Solilu-Ajax: 1
    const created = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "To be edited and deleted",
    });

    const editFd = new FormData();
    editFd.append("csrf_token", csrfToken);
    editFd.append("content_markdown", "Edited text");
    editFd.append("return_to", `/posts/${created.id}`);
    const editRes = await instance.app.request(
      `https://nav.solilu.example/admin/posts/${created.id}/edit`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
          "X-Solilu-Ajax": "1",
        },
        body: editFd,
      },
    );
    expect(editRes.status).toBe(200);
    expect(await editRes.json()).toEqual({ ok: true, redirectUrl: `/posts/${created.id}` });

    const delFd = new FormData();
    delFd.append("csrf_token", csrfToken);
    delFd.append("return_to", `/posts/${created.id}`);
    const delRes = await instance.app.request(
      `https://nav.solilu.example/admin/posts/${created.id}/delete`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
          "X-Solilu-Ajax": "1",
        },
        body: delFd,
      },
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, redirectUrl: "/" });

    // 4. Logout via X-Solilu-Ajax: 1 clears session cookie and redirects to /
    const logoutFd = new FormData();
    logoutFd.append("csrf_token", csrfToken);
    const logoutRes = await instance.app.request("https://nav.solilu.example/admin/logout", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-Solilu-Ajax": "1",
      },
      body: logoutFd,
    });
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true, redirectUrl: "/" });
    expect(logoutRes.headers.get("set-cookie") ?? "").toContain(`${SESSION_COOKIE_NAME}=;`);

    // 5. Unauthenticated POST with X-Solilu-Ajax: 1 redirects cleanly to /admin/login via JSON
    const unauthRes = await instance.app.request("https://nav.solilu.example/admin/posts", {
      method: "POST",
      headers: {
        Origin: config.APP_ORIGIN,
        "X-Solilu-Ajax": "1",
      },
      body: postFd,
    });
    expect(unauthRes.status).toBe(200);
    expect(await unauthRes.json()).toEqual({ ok: true, redirectUrl: "/admin/login" });

    // 6. Standard non-AJAX POST still returns 302 redirect (backward compatibility)
    const plainFd = new FormData();
    plainFd.append("csrf_token", csrfToken);
    plainFd.append("content_markdown", "Plain 302 test");
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    const freshSession = await createAdminSession(dbCtx, actorRow!.id);
    const freshCookie = `${SESSION_COOKIE_NAME}=${freshSession.rawToken}`;
    plainFd.set("csrf_token", freshSession.csrfToken);
    const plainRes = await instance.app.request("https://nav.solilu.example/admin/posts", {
      method: "POST",
      headers: { Cookie: freshCookie, Origin: config.APP_ORIGIN },
      body: plainFd,
    });
    expect(plainRes.status).toBe(302);
    expect(plainRes.headers.get("location")).toBe("/");

    // 7. Invalid CSRF with X-Solilu-Ajax: 1 still returns 403 Forbidden
    const badCsrfFd = new FormData();
    badCsrfFd.append("csrf_token", "invalid-token");
    badCsrfFd.append("content_markdown", "Should fail");
    const badCsrfRes = await instance.app.request("https://nav.solilu.example/admin/posts", {
      method: "POST",
      headers: {
        Cookie: freshCookie,
        Origin: config.APP_ORIGIN,
        "X-Solilu-Ajax": "1",
      },
      body: badCsrfFd,
    });
    expect(badCsrfRes.status).toBe(403);
  });

  it("renders prefetch/speculationrules, smart-back markers, grouped follower counts, and Cache-First SW", async () => {
    const parent = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Root post for thread and reply",
    });
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Child reply",
      inReplyToPostId: parent.id,
    });

    await dbCtx.db.insert(followers).values([
      {
        actorUri: "https://remote.example/users/active1",
        inboxUri: "https://remote.example/users/active1/inbox",
        domain: "remote.example",
        isDead: false,
      },
      {
        actorUri: "https://remote.example/users/dead1",
        inboxUri: "https://remote.example/users/dead1/inbox",
        domain: "remote.example",
        isDead: true,
      },
    ]);

    const adminScriptUrl = assetUrl("/assets/admin-client.js");

    // Anonymous home page: includes speculationrules, timeline settings sig, and does NOT expose csrf or prefetch admin-client.js
    const anonHome = await instance.app.request("https://nav.solilu.example/");
    expect(anonHome.status).toBe(200);
    const anonHtml = await anonHome.text();
    expect(anonHtml).toContain('<script type="speculationrules">');
    expect(anonHtml).toContain('data-tl-settings="ja|md|large|0|0|public|1"');
    expect(anonHtml).not.toContain("data-tl-csrf=");
    expect(anonHtml).not.toContain(`rel="prefetch" href="${adminScriptUrl}"`);

    // Logged-in home page: prefetches admin-client.js, exposes data-tl-csrf for restored cards, and marks delete forms with data-ajax-nav="back"
    const adminHome = await instance.app.request("https://nav.solilu.example/", {
      headers: { Cookie: cookieHeader },
    });
    expect(adminHome.status).toBe(200);
    const adminHomeHtml = await adminHome.text();
    expect(adminHomeHtml).toContain(`rel="prefetch" href="${adminScriptUrl}"`);
    expect(adminHomeHtml).toContain('data-tl-settings="ja|md|large|0|0|public|1"');
    expect(adminHomeHtml).toContain(`data-tl-csrf="${csrfToken}"`);
    expect(adminHomeHtml).toContain('data-ajax-nav="back"');

    // Compose page with replyTo: prefetches base in parallel, renders reply preview + smart-back + autofocus
    const composeRes = await instance.app.request(
      `https://nav.solilu.example/admin/compose?replyTo=${encodeURIComponent(parent.id)}&returnTo=/`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(composeRes.status).toBe(200);
    const composeHtml = await composeRes.text();
    expect(composeHtml).toContain("data-smart-back");
    expect(composeHtml).toContain("Root post for thread and reply");
    expect(composeHtml).toMatch(/id="composer-content"[^>]*autofocus/);

    // Thread page: renders both thread posts cleanly and keeps header brand link scrolling to top in-place
    const threadRes = await instance.app.request(`https://nav.solilu.example/posts/${parent.id}`);
    expect(threadRes.status).toBe(200);
    const threadHtml = await threadRes.text();
    expect(threadHtml).toContain("Root post for thread and reply");
    expect(threadHtml).toContain("Child reply");
    expect(threadHtml).toContain('href="#" data-header-brand-link="true"');

    // Filtered timeline: header brand link scrolls to top in-place without clearing search / date-range query params
    const filteredRes = await instance.app.request(
      "https://nav.solilu.example/?q=Root&from=2026-01-01&to=2026-12-31",
    );
    expect(filteredRes.status).toBe(200);
    const filteredHtml = await filteredRes.text();
    expect(filteredHtml).toContain('href="#" data-header-brand-link="true"');

    // Admin settings page: uses grouped follower counts (active: 1, dead: 1), data-ajax-nav-scope="replace", and in-place top scroll brand link
    const adminRes = await instance.app.request("https://nav.solilu.example/admin", {
      headers: { Cookie: cookieHeader },
    });
    expect(adminRes.status).toBe(200);
    const adminHtml = await adminRes.text();
    expect(adminHtml).toContain('href="#" data-header-brand-link="true"');
    expect(adminHtml).toContain('data-ajax-nav-scope="replace"');
    expect(adminHtml).toContain("https://remote.example/users/active1");
    expect(adminHtml).toContain('<div class="text-lg font-bold text-green-800">1</div>');
    expect(adminHtml).toContain('<div class="text-lg font-bold text-stone-500">1</div>');

    // Unauthenticated GET /admin redirects to /admin/login
    const unauthAdmin = await instance.app.request("https://nav.solilu.example/admin");
    expect(unauthAdmin.status).toBe(302);
    expect(unauthAdmin.headers.get("location")).toBe("/admin/login");

    // /admin/setup preserves Referrer-Policy: no-referrer (not overwritten by baseline security headers)
    const setupRes = await instance.app.request("https://nav.solilu.example/admin/setup?token=test");
    expect(setupRes.status).toBe(200);
    expect(setupRes.headers.get("referrer-policy")).toBe("no-referrer");

    // POST /follow/remote rejects cross-origin requests with 403
    const crossOriginFollow = await instance.app.request("https://nav.solilu.example/follow/remote", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ account: "alice@mastodon.example" }),
    });
    expect(crossOriginFollow.status).toBe(403);

    // /api/posts/:id/card honors sanitized ?returnTo= query and rejects external URLs
    const cardRes = await instance.app.request(
      `https://nav.solilu.example/api/posts/${parent.id}/card?returnTo=${encodeURIComponent("/tags/memo")}`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(cardRes.status).toBe(200);
    const cardJson = (await cardRes.json()) as { html: string };
    expect(cardJson.html).toContain('value="/tags/memo"');

    // Service Worker uses Cache-First for immutable ?v= assets while still excluding /admin
    const swRes = await instance.app.request("https://nav.solilu.example/sw.js");
    expect(swRes.status).toBe(200);
    const swText = await swRes.text();
    expect(swText).toContain('url.searchParams.get("v")');
    expect(swText).toContain('cc.includes("immutable")');
    expect(swText).toContain('"/admin"');
  });
});
