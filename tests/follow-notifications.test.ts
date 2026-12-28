import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, followers, followRequests, siteSettings } from "../src/db/schema.js";

function makeTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://notify.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

describe("Follow notification badges (menu button, admin nav, and /admin followers section)", () => {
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

  it("shows badges only to logged-in admin, ignores prefetch, highlights new followers on /admin, and clears on visit", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Hello world",
    });

    // Initially no badges
    const initHome = await instance.app.request("https://notify.solilu.example/", {
      headers: { Cookie: cookieHeader },
    });
    const initHtml = await initHome.text();
    expect(initHtml).not.toContain("data-menu-badge");
    expect(initHtml).not.toContain("data-admin-nav-badge");
    expect(initHtml).toContain('{"not":{"href_matches":"/admin"}}');

    // Set followersLastSeenAt to the past and insert 1 new follower
    const past = new Date(Date.now() - 60_000);
    await dbCtx.db
      .update(siteSettings)
      .set({ followersLastSeenAt: past })
      .where(eq(siteSettings.id, 1));
    await dbCtx.db.insert(followers).values({
      actorUri: "https://remote.example/users/newbie",
      inboxUri: "https://remote.example/users/newbie/inbox",
      domain: "remote.example",
      followedAt: new Date(),
    });

    // Anonymous visitor NEVER sees follow badges
    const anonRes = await instance.app.request("https://notify.solilu.example/");
    const anonHtml = await anonRes.text();
    expect(anonHtml).not.toContain("data-menu-badge");
    expect(anonHtml).not.toContain("data-admin-nav-badge");

    // Admin sees badge "1" across /, /admin/compose, /posts/:id, /admin/posts/:id/edit, /about, /privacy
    for (const url of [
      "https://notify.solilu.example/",
      "https://notify.solilu.example/admin/compose",
      `https://notify.solilu.example/posts/${post.id}`,
      `https://notify.solilu.example/admin/posts/${post.id}/edit`,
      "https://notify.solilu.example/about",
      "https://notify.solilu.example/privacy",
    ]) {
      const res = await instance.app.request(url, { headers: { Cookie: cookieHeader } });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("data-menu-badge");
      expect(html).toMatch(/data-admin-nav-badge[^>]*>1</);
    }

    // Non-view requests (prefetch, prerender, HEAD) on /admin MUST NOT clear followersLastSeenAt
    for (const reqInit of [
      { method: "GET", headers: { Cookie: cookieHeader, "Sec-Purpose": "prefetch" } },
      { method: "GET", headers: { Cookie: cookieHeader, "Sec-Purpose": "prerender" } },
      { method: "HEAD", headers: { Cookie: cookieHeader } },
    ]) {
      const nonViewRes = await instance.app.request("https://notify.solilu.example/admin", reqInit);
      expect(nonViewRes.status).toBe(200);
    }
    const afterPrefetchHome = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(afterPrefetchHome).toContain("data-menu-badge");
    expect(afterPrefetchHome).toMatch(/data-admin-nav-badge[^>]*>1</);

    // Saving site settings preserves unread followersLastSeenAt
    const settingsFd = new FormData();
    settingsFd.append("csrf_token", csrfToken);
    settingsFd.append("site_name", "Solo Notes");
    settingsFd.append("site_description", "desc");
    settingsFd.append("locale", "ja");
    settingsFd.append("timezone", "Asia/Tokyo");
    settingsFd.append("color_mode", "system");
    settingsFd.append("theme_color", "#22c55e");
    settingsFd.append("default_visibility", "public");
    const saveSettingsRes = await instance.app.request(
      "https://notify.solilu.example/admin/settings",
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: settingsFd,
      },
    );
    expect(saveSettingsRes.status).toBe(302);
    const afterSettingsHome = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(afterSettingsHome).toMatch(/data-admin-nav-badge[^>]*>1</);

    // Real visit to GET /admin highlights the new follower, auto-opens follower list, and clears nav badge
    const adminRes1 = await instance.app.request("https://notify.solilu.example/admin", {
      headers: { Cookie: cookieHeader },
    });
    expect(adminRes1.status).toBe(200);
    const adminHtml1 = await adminRes1.text();
    expect(adminHtml1).not.toContain("data-menu-badge");
    expect(adminHtml1).not.toContain("data-admin-nav-badge");
    expect(adminHtml1).toContain("data-new-followers-badge");
    expect(adminHtml1).toContain("新着 1");
    expect(adminHtml1).toContain("data-new-follower-tag");
    expect(adminHtml1).toMatch(/<details\s+open(?:="")?\s+class="mt-3 border-t border-green-100 pt-2\.5">/);

    // Subsequent visit to / and /admin shows zero badges
    const homeAfter = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(homeAfter).not.toContain("data-menu-badge");
    expect(homeAfter).not.toContain("data-admin-nav-badge");

    const adminAfter = await (
      await instance.app.request("https://notify.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminAfter).not.toContain("data-new-followers-badge");
    expect(adminAfter).not.toContain("data-new-follower-tag");
  });

  it("counts pending follow requests, keeps badge until decided, and never self-notifies on approval", async () => {
    const past = new Date(Date.now() - 60_000);
    await dbCtx.db
      .update(siteSettings)
      .set({ followersLastSeenAt: past })
      .where(eq(siteSettings.id, 1));

    // Insert 1 new auto follower + 1 pending follow request -> total badge = 2
    await dbCtx.db.insert(followers).values({
      actorUri: "https://remote.example/users/auto1",
      inboxUri: "https://remote.example/users/auto1/inbox",
      domain: "remote.example",
      followedAt: new Date(),
    });
    await dbCtx.db.insert(followRequests).values({
      actorUri: "https://remote.example/users/pending1",
      inboxUri: "https://remote.example/users/pending1/inbox",
      domain: "remote.example",
      requestedAt: new Date(),
    });

    const homeHtml = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(homeHtml).toContain("data-menu-badge");
    expect(homeHtml).toMatch(/data-admin-nav-badge[^>]*>2</);

    // Opening /admin clears the new follower, leaving badge = 1 for the pending request
    const adminHtml = await (
      await instance.app.request("https://notify.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtml).toContain("data-new-followers-badge");
    expect(adminHtml).toContain("data-pending-followers-badge");
    expect(adminHtml).toMatch(/data-admin-nav-badge[^>]*>1</);

    // Approving the pending request clears the badge AND does not trigger a new-follower self-notification
    const approveFd = new FormData();
    approveFd.append("csrf_token", csrfToken);
    approveFd.append("actor_uri", "https://remote.example/users/pending1");
    const approveRes = await instance.app.request(
      "https://notify.solilu.example/admin/follow-requests/approve",
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: approveFd,
      },
    );
    expect(approveRes.status).toBe(302);

    const homeAfterApprove = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(homeAfterApprove).not.toContain("data-menu-badge");
    expect(homeAfterApprove).not.toContain("data-admin-nav-badge");

    // Rejecting a pending request also clears the badge
    await dbCtx.db.insert(followRequests).values({
      actorUri: "https://remote.example/users/pending2",
      inboxUri: "https://remote.example/users/pending2/inbox",
      domain: "remote.example",
      requestedAt: new Date(),
    });
    const rejectFd = new FormData();
    rejectFd.append("csrf_token", csrfToken);
    rejectFd.append("actor_uri", "https://remote.example/users/pending2");
    const rejectRes = await instance.app.request(
      "https://notify.solilu.example/admin/follow-requests/reject",
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: rejectFd,
      },
    );
    expect(rejectRes.status).toBe(302);
    const homeAfterReject = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(homeAfterReject).not.toContain("data-menu-badge");
    expect(homeAfterReject).not.toContain("data-admin-nav-badge");

    // 99+ cap & English locale rendering
    await dbCtx.db
      .update(siteSettings)
      .set({ locale: "en", followersLastSeenAt: past })
      .where(eq(siteSettings.id, 1));
    await dbCtx.db.insert(followRequests).values(
      Array.from({ length: 100 }, (_, i) => ({
        actorUri: `https://remote.example/users/bulk-${i}`,
        inboxUri: `https://remote.example/users/bulk-${i}/inbox`,
        domain: "remote.example",
        requestedAt: new Date(),
      })),
    );
    const cappedHome = await (
      await instance.app.request("https://notify.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(cappedHome).toMatch(/data-admin-nav-badge[^>]*>99\+</);
    expect(cappedHome).toContain("follow notifications");
  });
});
