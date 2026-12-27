import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAndFederatePost, deleteAndFederatePost, updateAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, blockedDomains, followers, posts } from "../src/db/schema.js";
import { getActiveFollowerRecipients, recordDeliveryFailure } from "../src/queue/delivery.js";

function makeTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    LOCAL_MEDIA_DIR: "/tmp/solilu-test-media",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

describe("ActivityPub protocol, guardrails, GUI, PWA, and feeds", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;

  beforeEach(async () => {
    config = makeTestConfig();
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
    await initializeSoloInstance(dbCtx, config, {
      username: "alice",
      displayName: "Alice Solo",
      siteName: "Alice's Solilu",
      contactEmail: "alice@solilu.example",
    });
    instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });
  });

  afterEach(async () => {
    instance.localQueue?.stop();
    await dbCtx.close();
  });

  it("serves WebFinger (RFC 7033) and NodeInfo 2.1", async () => {
    const wf = await instance.app.request(
      "https://solilu.example/.well-known/webfinger?resource=acct:alice@solilu.example",
    );
    expect(wf.status).toBe(200);
    expect(wf.headers.get("content-type")).toContain("application/jrd+json");
    const wfJson = (await wf.json()) as {
      subject: string;
      links: Array<{ rel: string; href?: string }>;
    };
    expect(wfJson.subject).toBe("acct:alice@solilu.example");
    expect(
      wfJson.links.some(
        (l) => l.rel === "self" && l.href === "https://solilu.example/users/alice",
      ),
    ).toBe(true);

    const niDiscovery = await instance.app.request(
      "https://solilu.example/.well-known/nodeinfo",
    );
    expect(niDiscovery.status).toBe(200);

    const ni = await instance.app.request("https://solilu.example/nodeinfo/2.1");
    expect(ni.status).toBe(200);
    const niJson = (await ni.json()) as {
      software: { name: string };
      protocols: string[];
      openRegistrations: boolean;
      usage: { users: { total: number }; localPosts: number };
    };
    expect(niJson.software.name).toBe("solilu");
    expect(niJson.protocols).toContain("activitypub");
    expect(niJson.openRegistrations).toBe(false);
    expect(niJson.usage.users.total).toBe(1);
    expect(niJson.usage.localPosts).toBe(0);
  });

  it("performs content negotiation with Vary: Accept and includes FEP-2c59 webfinger & FEP-5feb flags", async () => {
    const apRes = await instance.app.request("https://solilu.example/users/alice", {
      headers: { Accept: "application/activity+json" },
    });
    expect(apRes.status).toBe(200);
    expect(apRes.headers.get("vary")?.toLowerCase()).toContain("accept");
    const actorDoc = (await apRes.json()) as Record<string, unknown>;
    expect(actorDoc.type).toBe("Person");
    expect(actorDoc.preferredUsername).toBe("alice");
    expect(actorDoc.webfinger).toBe("acct:alice@solilu.example");
    expect(actorDoc.discoverable).toBe(false);
    expect(actorDoc.indexable).toBe(false);
    // Misskey requires `publicKey` to be a single object with string `id` (not an array)
    expect(Array.isArray(actorDoc.publicKey)).toBe(false);
    expect(typeof (actorDoc.publicKey as { id?: unknown } | undefined)?.id).toBe("string");
    expect(Array.isArray(actorDoc.assertionMethod)).toBe(true);

    // Equivalent ld+json profile Accept header
    const ldRes = await instance.app.request("https://solilu.example/users/alice", {
      headers: {
        Accept: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
      },
    });
    expect(ldRes.status).toBe(200);

    // Browser HTML request gets redirected to HTML timeline, not JSON-LD
    const htmlRes = await instance.app.request("https://solilu.example/users/alice", {
      headers: { Accept: "text/html" },
    });
    expect(htmlRes.status).toBe(302);
    expect(htmlRes.headers.get("vary")?.toLowerCase()).toContain("accept");
  });

  it("strictly denies access to /users/:username/followers with 403 Forbidden", async () => {
    const resAp = await instance.app.request(
      "https://solilu.example/users/alice/followers",
      { headers: { Accept: "application/activity+json" } },
    );
    expect(resAp.status).toBe(403);

    const resHtml = await instance.app.request(
      "https://solilu.example/users/alice/followers",
      { headers: { Accept: "text/html" } },
    );
    expect(resHtml.status).toBe(403);
  });

  it("creates self-thread notes with CW/hashtags, updates them, and returns 410 Tombstone without formerType on delete", async () => {
    const root = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Root post #solilu",
      cwSummary: "Spoiler warning",
      isSensitive: true,
    });

    const child = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Self-reply continuing the thread",
      inReplyToPostId: root.id,
    });

    expect(child.inReplyToPostId).toBe(root.id);
    expect(child.rootPostId).toBe(root.id);

    // Fetch child Note as JSON-LD
    const noteRes = await instance.app.request(`https://solilu.example/posts/${child.id}`, {
      headers: { Accept: "application/activity+json" },
    });
    expect(noteRes.status).toBe(200);
    const noteDoc = (await noteRes.json()) as Record<string, unknown>;
    expect(noteDoc.type).toBe("Note");
    expect(noteDoc.inReplyTo).toBe(`https://solilu.example/posts/${root.id}`);
    expect(["as:Public", "https://www.w3.org/ns/activitystreams#Public"]).toContain(
      noteDoc.to,
    );

    // Fetch root Note as JSON-LD and verify CW + Hashtag
    const rootRes = await instance.app.request(`https://solilu.example/posts/${root.id}`, {
      headers: { Accept: "application/activity+json" },
    });
    const rootDoc = (await rootRes.json()) as Record<string, unknown>;
    expect(rootDoc.summary).toBe("Spoiler warning");
    expect(rootDoc.sensitive).toBe(true);

    // Edit post
    await updateAndFederatePost(dbCtx, config, instance.federation, root.id, {
      contentMarkdown: "Edited root post #solilu",
    });
    const editedRes = await instance.app.request(`https://solilu.example/posts/${root.id}`, {
      headers: { Accept: "application/activity+json" },
    });
    const editedDoc = (await editedRes.json()) as Record<string, unknown>;
    expect(String(editedDoc.content)).toContain("Edited root post");
    expect(editedDoc.updated).toBeDefined();

    // Delete post => 410 Gone Tombstone WITHOUT formerType
    await deleteAndFederatePost(dbCtx, config, instance.federation, root.id);
    const deletedRes = await instance.app.request(`https://solilu.example/posts/${root.id}`, {
      headers: { Accept: "application/activity+json" },
    });
    expect(deletedRes.status).toBe(410);
    const tombDoc = (await deletedRes.json()) as Record<string, unknown>;
    expect(tombDoc.type).toBe("Tombstone");
    expect(tombDoc.formerType).toBeUndefined();
  });

  it("discards external Create(Note), Like, and EmojiReact with 202 Accepted without storing anything", async () => {
    const queueAbort = new AbortController();
    const immediateApp = createApp(dbCtx, config, { autoProcessLocalQueue: true });
    void immediateApp.federation.startQueue({ dbCtx, config }, { signal: queueAbort.signal });

    try {
      const externalCreate = {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: "https://remote.example/activities/create-1",
        type: "Create",
        actor: "https://remote.example/users/bob",
        object: {
          id: "https://remote.example/notes/1",
          type: "Note",
          attributedTo: "https://remote.example/users/bob",
          content: "<p>External reply or DM that MUST be ignored</p>",
        },
      };

      const resCreate = await immediateApp.app.request(
        "https://solilu.example/users/alice/inbox",
        {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify(externalCreate),
        },
      );
      expect(resCreate.status).toBe(202);

      const externalLike = {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: "https://remote.example/activities/like-1",
        type: "Like",
        actor: "https://remote.example/users/bob",
        object: "https://solilu.example/posts/nonexistent",
      };
      const resLike = await immediateApp.app.request(
        "https://solilu.example/users/alice/inbox",
        {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify(externalLike),
        },
      );
      expect(resLike.status).toBe(202);

      const externalEmojiReact = {
        "@context": [
          "https://www.w3.org/ns/activitystreams",
          { EmojiReact: "http://litepub.social/ns#EmojiReact" },
        ],
        id: "https://misskey.example/activities/react-1",
        type: "EmojiReact",
        actor: "https://misskey.example/users/carol",
        object: "https://solilu.example/posts/nonexistent",
        content: ":custom_blob:",
      };
      const resReact = await immediateApp.app.request(
        "https://solilu.example/users/alice/inbox",
        {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify(externalEmojiReact),
        },
      );
      expect(resReact.status).toBe(202);

      await immediateApp.localQueue?.drain();
      const storedPosts = await dbCtx.db.select().from(posts);
      expect(storedPosts).toHaveLength(0);
    } finally {
      queueAbort.abort();
      immediateApp.localQueue?.stop();
    }
  });

  it("enforces FEP-fe34 origin verification on Undo(Follow) and Delete(Actor), plus domain blocks", async () => {
    // Seed a follower directly
    await dbCtx.db.insert(followers).values({
      actorUri: "https://remote.example/users/bob",
      inboxUri: "https://remote.example/users/bob/inbox",
      sharedInboxUri: "https://remote.example/inbox",
      domain: "remote.example",
    });

    const queueAbort = new AbortController();
    const immediateApp = createApp(dbCtx, config, { autoProcessLocalQueue: true });
    void immediateApp.federation.startQueue({ dbCtx, config }, { signal: queueAbort.signal });

    try {
      // Forged cross-origin Delete(Actor) MUST NOT remove bob
      const forgedDelete = {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: "https://evil.example/activities/del-1",
        type: "Delete",
        actor: "https://evil.example/users/mallory",
        object: "https://remote.example/users/bob",
      };
      await immediateApp.app.request("https://solilu.example/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/activity+json" },
        body: JSON.stringify(forgedDelete),
      });
      await new Promise((r) => setTimeout(r, 80));
      await immediateApp.localQueue?.drain();

      let currentFollowers = await dbCtx.db.select().from(followers);
      expect(currentFollowers).toHaveLength(1);

      // Legitimate same-origin Delete(Actor) removes bob immediately
      const realDelete = {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: "https://remote.example/activities/del-2",
        type: "Delete",
        actor: "https://remote.example/users/bob",
        object: "https://remote.example/users/bob",
      };
      await immediateApp.app.request("https://solilu.example/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/activity+json" },
        body: JSON.stringify(realDelete),
      });
      await new Promise((r) => setTimeout(r, 80));
      await immediateApp.localQueue?.drain();

      currentFollowers = await dbCtx.db.select().from(followers);
      expect(currentFollowers).toHaveLength(0);

      // Blocked domain check
      await dbCtx.db.insert(blockedDomains).values({
        domain: "spam.example",
        reason: "spam",
      });
      const blockedFollow = {
        "@context": "https://www.w3.org/ns/activitystreams",
        id: "https://spam.example/activities/follow-1",
        type: "Follow",
        actor: "https://spam.example/users/bot",
        object: "https://solilu.example/users/alice",
      };
      const resBlocked = await immediateApp.app.request(
        "https://solilu.example/users/alice/inbox",
        {
          method: "POST",
          headers: { "Content-Type": "application/activity+json" },
          body: JSON.stringify(blockedFollow),
        },
      );
      expect(resBlocked.status).toBe(202);
      await new Promise((r) => setTimeout(r, 80));
      await immediateApp.localQueue?.drain();

      const afterBlocked = await dbCtx.db
        .select()
        .from(followers)
        .where(eq(followers.domain, "spam.example"));
      expect(afterBlocked).toHaveLength(0);
    } finally {
      queueAbort.abort();
      immediateApp.localQueue?.stop();
    }
  });

  it("trips the 7-day dead-server circuit breaker on continuous delivery failures", async () => {
    await dbCtx.db.insert(followers).values({
      actorUri: "https://down.example/users/dave",
      inboxUri: "https://down.example/users/dave/inbox",
      sharedInboxUri: "https://down.example/inbox",
      domain: "down.example",
    });

    const day0 = new Date("2026-01-01T00:00:00Z");
    const day3 = new Date("2026-01-04T00:00:00Z");
    const day8 = new Date("2026-01-09T00:00:00Z");

    const r1 = await recordDeliveryFailure(dbCtx, "https://down.example/inbox", day0);
    expect(r1.markedDead).toBe(false);
    expect(await getActiveFollowerRecipients(dbCtx)).toHaveLength(1);

    const r2 = await recordDeliveryFailure(dbCtx, "https://down.example/inbox", day3);
    expect(r2.markedDead).toBe(false);

    const r3 = await recordDeliveryFailure(dbCtx, "https://down.example/inbox", day8);
    expect(r3.markedDead).toBe(true);
    expect(await getActiveFollowerRecipients(dbCtx)).toHaveLength(0);
  });

  it("renders public HTML, PWA manifest/SW, Atom/RSS feeds, legal pages, and protects /admin", async () => {
    const home = await instance.app.request("https://solilu.example/");
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain("Alice&#39;s Solilu");
    expect(homeHtml).toContain("@alice@solilu.example");
    expect(homeHtml).toContain("/privacy");
    expect(homeHtml).toContain("/about");

    const about = await instance.app.request("https://solilu.example/about");
    expect(about.status).toBe(200);
    const privacy = await instance.app.request("https://solilu.example/privacy");
    expect(privacy.status).toBe(200);

    const manifest = await instance.app.request("https://solilu.example/manifest.webmanifest");
    expect(manifest.status).toBe(200);
    const mJson = (await manifest.json()) as { name: string; display: string; icons: unknown[] };
    expect(mJson.name).toBe("Alice's Solilu");
    expect(mJson.display).toBe("standalone");
    expect(mJson.icons.length).toBeGreaterThanOrEqual(3);

    const sw = await instance.app.request("https://solilu.example/sw.js");
    expect(sw.status).toBe(200);
    const swText = await sw.text();
    expect(swText).toContain("application/activity+json");
    expect(swText).toContain("/admin");

    const atom = await instance.app.request("https://solilu.example/feed.xml");
    expect(atom.status).toBe(200);
    expect(atom.headers.get("content-type")).toContain("application/atom+xml");

    const rss = await instance.app.request("https://solilu.example/rss.xml");
    expect(rss.status).toBe(200);
    expect(rss.headers.get("content-type")).toContain("application/rss+xml");

    // Admin dashboard and compose screen redirect when unauthenticated
    const adminRes = await instance.app.request("https://solilu.example/admin");
    expect(adminRes.status).toBe(302);
    expect(adminRes.headers.get("location")).toBe("/admin/login");

    const composeRes = await instance.app.request("https://solilu.example/admin/compose");
    expect(composeRes.status).toBe(302);
    expect(composeRes.headers.get("location")).toBe("/admin/login");
  });

  it("supports multiple image attachments with per-image alt texts in Note JSON-LD", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Photo gallery post",
      attachments: [
        {
          storagePath: "posts/1.webp",
          publicUrl: "https://solilu.example/media/posts/1.webp",
          mediaType: "image/webp",
          altText: "First photo",
          width: 800,
          height: 600,
          blurhash: "L00000",
        },
        {
          storagePath: "posts/2.webp",
          publicUrl: "https://solilu.example/media/posts/2.webp",
          mediaType: "image/webp",
          altText: "Second photo",
          width: 800,
          height: 600,
          blurhash: "L00000",
        },
        {
          storagePath: "posts/3.webp",
          publicUrl: "https://solilu.example/media/posts/3.webp",
          mediaType: "image/webp",
          altText: "Third photo",
          width: 800,
          height: 600,
          blurhash: "L00000",
        },
      ],
    });

    expect(post.attachments).toHaveLength(3);

    const noteRes = await instance.app.request(`https://solilu.example/posts/${post.id}`, {
      headers: { Accept: "application/activity+json" },
    });
    expect(noteRes.status).toBe(200);
    const noteDoc = (await noteRes.json()) as {
      attachment: Array<{ url: string; name: string }>;
    };
    expect(Array.isArray(noteDoc.attachment)).toBe(true);
    expect(noteDoc.attachment).toHaveLength(3);
    expect(noteDoc.attachment.map((a) => a.name)).toEqual([
      "First photo",
      "Second photo",
      "Third photo",
    ]);

    // Public HTML keeps <img alt="..."> for accessibility without overlaying visible ALT badges or lightbox caption text
    const htmlRes = await instance.app.request(`https://solilu.example/posts/${post.id}`, {
      headers: { Accept: "text/html" },
    });
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('alt="First photo"');
    expect(html).not.toContain(">ALT<");
    expect(html).not.toContain("solilu-lightbox-alt");
    expect(html).not.toContain('data-close-dialog="solilu-lightbox"');
    expect(html).toContain('id="solilu-lightbox"');
    // Post menu exposes Copy URL to all visitors while keeping Edit/Delete admin-only
    expect(html).toContain("data-post-menu");
    expect(html).toContain(`data-copy-url="https://solilu.example/posts/${post.id}"`);
    expect(html).not.toContain(`/admin/posts/${post.id}/edit`);
    expect(html).not.toContain(`/admin/posts/${post.id}/delete`);
  });

  it("supports keyword search, date-range filtering (including start-date-only), and asc/desc sorting", async () => {
    const p1 = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Morning matcha tea #cafe",
    });
    const p2 = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Afternoon walk in the park",
      cwSummary: "Matcha dessert spoiler",
    });
    const p3 = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Evening coding session",
    });

    // Assign distinct timestamps across days (JST)
    await dbCtx.db
      .update(posts)
      .set({ publishedAt: new Date("2026-05-01T10:00:00+09:00") })
      .where(eq(posts.id, p1.id));
    await dbCtx.db
      .update(posts)
      .set({ publishedAt: new Date("2026-05-10T15:00:00+09:00") })
      .where(eq(posts.id, p2.id));
    await dbCtx.db
      .update(posts)
      .set({ publishedAt: new Date("2026-05-20T20:00:00+09:00") })
      .where(eq(posts.id, p3.id));

    // Keyword search (matches body in p1 and CW in p2) + ascending order
    const searchAsc = await instance.app.request(
      "https://solilu.example/?q=matcha&sort=asc",
    );
    expect(searchAsc.status).toBe(200);
    const searchAscHtml = await searchAsc.text();
    expect(searchAscHtml).toContain("Morning matcha tea");
    expect(searchAscHtml).toContain("Matcha dessert spoiler");
    expect(searchAscHtml).not.toContain("Evening coding session");
    expect(searchAscHtml.indexOf("Morning matcha tea")).toBeLessThan(
      searchAscHtml.indexOf("Matcha dessert spoiler"),
    );

    // Keyword search descending order (default)
    const searchDesc = await instance.app.request(
      "https://solilu.example/?q=matcha&sort=desc",
    );
    const searchDescHtml = await searchDesc.text();
    expect(searchDescHtml.indexOf("Matcha dessert spoiler")).toBeLessThan(
      searchDescHtml.indexOf("Morning matcha tea"),
    );

    // Date range: start date ONLY (from=2026-05-10, no `to`) => p2 and p3
    const fromOnly = await instance.app.request(
      "https://solilu.example/?from=2026-05-10&sort=asc",
    );
    const fromOnlyHtml = await fromOnly.text();
    expect(fromOnlyHtml).not.toContain("Morning matcha tea");
    expect(fromOnlyHtml).toContain("Afternoon walk in the park");
    expect(fromOnlyHtml).toContain("Evening coding session");
    expect(fromOnlyHtml.indexOf("Afternoon walk in the park")).toBeLessThan(
      fromOnlyHtml.indexOf("Evening coding session"),
    );

    // Date range: start + end date (2026-05-01 .. 2026-05-10) => p1 and p2
    const bounded = await instance.app.request(
      "https://solilu.example/?from=2026-05-01&to=2026-05-10",
    );
    const boundedHtml = await bounded.text();
    expect(boundedHtml).toContain("Morning matcha tea");
    expect(boundedHtml).toContain("Afternoon walk in the park");
    expect(boundedHtml).not.toContain("Evening coding session");
  });

  it("enforces followers-only visibility across public HTML, feeds, NodeInfo, and ActivityPub Note GET", async () => {
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Public hello world",
      visibility: "public",
    });
    const secret = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Followers-only secret note #private",
      visibility: "followers",
    });

    // Unauthenticated public timeline MUST NOT show followers-only post
    const homeHtml = await (await instance.app.request("https://solilu.example/")).text();
    expect(homeHtml).toContain("Public hello world");
    expect(homeHtml).not.toContain("Followers-only secret note");

    // Unauthenticated search MUST NOT leak followers-only post
    const searchHtml = await (
      await instance.app.request("https://solilu.example/?q=secret")
    ).text();
    expect(searchHtml).not.toContain("Followers-only secret note");

    // Unauthenticated individual HTML page returns 404
    const postHtmlRes = await instance.app.request(
      `https://solilu.example/posts/${secret.id}`,
      { headers: { Accept: "text/html" } },
    );
    expect(postHtmlRes.status).toBe(404);

    // Atom & RSS feeds MUST NOT leak followers-only post
    const atomText = await (await instance.app.request("https://solilu.example/feed.xml")).text();
    expect(atomText).toContain("Public hello world");
    expect(atomText).not.toContain("Followers-only secret note");

    // NodeInfo localPosts only counts public posts
    const ni = (await (
      await instance.app.request("https://solilu.example/nodeinfo/2.1")
    ).json()) as { usage: { localPosts: number } };
    expect(ni.usage.localPosts).toBe(1);

    // Unsigned ActivityPub GET for followers-only Note MUST be rejected (401)
    const apRes = await instance.app.request(
      `https://solilu.example/posts/${secret.id}`,
      { headers: { Accept: "application/activity+json" } },
    );
    expect(apRes.status).toBe(401);
  });

  it("supports MP4 video upload (init/upload/post), Range 206 streaming, HTML <video>, ActivityPub Document, feeds, and cleanup on delete", async () => {
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    expect(actorRow).toBeDefined();
    const session = await createAdminSession(dbCtx, actorRow!.id);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    // Build a minimal valid MP4 with metadata box to verify end-to-end sanitization
    const box = (type: string, ...parts: Buffer[]) => {
      const body = Buffer.concat(parts);
      const hdr = Buffer.alloc(8);
      hdr.writeUInt32BE(8 + body.length, 0);
      hdr.write(type, 4, 4, "latin1");
      return Buffer.concat([hdr, body]);
    };
    const ftyp = box("ftyp", Buffer.from("mp42"), Buffer.alloc(4), Buffer.from("isommp42"));
    const mdat = box("mdat", Buffer.from("TEST_VIDEO_PAYLOAD_BYTES_1234567890"));
    const mvhd = Buffer.alloc(100);
    mvhd.writeUInt32BE(1000, 12);
    mvhd.writeUInt32BE(3000, 16);
    const tkhd = Buffer.alloc(84);
    tkhd.writeInt32BE(0x00010000, 40);
    tkhd.writeInt32BE(0x00010000, 56);
    tkhd.writeUInt32BE(1280 * 65536, 76);
    tkhd.writeUInt32BE(720 * 65536, 80);
    const mdhd = Buffer.alloc(24);
    const hdlr = Buffer.concat([Buffer.alloc(8), Buffer.from("vide"), Buffer.alloc(12), Buffer.from("Cam\0")]);
    const stsd = Buffer.concat([Buffer.alloc(8), Buffer.from([0, 0, 0, 16]), Buffer.from("avc1"), Buffer.alloc(8)]);
    const stco = Buffer.alloc(12);
    stco.writeUInt32BE(1, 4);
    stco.writeUInt32BE(ftyp.length + 8, 8);
    const trak = box(
      "trak",
      box("tkhd", tkhd),
      box("mdia", box("mdhd", mdhd), box("hdlr", hdlr), box("minf", box("stbl", box("stsd", stsd), box("stco", stco)))),
    );
    const moov = box("moov", box("mvhd", mvhd), box("meta", Buffer.from("com.android.version=14")), trak);
    const sampleMp4 = Buffer.concat([ftyp, mdat, moov]);

    const posterJpeg = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 34, g: 197, b: 94 } },
    })
      .jpeg()
      .toBuffer();

    // 1. /admin/media/video/init
    const initRes = await instance.app.request("https://solilu.example/admin/media/video/init", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify({ contentType: "video/mp4", size: sampleMp4.length }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { mode: string; uploadUrl: string };
    expect(initJson.mode).toBe("server");

    // 2. /admin/media/video/upload with video + poster
    const uploadForm = new FormData();
    uploadForm.append("csrf_token", session.csrfToken);
    uploadForm.append("video", new File([sampleMp4], "clip.mp4", { type: "video/mp4" }));
    uploadForm.append("poster", new File([posterJpeg], "poster.jpg", { type: "image/jpeg" }));

    const uploadRes = await instance.app.request("https://solilu.example/admin/media/video/upload", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-CSRF-Token": session.csrfToken,
      },
      body: uploadForm,
    });
    expect(uploadRes.status).toBe(200);
    const uploadJson = (await uploadRes.json()) as {
      token: string;
      publicUrl: string;
      posterUrl: string;
      mediaType: string;
      width: number;
      height: number;
    };
    expect(uploadJson.mediaType).toBe("video/mp4");
    expect(uploadJson.width).toBe(1280);
    expect(uploadJson.height).toBe(720);
    expect(uploadJson.publicUrl).toMatch(/\.mp4$/);
    expect(uploadJson.posterUrl).toMatch(/\.webp$/);

    // 3. Publish post with uploaded video token
    const postForm = new FormData();
    postForm.append("csrf_token", session.csrfToken);
    postForm.append("content_markdown", "Check out this video clip!");
    postForm.append("visibility", "public");
    postForm.append("uploaded_media_tokens", uploadJson.token);
    postForm.append("uploaded_media_alts", "Short test clip");

    const publishRes = await instance.app.request("https://solilu.example/admin/posts", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
      },
      body: postForm,
    });
    expect(publishRes.status).toBe(302);

    const [savedPost] = await dbCtx.db.select().from(posts).limit(1);
    expect(savedPost).toBeDefined();

    // 4. Local /media/* supports HEAD, Accept-Ranges, 206 Partial Content, and 416 for invalid range
    const headRes = await instance.app.request(uploadJson.publicUrl, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("video/mp4");
    expect(headRes.headers.get("accept-ranges")).toBe("bytes");
    const totalLen = Number(headRes.headers.get("content-length"));
    expect(totalLen).toBeGreaterThan(32);

    const rangeRes = await instance.app.request(uploadJson.publicUrl, {
      headers: { Range: "bytes=0-23" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("video/mp4");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-23/${totalLen}`);
    const rangeBytes = Buffer.from(await rangeRes.arrayBuffer());
    expect(rangeBytes.length).toBe(24);
    expect(rangeBytes.subarray(4, 8).toString("latin1")).toBe("ftyp");

    const invalidRangeRes = await instance.app.request(uploadJson.publicUrl, {
      headers: { Range: `bytes=${totalLen + 100}-${totalLen + 200}` },
    });
    expect(invalidRangeRes.status).toBe(416);

    // 5. Public HTML renders <video controls playsinline preload="metadata" poster="...">
    const html = await (await instance.app.request("https://solilu.example/")).text();
    expect(html).toContain("<video");
    expect(html).toContain(`src="${uploadJson.publicUrl}"`);
    expect(html).toContain(`poster="${uploadJson.posterUrl}"`);
    expect(html).toContain('preload="metadata"');
    expect(html).toContain("Short test clip");

    // 6. ActivityPub Note JSON-LD emits Document attachment with video/mp4 and poster icon
    const apNoteRes = await instance.app.request(
      `https://solilu.example/posts/${savedPost!.id}`,
      { headers: { Accept: "application/activity+json" } },
    );
    expect(apNoteRes.status).toBe(200);
    const apNote = (await apNoteRes.json()) as {
      attachment?:
        | { type: string; mediaType: string; url: string; name?: string; width?: number; height?: number; icon?: { url?: string } }
        | Array<{ type: string; mediaType: string; url: string; name?: string; width?: number; height?: number; icon?: { url?: string } }>;
    };
    const attList = Array.isArray(apNote.attachment)
      ? apNote.attachment
      : apNote.attachment
        ? [apNote.attachment]
        : [];
    expect(attList).toHaveLength(1);
    expect(attList[0]!.type).toBe("Document");
    expect(attList[0]!.mediaType).toBe("video/mp4");
    expect(attList[0]!.url).toBe(uploadJson.publicUrl);
    expect(attList[0]!.name).toBe("Short test clip");
    expect(attList[0]!.width).toBe(1280);
    expect(attList[0]!.height).toBe(720);
    expect(attList[0]!.icon?.url).toBe(uploadJson.posterUrl);

    // 7. Atom & RSS feeds emit video enclosure and <video> HTML
    const atomXml = await (await instance.app.request("https://solilu.example/feed.xml")).text();
    expect(atomXml).toContain(`type="video/mp4"`);
    expect(atomXml).toContain("&lt;video ");

    const rssXml = await (await instance.app.request("https://solilu.example/rss.xml")).text();
    expect(rssXml).toContain(`type="video/mp4"`);
    expect(rssXml).toContain("&lt;video ");

    // 8. Deleting post removes both video and poster files from storage
    await deleteAndFederatePost(
      dbCtx,
      config,
      instance.federation,
      savedPost!.id,
      instance.mediaStorage,
    );
    const afterVideoRes = await instance.app.request(uploadJson.publicUrl);
    expect(afterVideoRes.status).toBe(404);
    const afterPosterRes = await instance.app.request(uploadJson.posterUrl);
    expect(afterPosterRes.status).toBe(404);
  });

  it("serves CSRF-protected /admin/preview with sanitized Markdown and <ruby> HTML", async () => {
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    const session = await createAdminSession(dbCtx, actorRow!.id);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

    // Missing CSRF token must be rejected
    const noCsrf = await instance.app.request("https://solilu.example/admin/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
      },
      body: JSON.stringify({ contentMarkdown: "**hello**" }),
    });
    expect(noCsrf.status).toBe(403);

    // Valid authenticated request returns sanitized preview HTML
    const okRes = await instance.app.request("https://solilu.example/admin/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify({
        contentMarkdown: "**太字** <ruby>漢字<rt>かんじ</rt></ruby> <script>alert(1)</script>",
      }),
    });
    expect(okRes.status).toBe(200);
    const json = (await okRes.json()) as { html: string };
    expect(json.html).toContain("<strong>太字</strong>");
    expect(json.html).toContain("<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>");
    expect(json.html).not.toContain("<script");
  });
});
