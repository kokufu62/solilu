import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blockActorAndReject } from "../src/ap/federation.js";
import { createAndFederatePost, deleteAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, blockedActors, blockedDomains, followers, postLikes } from "../src/db/schema.js";

function makeTestConfig(mediaDir: string): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://likes.solilu.example",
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

describe("Anonymous Fediverse Like & Misskey reaction acceptance", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;
  let queueAbort: AbortController;
  let mediaDir: string;
  let cookieHeader: string;
  let csrfToken: string;

  beforeEach(async () => {
    mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-test-likes-"));
    config = makeTestConfig(mediaDir);
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
    await initializeSoloInstance(dbCtx, config, {
      username: "alice",
      displayName: "Alice",
      siteName: "Alice Notes",
    });

    instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });
    queueAbort = new AbortController();
    void instance.federation.startQueue({ dbCtx, config }, { signal: queueAbort.signal });

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    const session = await createAdminSession(dbCtx, actorRow!.id);
    cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;
    csrfToken = session.csrfToken;
  });

  afterEach(async () => {
    queueAbort.abort();
    instance.localQueue?.stop();
    await dbCtx.close();
    fs.rmSync(mediaDir, { recursive: true, force: true });
  });

  async function postInbox(activity: Record<string, unknown>) {
    const res = await instance.app.request("https://likes.solilu.example/users/alice/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/activity+json" },
      body: JSON.stringify(activity),
    });
    expect(res.status).toBe(202);
    await instance.localQueue?.drain();
  }

  it("counts Mastodon Like, Misskey _misskey_reaction Like, and EmojiReact anonymously with deduplication, Undo, and Delete(Actor)", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Hello Fediverse likes!",
    });

    // 0 likes -> no like badge rendered
    const initialHtml = await (await instance.app.request("https://likes.solilu.example/")).text();
    expect(initialHtml).not.toContain("data-like-count");

    // 1. Standard Mastodon Like
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://mastodon.example/activities/like-1",
      type: "Like",
      actor: "https://mastodon.example/users/secret_bob",
      object: post.uri,
    });

    // Duplicate Like from same actor must not double-count
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://mastodon.example/activities/like-1-dup",
      type: "Like",
      actor: "https://mastodon.example/users/secret_bob",
      object: post.uri,
    });

    // 2. Misskey reaction sent as Like with _misskey_reaction and custom emoji tag (must NOT fetch/store emoji)
    await postInbox({
      "@context": [
        "https://www.w3.org/ns/activitystreams",
        { _misskey_reaction: "https://misskey-hub.net/ns#_misskey_reaction" },
      ],
      id: "https://misskey.example/activities/react-1",
      type: "Like",
      actor: "https://misskey.example/users/secret_carol",
      object: post.uri,
      content: ":blobcat:",
      _misskey_reaction: ":blobcat:",
      tag: [
        {
          type: "Emoji",
          name: ":blobcat:",
          icon: { type: "Image", url: "https://misskey.example/emoji/blobcat.png" },
        },
      ],
    });

    // 3. Pleroma/Misskey EmojiReact activity
    await postInbox({
      "@context": [
        "https://www.w3.org/ns/activitystreams",
        { EmojiReact: "http://litepub.social/ns#EmojiReact" },
      ],
      id: "https://pleroma.example/activities/react-2",
      type: "EmojiReact",
      actor: "https://pleroma.example/users/secret_dave",
      object: post.uri,
      content: "🎉",
    });

    // Verify DB stores ONLY irreversible HMAC hashes (no raw URIs/usernames/emoji)
    const rows = await dbCtx.db.select().from(postLikes);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.actorHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.actorHash).not.toContain("secret_");
      expect(row.actorHash).not.toContain("example");
    }

    // Rendered timeline & thread HTML show count = 3 and NEVER expose usernames/URIs/emoji
    const homeHtml = await (await instance.app.request("https://likes.solilu.example/")).text();
    expect(homeHtml).toContain('data-like-count="3"');
    expect(homeHtml).not.toContain("secret_bob");
    expect(homeHtml).not.toContain("secret_carol");
    expect(homeHtml).not.toContain("secret_dave");
    expect(homeHtml).not.toContain("blobcat");

    const threadHtml = await (
      await instance.app.request(`https://likes.solilu.example/posts/${post.id}`)
    ).text();
    expect(threadHtml).toContain('data-like-count="3"');

    // Forged Undo(Like) by a different actor must NOT remove Bob's like
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://evil.example/activities/undo-forged",
      type: "Undo",
      actor: "https://evil.example/users/mallory",
      object: {
        id: "https://mastodon.example/activities/like-1",
        type: "Like",
        actor: "https://mastodon.example/users/secret_bob",
        object: post.uri,
      },
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(3);

    // Legitimate Undo(Like) by Bob removes 1
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://mastodon.example/activities/undo-1",
      type: "Undo",
      actor: "https://mastodon.example/users/secret_bob",
      object: {
        id: "https://mastodon.example/activities/like-1",
        type: "Like",
        actor: "https://mastodon.example/users/secret_bob",
        object: post.uri,
      },
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(2);

    // Legitimate Undo(EmojiReact) by Dave removes 1
    await postInbox({
      "@context": [
        "https://www.w3.org/ns/activitystreams",
        { EmojiReact: "http://litepub.social/ns#EmojiReact" },
      ],
      id: "https://pleroma.example/activities/undo-react-2",
      type: "Undo",
      actor: "https://pleroma.example/users/secret_dave",
      object: {
        id: "https://pleroma.example/activities/react-2",
        type: "EmojiReact",
        actor: "https://pleroma.example/users/secret_dave",
        object: post.uri,
        content: "🎉",
      },
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(1);

    // Delete(Actor) by Carol purges her anonymous like hash
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://misskey.example/activities/delete-carol",
      type: "Delete",
      actor: "https://misskey.example/users/secret_carol",
      object: "https://misskey.example/users/secret_carol",
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(0);
  });

  it("enforces domain/actor blocks and followers-only post visibility on incoming likes", async () => {
    const publicPost = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Public post",
      visibility: "public",
    });
    const followersPost = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Followers-only post",
      visibility: "followers",
    });

    await dbCtx.db.insert(blockedDomains).values({ domain: "spam.example", reason: "spam" });
    await dbCtx.db.insert(blockedActors).values({
      actorUri: "https://other.example/users/troll",
      domain: "other.example",
      reason: "troll",
    });
    await dbCtx.db.insert(followers).values({
      actorUri: "https://trusted.example/users/friend",
      inboxUri: "https://trusted.example/users/friend/inbox",
      sharedInboxUri: "https://trusted.example/inbox",
      domain: "trusted.example",
    });

    // Blocked domain (including subdomain) and blocked actor are ignored
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://sub.spam.example/like/1",
      type: "Like",
      actor: "https://sub.spam.example/users/bot",
      object: publicPost.uri,
    });
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://other.example/like/1",
      type: "Like",
      actor: "https://other.example/users/troll",
      object: publicPost.uri,
    });

    // Non-follower liking a followers-only post is ignored
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://stranger.example/like/1",
      type: "Like",
      actor: "https://stranger.example/users/stranger",
      object: followersPost.uri,
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(0);

    // Active follower liking the followers-only post succeeds
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://trusted.example/like/1",
      type: "Like",
      actor: "https://trusted.example/users/friend",
      object: followersPost.uri,
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(1);

    // Operator blocking that actor also purges their anonymous like
    await blockActorAndReject(dbCtx, config, instance.federation, {
      actorUri: "https://trusted.example/users/friend",
      domain: "trusted.example",
      reason: "test block",
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(0);
  });

  it("toggles like count visibility via admin settings (public / admin / hidden) across timeline, partial, card API, and thread", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Visibility toggle test",
    });
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://mastodon.example/like/vis-1",
      type: "Like",
      actor: "https://mastodon.example/users/fan",
      object: post.uri,
    });

    const saveLikeVis = async (mode: "public" | "admin" | "hidden") => {
      const fd = new FormData();
      fd.append("csrf_token", csrfToken);
      fd.append("site_name", "Alice Notes");
      fd.append("like_count_visibility", mode);
      const res = await instance.app.request("https://likes.solilu.example/admin/settings", {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
        },
        body: fd,
      });
      expect(res.status).toBe(302);
    };

    // 1. public -> visible to both anonymous and admin (timeline, partial, card, thread)
    await saveLikeVis("public");
    expect(await (await instance.app.request("https://likes.solilu.example/")).text()).toContain(
      'data-like-count="1"',
    );
    expect(
      await (
        await instance.app.request("https://likes.solilu.example/", {
          headers: { Cookie: cookieHeader },
        })
      ).text(),
    ).toContain('data-like-count="1"');
    const cardPublic = (await (
      await instance.app.request(`https://likes.solilu.example/api/posts/${post.id}/card`)
    ).json()) as { html: string };
    expect(cardPublic.html).toContain('data-like-count="1"');

    // 2. admin -> hidden from anonymous, visible to admin
    await saveLikeVis("admin");
    expect(
      await (await instance.app.request("https://likes.solilu.example/")).text(),
    ).not.toContain("data-like-count");
    expect(
      await (await instance.app.request(`https://likes.solilu.example/posts/${post.id}`)).text(),
    ).not.toContain("data-like-count");
    const partialAnon = (await (
      await instance.app.request("https://likes.solilu.example/?partial=1", {
        headers: { Accept: "application/json" },
      })
    ).json()) as { html: string };
    expect(partialAnon.html).not.toContain("data-like-count");

    expect(
      await (
        await instance.app.request("https://likes.solilu.example/", {
          headers: { Cookie: cookieHeader },
        })
      ).text(),
    ).toContain('data-like-count="1"');
    expect(
      await (
        await instance.app.request(`https://likes.solilu.example/posts/${post.id}`, {
          headers: { Cookie: cookieHeader },
        })
      ).text(),
    ).toContain('data-like-count="1"');

    // 3. hidden -> hidden from both anonymous and admin
    await saveLikeVis("hidden");
    expect(
      await (await instance.app.request("https://likes.solilu.example/")).text(),
    ).not.toContain("data-like-count");
    expect(
      await (
        await instance.app.request("https://likes.solilu.example/", {
          headers: { Cookie: cookieHeader },
        })
      ).text(),
    ).not.toContain("data-like-count");

    // Admin settings page renders the selector with "hidden" selected
    const settingsHtml = await (
      await instance.app.request("https://likes.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(settingsHtml).toContain('name="like_count_visibility"');
    expect(settingsHtml).toMatch(/<option value="hidden" selected(?:="")?>/);
    expect(
      await (
        await instance.app.request("https://likes.solilu.example/", {
          headers: { Cookie: cookieHeader },
        })
      ).text(),
    ).not.toContain("data-toggle-like");
  });

  it("allows logged-in operator to toggle self-like on their own posts via CSRF-protected endpoint", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Self-like post",
    });

    // Unauthenticated request is rejected
    const anonRes = await instance.app.request(
      `https://likes.solilu.example/admin/posts/${post.id}/like`,
      { method: "POST" },
    );
    expect(anonRes.status).toBe(302);

    // Missing CSRF token is rejected with 403
    const noCsrfRes = await instance.app.request(
      `https://likes.solilu.example/admin/posts/${post.id}/like`,
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      },
    );
    expect(noCsrfRes.status).toBe(403);

    // Admin sees unliked toggle button even at 0 likes
    const beforeHtml = await (
      await instance.app.request("https://likes.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(beforeHtml).toContain(`data-toggle-like="${post.id}"`);
    expect(beforeHtml).toContain('data-liked="0"');

    // Toggle ON -> liked=true, likeCount=1
    const likeOnRes = await instance.app.request(
      `https://likes.solilu.example/admin/posts/${post.id}/like`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
          "X-CSRF-Token": csrfToken,
          Accept: "application/json",
        },
      },
    );
    expect(likeOnRes.status).toBe(200);
    expect(await likeOnRes.json()).toEqual({ ok: true, liked: true, likeCount: 1 });

    // Rendered admin HTML shows data-liked="1" and count=1; anonymous sees read-only count=1
    const likedAdminHtml = await (
      await instance.app.request("https://likes.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(likedAdminHtml).toContain('data-liked="1"');
    expect(likedAdminHtml).toContain('data-like-count="1"');

    const likedAnonHtml = await (
      await instance.app.request("https://likes.solilu.example/")
    ).text();
    expect(likedAnonHtml).not.toContain("data-toggle-like");
    expect(likedAnonHtml).toContain('data-like-count="1"');

    // Toggle OFF -> liked=false, likeCount=0
    const likeOffRes = await instance.app.request(
      `https://likes.solilu.example/admin/posts/${post.id}/like`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
          "X-CSRF-Token": csrfToken,
          Accept: "application/json",
        },
      },
    );
    expect(likeOffRes.status).toBe(200);
    expect(await likeOffRes.json()).toEqual({ ok: true, liked: false, likeCount: 0 });

    // Deleting a post also removes any remaining anonymous post_likes records
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://mastodon.example/like/before-delete",
      type: "Like",
      actor: "https://mastodon.example/users/fan",
      object: post.uri,
    });
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(1);
    await deleteAndFederatePost(dbCtx, config, instance.federation, post.id);
    expect(await dbCtx.db.select().from(postLikes)).toHaveLength(0);
  });
});
