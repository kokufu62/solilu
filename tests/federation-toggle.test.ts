import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAndFederatePost,
  deleteAndFederatePost,
  updateAndFederatePost,
} from "../src/ap/posts.js";
import { federateActorProfileUpdate } from "../src/ap/federation.js";
import { createApp } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actorKeys, followers, postLikes, siteSettings } from "../src/db/schema.js";
import { hmacActorForLike } from "../src/security/crypto.js";

function makeTestConfig(
  mediaDir: string,
  overrides: Partial<Record<string, string>> = {},
): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://fedtoggle.solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    LOCAL_MEDIA_DIR: mediaDir,
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
    ...overrides,
  });
}

describe("Issue #55: ActivityPub federation ON/OFF toggle & QUEUE_BACKEND=none", () => {
  let dbCtx: DatabaseContext;
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-fedtoggle-test-"));
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
  });

  afterEach(async () => {
    await dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("initializes with federation disabled, generates keys upfront, blocks AP endpoints, hides AP UI, and allows private posts", async () => {
    const config = makeTestConfig(tmpDir);
    const initRes = await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Writer",
      siteName: "Solo Diary",
      locale: "ja",
      federationEnabled: false,
    });

    expect(initRes.federationEnabled).toBe(false);
    expect(initRes.createdKeys).toBe(true);

    // Keys exist upfront so enabling federation later requires no re-init
    const keys = await dbCtx.db.select().from(actorKeys);
    expect(keys).toHaveLength(2);

    const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(settings?.federationEnabled).toBe(false);
    expect(settings?.aboutMarkdown).toContain("連合機能は無効化しています");
    expect(settings?.privacyMarkdown).toContain("外部配信・第三者提供");

    const instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });

    // Setup page shows the federation toggle unchecked by default
    const setupToken = new URL(initRes.setupUrl).searchParams.get("token")!;
    const setupHtml = await (
      await instance.app.request(
        `https://fedtoggle.solilu.example/admin/setup?token=${encodeURIComponent(setupToken)}`,
      )
    ).text();
    expect(setupHtml).toContain('id="setup-federation-enabled"');
    expect(setupHtml).not.toContain('id="setup-federation-enabled" type="checkbox" checked');

    // AP endpoints return 404 while /followers keeps strict 403 guardrail
    expect(
      (
        await instance.app.request(
          "https://fedtoggle.solilu.example/.well-known/webfinger?resource=acct:solo@fedtoggle.solilu.example",
        )
      ).status,
    ).toBe(404);
    expect(
      (await instance.app.request("https://fedtoggle.solilu.example/.well-known/nodeinfo")).status,
    ).toBe(404);
    expect(
      (await instance.app.request("https://fedtoggle.solilu.example/nodeinfo/2.1")).status,
    ).toBe(404);
    expect(
      (
        await instance.app.request("https://fedtoggle.solilu.example/users/solo", {
          headers: { Accept: "application/activity+json" },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await instance.app.request("https://fedtoggle.solilu.example/users/solo/outbox", {
          headers: { Accept: "application/activity+json" },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await instance.app.request("https://fedtoggle.solilu.example/inbox", {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify({ type: "Follow" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await instance.app.request("https://fedtoggle.solilu.example/users/solo/inbox", {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify({ type: "Follow" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await instance.app.request("https://fedtoggle.solilu.example/follow/remote", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Origin: config.APP_ORIGIN,
          },
          body: JSON.stringify({ account: "@bob@misskey.example" }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await instance.app.request("https://fedtoggle.solilu.example/users/solo/followers")).status,
    ).toBe(403);

    // Seed an existing follower to verify delivery is completely skipped while federation is OFF
    await dbCtx.db.insert(followers).values({
      actorUri: "https://remote.example/users/bob",
      inboxUri: "https://remote.example/users/bob/inbox",
      sharedInboxUri: "https://remote.example/inbox",
      domain: "remote.example",
    });

    const pubPost = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Hello standalone world",
      visibility: "public",
    });
    const privPost = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Private operator diary",
      visibility: "followers",
    });

    // Seed a like to verify like counts are hidden while federation is OFF
    await dbCtx.db.insert(postLikes).values({
      postId: pubPost.id,
      actorHash: hmacActorForLike("https://remote.example/users/bob", config.APP_ENCRYPTION_KEY),
    });

    await updateAndFederatePost(dbCtx, config, instance.federation, pubPost.id, {
      contentMarkdown: "Hello standalone world (edited)",
    });
    await federateActorProfileUpdate(dbCtx, config, instance.federation);

    // No activities were queued at all despite having a follower in DB
    expect(instance.localQueue?.enqueuedMessages).toHaveLength(0);

    // /posts/:id falls through to HTML even with Accept: application/activity+json
    const pubApReq = await instance.app.request(
      `https://fedtoggle.solilu.example/posts/${pubPost.id}`,
      { headers: { Accept: "application/activity+json" } },
    );
    expect(pubApReq.status).toBe(200);
    expect(pubApReq.headers.get("content-type")).toContain("text/html");

    const privApReq = await instance.app.request(
      `https://fedtoggle.solilu.example/posts/${privPost.id}`,
      { headers: { Accept: "application/activity+json" } },
    );
    expect(privApReq.status).toBe(404);

    // Public UI hides handle, follow button/modal, like count, and private posts
    const homeHtml = await (await instance.app.request("https://fedtoggle.solilu.example/")).text();
    expect(homeHtml).toContain("Hello standalone world (edited)");
    expect(homeHtml).not.toContain("Private operator diary");
    expect(homeHtml).not.toContain("@solo@fedtoggle.solilu.example");
    expect(homeHtml).not.toContain("solilu-follow-modal");
    expect(homeHtml).not.toContain("data-like-count");
    expect(homeHtml).toContain('data-federation="off"');

    // /about uses standalone title (without Federation Policy)
    const aboutHtml = await (
      await instance.app.request("https://fedtoggle.solilu.example/about")
    ).text();
    expect(aboutHtml).toContain("<title>このサイトについて — Solo Diary</title>");

    // Logged-in operator sees private post labeled as 非公開 and compose selector as 非公開（管理者のみ）
    const session = await createAdminSession(dbCtx, initRes.actorId);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    const adminHomeHtml = await (
      await instance.app.request("https://fedtoggle.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHomeHtml).toContain("Private operator diary");
    expect(adminHomeHtml).toContain("<title>非公開</title>");
    expect(adminHomeHtml).not.toContain("data-admin-nav-badge");

    const composeHtml = await (
      await instance.app.request("https://fedtoggle.solilu.example/admin/compose", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(composeHtml).toContain("🔒 非公開（管理者のみ）");

    // Stale queued task hitting /internal/tasks/fedify is safely dropped with 200 OK
    const taskRes = await instance.app.request(
      "https://fedtoggle.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "outbox", inbox: "https://remote.example/inbox" }),
      },
    );
    expect(taskRes.status).toBe(200);
    expect(await taskRes.json()).toEqual({ ok: true, dropped: "federation_disabled" });

    // Deleting post also queues zero activities while OFF
    await deleteAndFederatePost(dbCtx, config, instance.federation, privPost.id);
    expect(instance.localQueue?.enqueuedMessages).toHaveLength(0);
  });

  it("toggles federation ON/OFF in /admin while preserving followers and syncing /admin/legal/reset templates", async () => {
    const config = makeTestConfig(tmpDir);
    const initRes = await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Writer",
      siteName: "Solo Blog",
      locale: "ja",
      federationEnabled: true,
    });
    const instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });
    const session = await createAdminSession(dbCtx, initRes.actorId);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    await dbCtx.db.insert(followers).values({
      actorUri: "https://remote.example/users/alice",
      inboxUri: "https://remote.example/users/alice/inbox",
      sharedInboxUri: "https://remote.example/inbox",
      domain: "remote.example",
    });

    // Initially ON -> WebFinger works
    expect(
      (
        await instance.app.request(
          "https://fedtoggle.solilu.example/.well-known/webfinger?resource=acct:solo@fedtoggle.solilu.example",
        )
      ).status,
    ).toBe(200);

    // Switch OFF via /admin/federation in Advanced Settings (federation_enabled_present=1 without federation_enabled)
    const fdOff = new FormData();
    fdOff.append("csrf_token", session.csrfToken);
    fdOff.append("federation_enabled_present", "1");
    const offRes = await instance.app.request("https://fedtoggle.solilu.example/admin/federation", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdOff,
    });
    expect(offRes.status).toBe(302);

    // Follower row is preserved, WebFinger returns 404, admin UI shows paused follower notice and hides follower/block sections
    const remainingFollowers = await dbCtx.db.select().from(followers);
    expect(remainingFollowers).toHaveLength(1);
    expect(
      (
        await instance.app.request(
          "https://fedtoggle.solilu.example/.well-known/webfinger?resource=acct:solo@fedtoggle.solilu.example",
        )
      ).status,
    ).toBe(404);

    const adminOffHtml = await (
      await instance.app.request("https://fedtoggle.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminOffHtml).toContain("既存のフォロワー情報 1 件を保持したまま停止中");
    expect(adminOffHtml).not.toContain('action="/admin/follow-policy"');
    expect(adminOffHtml).not.toContain('action="/admin/blocks"');

    // Resetting legal templates while OFF loads standalone legal text
    const fdResetOff = new FormData();
    fdResetOff.append("csrf_token", session.csrfToken);
    await instance.app.request("https://fedtoggle.solilu.example/admin/legal/reset", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdResetOff,
    });
    const [settingsOff] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(settingsOff?.aboutMarkdown).toContain("連合機能は無効化しています");

    // Switch back ON via /admin/federation -> WebFinger & followers section immediately work again
    const fdOn = new FormData();
    fdOn.append("csrf_token", session.csrfToken);
    fdOn.append("federation_enabled_present", "1");
    fdOn.append("federation_enabled", "1");
    const onRes = await instance.app.request("https://fedtoggle.solilu.example/admin/federation", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: fdOn,
    });
    expect(onRes.status).toBe(302);

    expect(
      (
        await instance.app.request(
          "https://fedtoggle.solilu.example/.well-known/webfinger?resource=acct:solo@fedtoggle.solilu.example",
        )
      ).status,
    ).toBe(200);
    const adminOnHtml = await (
      await instance.app.request("https://fedtoggle.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminOnHtml).toContain('action="/admin/follow-policy"');
    expect(adminOnHtml).toContain("remote.example/users/alice");
  });

  it("supports QUEUE_BACKEND=none in production while blocking federation activation", async () => {
    // Production accepts QUEUE_BACKEND=none without Cloud Tasks env vars, while still rejecting 'local'
    const prodNone = loadConfig({
      NODE_ENV: "production",
      APP_ORIGIN: "https://standalone.example",
      DATABASE_URL: "postgresql://user:pass@db.example/solilu",
      APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      QUEUE_BACKEND: "none",
      MEDIA_BACKEND: "local",
    });
    expect(prodNone.QUEUE_BACKEND).toBe("none");

    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        APP_ORIGIN: "https://standalone.example",
        DATABASE_URL: "postgresql://user:pass@db.example/solilu",
        APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        QUEUE_BACKEND: "local",
        MEDIA_BACKEND: "local",
      }),
    ).toThrow(/QUEUE_BACKEND/);

    const noneConfig = makeTestConfig(tmpDir, { QUEUE_BACKEND: "none" });
    await expect(
      initializeSoloInstance(dbCtx, noneConfig, {
        username: "solo",
        displayName: "Solo",
        federationEnabled: true,
      }),
    ).rejects.toThrow(/QUEUE_BACKEND=none/);

    const initRes = await initializeSoloInstance(dbCtx, noneConfig, {
      username: "solo",
      displayName: "Solo",
    });
    expect(initRes.federationEnabled).toBe(false);

    const instance = createApp(dbCtx, noneConfig);
    const session = await createAdminSession(dbCtx, initRes.actorId);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    // Setup page disables the federation checkbox with explanation
    const setupToken = new URL(initRes.setupUrl).searchParams.get("token")!;
    const setupHtml = await (
      await instance.app.request(
        `https://fedtoggle.solilu.example/admin/setup?token=${encodeURIComponent(setupToken)}`,
      )
    ).text();
    expect(setupHtml).toContain("QUEUE_BACKEND=none");
    expect(setupHtml).toContain("disabled");

    // Attempting to force federation_enabled=1 via /admin/federation is blocked
    const fd = new FormData();
    fd.append("csrf_token", session.csrfToken);
    fd.append("federation_enabled_present", "1");
    fd.append("federation_enabled", "1");
    const saveRes = await instance.app.request("https://fedtoggle.solilu.example/admin/federation", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: noneConfig.APP_ORIGIN },
      body: fd,
    });
    expect(saveRes.status).toBe(302);
    expect(decodeURIComponent(saveRes.headers.get("location") ?? "")).toContain("QUEUE_BACKEND=none");

    const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(settings?.federationEnabled).toBe(false);
    expect(
      (
        await instance.app.request(
          "https://fedtoggle.solilu.example/.well-known/webfinger?resource=acct:solo@fedtoggle.solilu.example",
        )
      ).status,
    ).toBe(404);
  });
});
