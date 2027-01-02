import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createAndFederatePost,
  deleteAndFederatePost,
  getPostWithAttachments,
  getThreadForPost,
  orderThreadPostsAsTree,
} from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, postAttachments, siteSettings } from "../src/db/schema.js";
import { renderProfileSummaryHtml } from "../src/security/sanitize.js";

function makeTestConfig(mediaDir: string): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://ui.solilu.example",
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

describe("Issue #32 UI brush-up: Air redesign, floating modals, profile auto-links, thread indicators, and thread delete behavior", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;
  let mediaDir: string;
  let cookieHeader: string;
  let csrfToken: string;

  beforeEach(async () => {
    mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-test-ui-redesign-"));
    config = makeTestConfig(mediaDir);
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
    fs.rmSync(mediaDir, { recursive: true, force: true });
  });

  it("auto-links http(s) URLs in profile summary safely while escaping HTML and rejecting unsafe schemes", async () => {
    const html = renderProfileSummaryHtml(
      'soliluはじめました\nmisskey : https://example.social/@alice\n(https://example.com/path_(1)).\n<script>alert(1)</script> javascript:alert(2)',
    );
    expect(html).toContain('href="https://example.social/@alice"');
    expect(html).toContain('rel="me nofollow noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('href="https://example.com/path_(1)"');
    expect(html).toContain(").<br");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');

    // Verify rendered inside ProfileCard on /
    await dbCtx.db
      .update(actor)
      .set({ summary: "Blog: https://example.org/blog" })
      .where(eq(actor.id, 1));
    const homeHtml = await (await instance.app.request("https://ui.solilu.example/")).text();
    expect(homeHtml).toContain('href="https://example.org/blog"');
    expect(homeHtml).toContain('rel="me nofollow noopener noreferrer"');
  });

  it("displays thread root indicator on parent posts with replies and respects followers-only privacy", async () => {
    const standalone = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Standalone post",
    });
    const root = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Thread root post",
    });

    // Before replies, neither post shows thread root indicator
    const beforeHtml = await (await instance.app.request("https://ui.solilu.example/")).text();
    expect(beforeHtml).not.toContain("data-thread-root-indicator");

    // Add 1 public reply and 1 followers-only reply under root
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Public child reply",
      inReplyToPostId: root.id,
      visibility: "public",
    });
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Private followers child reply",
      inReplyToPostId: root.id,
      visibility: "followers",
    });

    // Anonymous timeline sees count = 1 (only public reply counted, no leak of followers-only reply)
    const anonHtml = await (await instance.app.request("https://ui.solilu.example/")).text();
    expect(anonHtml).toContain("data-thread-root-indicator");
    expect(anonHtml).toMatch(
      /data-thread-root-indicator[^>]*class="[^"]*\btext-stone-400\b[^"]*\bhover:text-green-700\b/,
    );
    expect(anonHtml).toContain("スレッド (1)");
    expect(anonHtml).not.toContain("スレッド (2)");
    expect(anonHtml).toContain(`data-post-id="${standalone.id}"`);

    // Logged-in admin sees count = 2 (both public + followers-only replies)
    const adminHtml = await (
      await instance.app.request("https://ui.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtml).toContain("スレッド (2)");

    // Partial infinite scroll JSON also includes thread root indicator
    const partialJson = (await (
      await instance.app.request("https://ui.solilu.example/?partial=1", {
        headers: { Cookie: cookieHeader, Accept: "application/json" },
      })
    ).json()) as { html: string };
    expect(partialJson.html).toContain("data-thread-root-indicator");
    expect(partialJson.html).toContain("スレッド (2)");

    // Timeline child post shows muted "返信" label, whereas thread detail page omits the redundant label
    expect(anonHtml).toContain('<span class="solilu-label">返信</span>');
    const threadHtml = await (
      await instance.app.request(`https://ui.solilu.example/posts/${root.id}`)
    ).text();
    expect(threadHtml).not.toContain('<span class="solilu-label">返信</span>');
    expect(threadHtml).not.toContain("data-thread-root-indicator");

    // English locale renders "Thread (1)" and "Reply"
    await dbCtx.db.update(siteSettings).set({ locale: "en" }).where(eq(siteSettings.id, 1));
    const anonEnHtml = await (await instance.app.request("https://ui.solilu.example/")).text();
    expect(anonEnHtml).toContain("Thread (1)");
    expect(anonEnHtml).toContain('<span class="solilu-label">Reply</span>');
  });

  it("redirects to a remaining thread post when deleting the focused post in a thread, and to / when deleting the last post", async () => {
    const postA = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Root A",
    });
    const postB = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Child B",
      inReplyToPostId: postA.id,
    });
    const postC = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Grandchild C",
      inReplyToPostId: postB.id,
    });

    const deletePost = async (id: string, returnTo: string) => {
      const fd = new FormData();
      fd.append("csrf_token", csrfToken);
      fd.append("return_to", returnTo);
      const res = await instance.app.request(
        `https://ui.solilu.example/admin/posts/${id}/delete`,
        {
          method: "POST",
          headers: {
            Cookie: cookieHeader,
            Origin: config.APP_ORIGIN,
            "X-Solilu-Ajax": "1",
          },
          body: fd,
        },
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { ok: boolean; redirectUrl: string };
    };

    // 1. Viewing C (/posts/C) and deleting C -> navigates to direct parent B (/posts/B)
    expect(await deletePost(postC.id, `/posts/${postC.id}`)).toEqual({
      ok: true,
      redirectUrl: `/posts/${postB.id}`,
    });

    // 2. Viewing A (/posts/A?ref=test) and deleting A -> navigates to remaining thread post B (/posts/B)
    expect(await deletePost(postA.id, `/posts/${postA.id}?ref=test`)).toEqual({
      ok: true,
      redirectUrl: `/posts/${postB.id}`,
    });

    // 3. Viewing B (/posts/B) and deleting the last remaining post B -> falls back to timeline "/"
    expect(await deletePost(postB.id, `/posts/${postB.id}`)).toEqual({
      ok: true,
      redirectUrl: "/",
    });
  });

  it("serves timeline card JSON endpoint and admin edit data endpoint with proper access control", async () => {
    const root = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Detail root post",
      cwSummary: "Heads up",
    });
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Detail child reply",
      inReplyToPostId: root.id,
    });
    const followersOnly = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Secret followers post",
      visibility: "followers",
    });

    // Public card endpoint returns updated PostCard HTML including thread reply badge
    const rootCardRes = await instance.app.request(
      `https://ui.solilu.example/api/posts/${root.id}/card`,
      { headers: { Accept: "application/json" } },
    );
    expect(rootCardRes.status).toBe(200);
    const rootCardJson = (await rootCardRes.json()) as { id: string; html: string };
    expect(rootCardJson.id).toBe(root.id);
    expect(rootCardJson.html).toContain("data-thread-root-indicator");
    expect(rootCardJson.html).toContain("Detail root post");

    // Followers-only card returns 404 to anonymous, 200 to admin
    const anonSecretCard = await instance.app.request(
      `https://ui.solilu.example/api/posts/${followersOnly.id}/card`,
    );
    expect(anonSecretCard.status).toBe(404);

    const adminSecretCard = await instance.app.request(
      `https://ui.solilu.example/api/posts/${followersOnly.id}/card`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(adminSecretCard.status).toBe(200);
    const cardJson = (await adminSecretCard.json()) as { id: string; html: string };
    expect(cardJson.id).toBe(followersOnly.id);
    expect(cardJson.html).toContain("Secret followers post");

    // Admin edit data endpoint requires auth
    const anonEditData = await instance.app.request(
      `https://ui.solilu.example/admin/posts/${root.id}/data`,
    );
    expect(anonEditData.status).toBe(302);

    const adminEditData = await instance.app.request(
      `https://ui.solilu.example/admin/posts/${root.id}/data`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(adminEditData.status).toBe(200);
    const editJson = (await adminEditData.json()) as {
      id: string;
      contentMarkdown: string;
      cwSummary: string;
      isSensitive: boolean;
      attachmentsCount: number;
    };
    expect(editJson).toEqual({
      id: root.id,
      contentMarkdown: "Detail root post",
      cwSummary: "Heads up",
      isSensitive: true,
      visibility: "public",
      attachmentsCount: 0,
      attachments: [],
    });
  });

  it("renders Air UI compose/edit modals (without detail modal or sidebar compose nav), swipe/pinch lightbox markup, and organized settings groups", async () => {
    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Multi-image post",
    });
    await dbCtx.db.insert(postAttachments).values([
      {
        id: `${post.id}-img-1`,
        postId: post.id,
        storagePath: "posts/a.webp",
        publicUrl: "https://ui.solilu.example/media/posts/a.webp",
        mediaType: "image/webp",
        altText: "first",
        width: 800,
        height: 600,
        sortOrder: 0,
      },
      {
        id: `${post.id}-img-2`,
        postId: post.id,
        storagePath: "posts/b.webp",
        publicUrl: "https://ui.solilu.example/media/posts/b.webp",
        mediaType: "image/webp",
        altText: "second",
        width: 800,
        height: 600,
        sortOrder: 1,
      },
    ]);

    // Anonymous home page: swipe/pinch lightbox, toast, media-group; NO detail modal, admin modals, or back button in mobile header
    const anonHtml = await (await instance.app.request("https://ui.solilu.example/")).text();
    expect(anonHtml).not.toContain('id="solilu-detail-modal"');
    expect(anonHtml).not.toContain("data-header-back-link");
    expect(anonHtml).toContain('id="solilu-lightbox-stage"');
    expect(anonHtml).toContain('id="solilu-lightbox-track"');
    expect(anonHtml).toContain('id="solilu-lightbox-dots"');
    expect(anonHtml).toContain('id="solilu-toast"');
    expect(anonHtml).toContain("data-media-group");
    expect(anonHtml).not.toContain('id="solilu-compose-modal"');
    expect(anonHtml).not.toContain('id="solilu-edit-modal"');
    expect(anonHtml).not.toContain('id="solilu-alt-modal"');

    // Admin home page: includes single unified floating composer modal + ALT editor modal, without duplicate edit modal or sidebar compose link
    const adminHtml = await (
      await instance.app.request("https://ui.solilu.example/", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtml).toContain('id="solilu-compose-modal"');
    expect(adminHtml).toContain('id="solilu-alt-modal"');
    expect(adminHtml).toContain("data-media-preview-list");
    expect(adminHtml).toContain("grid-cols-2 gap-1.5 px-3.5 pb-2.5 sm:max-w-none sm:grid-cols-4");
    expect(adminHtml).not.toContain('id="solilu-edit-modal"');
    expect(adminHtml).toContain("data-open-compose-modal");
    expect(adminHtml).toContain("data-open-edit-post");
    expect(adminHtml).not.toContain("<span>投稿</span>");

    // Admin compose page: also uses compact preview grid and includes ALT editor modal
    const composeHtml = await (
      await instance.app.request("https://ui.solilu.example/admin/compose", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(composeHtml).toContain('id="solilu-alt-modal"');
    expect(composeHtml).toContain("grid-cols-2 gap-1.5 sm:max-w-none sm:grid-cols-4");

    // Admin settings page: grouped sections + visual profile image previews
    const settingsHtml = await (
      await instance.app.request("https://ui.solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(settingsHtml).toContain('id="profile-header-preview"');
    expect(settingsHtml).toContain('id="profile-avatar-preview"');
    expect(settingsHtml).toContain("基本情報");
    expect(settingsHtml).toContain("外観・テーマ");
    expect(settingsHtml).toContain("アイコン");
    expect(settingsHtml).toContain("タイムライン表示");
    expect(settingsHtml).toContain('id="solilu-unsaved-bar"');
    expect(settingsHtml).toContain("data-unsaved-bar-save");
    expect(settingsHtml).toContain("data-unsaved-bar-discard");
    expect(settingsHtml).toContain("data-solilu-fab");
    expect(settingsHtml.match(/data-dirty-save-form="1"/g)?.length).toBe(5);
    expect(settingsHtml).toContain('data-header-back-link="true"');
    expect(settingsHtml).not.toContain('data-smart-back="timeline"');

    // Thread page shows left back button with smart-back and centered thread title
    const threadPageHtml = await (
      await instance.app.request(`https://ui.solilu.example/posts/${post.id}`)
    ).text();
    expect(threadPageHtml).toContain('data-header-back-link="true" data-smart-back="timeline"');

    // Tag page shows left back button (fresh nav to /) and centered tag title
    const tagPageHtml = await (
      await instance.app.request("https://ui.solilu.example/tags/test")
    ).text();
    expect(tagPageHtml).toContain('data-header-back-link="true"');
    expect(tagPageHtml).not.toContain('data-smart-back="timeline"');

    // About & Privacy pages render structured h2 headings, prose-solilu-doc, and cross-links
    const aboutHtml = await (await instance.app.request("https://ui.solilu.example/about")).text();
    expect(aboutHtml).toContain('data-header-back-link="true" data-smart-back="timeline"');
    const aboutBodyMatch = /<div class="prose-solilu prose-solilu-doc[^>]*>([\s\S]*?)<\/div>/.exec(
      aboutHtml,
    );
    expect(aboutBodyMatch?.[1]?.trimStart().startsWith("<p>")).toBe(true);
    expect(aboutBodyMatch?.[1]).toContain("<h2>連合ポリシー・機能制限</h2>");
    expect(aboutHtml).toContain('href="/privacy"');

    const privacyHtml = await (
      await instance.app.request("https://ui.solilu.example/privacy")
    ).text();
    expect(privacyHtml).toContain('data-header-back-link="true" data-smart-back="timeline"');
    const privacyBodyMatch =
      /<div class="prose-solilu prose-solilu-doc[^>]*>([\s\S]*?)<\/div>/.exec(privacyHtml);
    expect(privacyBodyMatch?.[1]?.trimStart().startsWith("<h2>1. 取得する情報と利用目的</h2>")).toBe(
      true,
    );
    expect(privacyHtml).toContain('href="/about"');

    // Backwards compatibility: legacy templates starting with ## Title followed by ### sections
    // strip the duplicate leading heading and promote ### sections to <h2>
    await dbCtx.db
      .update(siteSettings)
      .set({
        privacyMarkdown: "## プライバシーポリシー\n\n### 1. 旧セクション\n本文\n\n#### 1.1 詳細",
      })
      .where(eq(siteSettings.id, 1));
    const legacyPrivacyHtml = await (
      await instance.app.request("https://ui.solilu.example/privacy")
    ).text();
    const legacyBodyMatch =
      /<div class="prose-solilu prose-solilu-doc[^>]*>([\s\S]*?)<\/div>/.exec(legacyPrivacyHtml);
    expect(legacyBodyMatch?.[1]).not.toContain("プライバシーポリシー");
    expect(legacyBodyMatch?.[1]).toContain("<h2>1. 旧セクション</h2>");
    expect(legacyBodyMatch?.[1]).toContain("<h3>1.1 詳細</h3>");
  });

  it("supports adding, removing, and updating ALT on attachments when editing a post", async () => {
    const png1 = await sharp({
      create: { width: 20, height: 20, channels: 3, background: { r: 34, g: 197, b: 94 } },
    })
      .png()
      .toBuffer();
    const png2 = await sharp({
      create: { width: 24, height: 24, channels: 3, background: { r: 59, g: 130, b: 246 } },
    })
      .png()
      .toBuffer();
    const png3 = await sharp({
      create: { width: 28, height: 28, channels: 3, background: { r: 234, g: 179, b: 8 } },
    })
      .png()
      .toBuffer();

    const stored1 = await instance.mediaStorage.put("posts/edit-keep.webp", png1, "image/webp");
    const stored2 = await instance.mediaStorage.put("posts/edit-remove.webp", png2, "image/webp");

    const post = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Original text",
      attachments: [
        {
          storagePath: stored1.storagePath,
          publicUrl: stored1.publicUrl,
          mediaType: "image/webp",
          altText: "old alt 1",
          width: 20,
          height: 20,
          blurhash: null,
        },
        {
          storagePath: stored2.storagePath,
          publicUrl: stored2.publicUrl,
          mediaType: "image/webp",
          altText: "will remove",
          width: 24,
          height: 24,
          blurhash: null,
        },
      ],
    });
    const keptAttId = post.attachments[0]!.id;

    // Keep attachment #1 with updated ALT, remove attachment #2, and upload a new image #3
    const fd = new FormData();
    fd.append("csrf_token", csrfToken);
    fd.append("content_markdown", "Updated text");
    fd.append("edit_attachments_present", "1");
    fd.append("keep_attachment_ids", keptAttId);
    fd.append("keep_attachment_alts", "updated alt 1");
    fd.append("images", new File([new Uint8Array(png3)], "added.png", { type: "image/png" }));
    fd.append("image_alts", "newly added image");

    const editRes = await instance.app.request(
      `https://ui.solilu.example/admin/posts/${post.id}/edit`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: config.APP_ORIGIN,
          "X-Solilu-Ajax": "1",
        },
        body: fd,
      },
    );
    expect(editRes.status).toBe(200);
    expect(await editRes.json()).toEqual({ ok: true, redirectUrl: `/posts/${post.id}` });

    const updated = await getPostWithAttachments(dbCtx, post.id);
    expect(updated?.contentMarkdown).toBe("Updated text");
    expect(updated?.attachments.length).toBe(2);
    expect(updated?.attachments[0]?.id).toBe(keptAttId);
    expect(updated?.attachments[0]?.altText).toBe("updated alt 1");
    expect(updated?.attachments[1]?.altText).toBe("newly added image");
    expect(updated?.attachments[1]?.mediaType).toBe("image/webp");

    // Removed attachment's file is cleaned up from storage while kept file remains
    expect(await instance.mediaStorage.getLocalFile?.(stored2.storagePath)).toBeNull();
    expect(await instance.mediaStorage.getLocalFile?.(stored1.storagePath)).not.toBeNull();
  });

  it("orders branching threads in depth-first tree order with indented guide borders and handles deleted intermediate parents", async () => {
    const postA = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Branch Root A",
    });
    const postB = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Branch Child B",
      inReplyToPostId: postA.id,
    });
    const postC = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Branch Child C",
      inReplyToPostId: postA.id,
    });
    const postB2 = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Branch Grandchild B2",
      inReplyToPostId: postB.id,
    });

    // Tree order groups B2 directly under B before C: A(0) -> B(1) -> B2(2) -> C(1)
    const thread = await getThreadForPost(dbCtx, postA.id);
    const ordered = orderThreadPostsAsTree(thread);
    expect(ordered.map((item) => ({ id: item.post.id, depth: item.depth }))).toEqual([
      { id: postA.id, depth: 0 },
      { id: postB.id, depth: 1 },
      { id: postB2.id, depth: 2 },
      { id: postC.id, depth: 1 },
    ]);

    // Rendered /posts/:id reflects tree order, depth attributes, and left guide borders without vertical connectors
    const threadHtml = await (
      await instance.app.request(`https://ui.solilu.example/posts/${postA.id}`)
    ).text();
    const idxA = threadHtml.indexOf("Branch Root A");
    const idxB = threadHtml.indexOf("Branch Child B");
    const idxB2 = threadHtml.indexOf("Branch Grandchild B2");
    const idxC = threadHtml.indexOf("Branch Child C");
    expect(idxA).toBeGreaterThan(-1);
    expect(idxA).toBeLessThan(idxB);
    expect(idxB).toBeLessThan(idxB2);
    expect(idxB2).toBeLessThan(idxC);
    expect(threadHtml).toContain('data-thread-depth="0"');
    expect(threadHtml).toContain('data-thread-depth="1"');
    expect(threadHtml).toContain('data-thread-depth="2"');
    expect(threadHtml).toContain("border-l-2 border-green-200/80");
    expect(threadHtml).not.toContain("translate-y-1/2 bg-green-300");

    // Deleting intermediate parent B keeps orphaned B2 safely nested at depth 1 under A
    await deleteAndFederatePost(dbCtx, config, instance.federation, postB.id);
    const afterDelete = orderThreadPostsAsTree(await getThreadForPost(dbCtx, postA.id));
    expect(afterDelete.map((item) => ({ id: item.post.id, depth: item.depth }))).toEqual([
      { id: postA.id, depth: 0 },
      { id: postC.id, depth: 1 },
      { id: postB2.id, depth: 1 },
    ]);
  });
});
