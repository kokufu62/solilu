import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_POST_MARKDOWN_LEN, createAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { actor, posts, siteSettings } from "../src/db/schema.js";
import {
  CloudTasksMessageQueue,
  getTaskPayloadKvKey,
  isOffloadedTaskPayloadRef,
} from "../src/queue/cloud-tasks.js";

function makeTestConfig(mediaDir: string): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://long.solilu.example",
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

describe("30,000-char limit, Cloud Tasks KV offload, and timeline long-post collapse", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;
  let mediaDir: string;
  let cookieHeader: string;
  let csrfToken: string;

  beforeEach(async () => {
    mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "solilu-test-long-post-"));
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

  it("enforces 30,000-character limit with CRLF normalization on compose/edit/preview", async () => {
    expect(MAX_POST_MARKDOWN_LEN).toBe(30_000);

    // Compose form exposes data-max-length and length warning container
    const composeRes = await instance.app.request("https://long.solilu.example/admin/compose", {
      headers: { Cookie: cookieHeader },
    });
    expect(composeRes.status).toBe(200);
    const composeHtml = await composeRes.text();
    expect(composeHtml).toContain('data-max-length="30000"');
    expect(composeHtml).toContain('id="composer-length-warning"');

    // Over-limit compose (30,001 chars) is rejected without clearing draft or inserting post
    const overText = "あ".repeat(MAX_POST_MARKDOWN_LEN + 1);
    const overFd = new FormData();
    overFd.append("csrf_token", csrfToken);
    overFd.append("content_markdown", overText);
    const overRes = await instance.app.request("https://long.solilu.example/admin/posts", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: overFd,
    });
    expect(overRes.status).toBe(302);
    expect(overRes.headers.get("location")).toContain("/admin/compose?msg=");
    expect(decodeURIComponent(overRes.headers.get("location") ?? "")).toContain("30,000");
    expect(overRes.headers.get("set-cookie") ?? "").not.toContain("solilu_clear_draft");
    expect((await dbCtx.db.select().from(posts)).length).toBe(0);

    // Exact 30,000-char post submitted with CRLF newlines (30,050 raw chars -> 30,000 LF chars) succeeds
    const crlfExactText = `${"あ".repeat(MAX_POST_MARKDOWN_LEN - 50)}${"\r\n".repeat(50)}`;
    expect(crlfExactText.length).toBe(MAX_POST_MARKDOWN_LEN + 50);
    const okFd = new FormData();
    okFd.append("csrf_token", csrfToken);
    okFd.append("content_markdown", crlfExactText);
    const okRes = await instance.app.request("https://long.solilu.example/admin/posts", {
      method: "POST",
      headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
      body: okFd,
    });
    expect(okRes.status).toBe(302);
    expect(okRes.headers.get("location")).toBe("/");

    const [created] = await dbCtx.db.select().from(posts).limit(1);
    expect(created).toBeDefined();
    // Note: trailing newlines are trimmed by createAndFederatePost, so verify inner content + CRLF acceptance
    const exactWithInnerNewlines = `${"あ".repeat(MAX_POST_MARKDOWN_LEN - 100)}${"\r\n".repeat(50)}${"い".repeat(50)}`;
    expect(exactWithInnerNewlines.length).toBe(MAX_POST_MARKDOWN_LEN + 50);

    // Edit form exposes data-max-length, accepts 30,000 LF chars (even sent as CRLF), and rejects 30,001
    const editGet = await instance.app.request(
      `https://long.solilu.example/admin/posts/${created!.id}/edit`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(editGet.status).toBe(200);
    const editHtml = await editGet.text();
    expect(editHtml).toContain('data-max-length="30000"');
    expect(editHtml).toContain('id="composer-length-warning"');

    const editOkFd = new FormData();
    editOkFd.append("csrf_token", csrfToken);
    editOkFd.append("content_markdown", exactWithInnerNewlines);
    const editOkRes = await instance.app.request(
      `https://long.solilu.example/admin/posts/${created!.id}/edit`,
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: editOkFd,
      },
    );
    expect(editOkRes.status).toBe(302);
    const [updated] = await dbCtx.db.select().from(posts).where(eq(posts.id, created!.id));
    expect(updated!.contentMarkdown.length).toBe(MAX_POST_MARKDOWN_LEN);

    const editOverFd = new FormData();
    editOverFd.append("csrf_token", csrfToken);
    editOverFd.append("content_markdown", overText);
    const editOverRes = await instance.app.request(
      `https://long.solilu.example/admin/posts/${created!.id}/edit`,
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: editOverFd,
      },
    );
    expect(editOverRes.status).toBe(400);
    expect(await editOverRes.text()).toContain("30,000");

    // /admin/preview renders >10,000 chars without truncating at the old limit
    const previewBody = `${"あ".repeat(15_000)}END_MARKER`;
    const previewRes = await instance.app.request("https://long.solilu.example/admin/preview", {
      method: "POST",
      headers: {
        Cookie: cookieHeader,
        Origin: config.APP_ORIGIN,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ contentMarkdown: previewBody }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as { html: string };
    expect(previewJson.html).toContain("END_MARKER");
  });

  it("offloads oversized Cloud Tasks payloads to KvStore, handles errors/retries, and resolves them in /internal/tasks/fedify", async () => {
    expect(isOffloadedTaskPayloadRef({ __soliluTaskPayloadRef: "abc_123-def" })).toBe(true);
    expect(isOffloadedTaskPayloadRef({ __soliluTaskPayloadRef: "abc", extra: 1 })).toBe(false);
    expect(isOffloadedTaskPayloadRef({ __soliluTaskPayloadRef: "../bad" })).toBe(false);
    expect(isOffloadedTaskPayloadRef(null)).toBe(false);

    let failCreateTask = false;
    const createdTasks: Array<{ body: string }> = [];
    const mockClient = {
      queuePath: () => "projects/p/locations/l/queues/q",
      createTask: async ({ task }: { task: { httpRequest?: { body?: string } } }) => {
        if (failCreateTask) throw new Error("Simulated Cloud Tasks outage");
        createdTasks.push({ body: String(task.httpRequest?.body ?? "") });
        return [{}];
      },
    };

    const queue = new CloudTasksMessageQueue(
      {
        projectId: "p",
        location: "l",
        queueName: "q",
        workerUrl: "https://long.solilu.example/internal/tasks/fedify",
        serviceAccountEmail: "sa@p.iam.gserviceaccount.com",
        audience: "https://long.solilu.example/internal/tasks/fedify",
      },
      mockClient as unknown as ConstructorParameters<typeof CloudTasksMessageQueue>[1],
      { kv: dbCtx.kv, inlineLimitBytes: 1024 },
    );

    // Small payload stays inline
    await queue.enqueue({ type: "small", text: "hello" });
    expect(createdTasks.length).toBe(1);
    const inlineDecoded = JSON.parse(
      Buffer.from(createdTasks[0]!.body, "base64").toString("utf8"),
    );
    expect(inlineDecoded).toEqual({ type: "small", text: "hello" });

    // Large payload (> 1024 bytes) is offloaded to KvStore and Cloud Tasks gets a tiny ref envelope
    const largeMsg = { type: "large", text: "あ".repeat(1000) };
    await queue.enqueue(largeMsg);
    expect(createdTasks.length).toBe(2);
    const offloadedJsonStr = Buffer.from(createdTasks[1]!.body, "base64").toString("utf8");
    expect(Buffer.byteLength(offloadedJsonStr, "utf8")).toBeLessThan(128);
    const offloadedRef = JSON.parse(offloadedJsonStr);
    expect(isOffloadedTaskPayloadRef(offloadedRef)).toBe(true);
    const kvKey = getTaskPayloadKvKey(offloadedRef.__soliluTaskPayloadRef);
    expect(await dbCtx.kv.get(kvKey)).toEqual(largeMsg);

    // If createTask fails, the offloaded KV entry is cleaned up immediately (no orphan leak)
    failCreateTask = true;
    const kvSetSpy = vi.spyOn(dbCtx.kv, "set");
    const kvDeleteSpy = vi.spyOn(dbCtx.kv, "delete");
    await expect(queue.enqueue(largeMsg)).rejects.toThrow("Simulated Cloud Tasks outage");
    expect(kvSetSpy).toHaveBeenCalledTimes(1);
    expect(kvDeleteSpy).toHaveBeenCalledWith(kvSetSpy.mock.calls[0]![0]);
    expect(await dbCtx.kv.get(kvSetSpy.mock.calls[0]![0])).toBeUndefined();
    kvSetSpy.mockRestore();
    kvDeleteSpy.mockRestore();
    failCreateTask = false;

    // Malformed __soliluTaskPayloadRef is explicitly rejected with 400
    const badRefRes = await instance.app.request(
      "https://long.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ __soliluTaskPayloadRef: "../bad" }),
      },
    );
    expect(badRefRes.status).toBe(400);

    // Missing/expired ref cleanly drops with 200 OK
    const missingRefRes = await instance.app.request(
      "https://long.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ __soliluTaskPayloadRef: "nonexistent-ref" }),
      },
    );
    expect(missingRefRes.status).toBe(200);
    expect(await missingRefRes.json()).toEqual({ ok: true, dropped: "expired_payload" });

    // Retry preservation: if processQueuedTask throws (500), KV entry MUST remain for Cloud Tasks retry
    const processSpy = vi
      .spyOn(instance.federation, "processQueuedTask")
      .mockRejectedValueOnce(new Error("Transient delivery error"));
    const retryRes = await instance.app.request(
      "https://long.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: offloadedJsonStr,
      },
    );
    expect(retryRes.status).toBe(500);
    expect(await dbCtx.kv.get(kvKey)).toEqual(largeMsg);

    // Active-actor happy path: resolves offloaded payload, processes it, returns 200, and deletes KV entry
    processSpy.mockResolvedValueOnce(undefined);
    const okWorkerRes = await instance.app.request(
      "https://long.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: offloadedJsonStr,
      },
    );
    expect(okWorkerRes.status).toBe(200);
    expect(await okWorkerRes.json()).toEqual({ ok: true });
    expect(processSpy).toHaveBeenLastCalledWith(expect.anything(), largeMsg);
    expect(await dbCtx.kv.get(kvKey)).toBeUndefined();
    processSpy.mockRestore();

    // Deleting state drops non-Delete offloaded tasks and deletes KV entry
    await queue.enqueue({ type: "outbox", activity: { type: "Create" }, text: "あ".repeat(1000) });
    const delOffloadStr = Buffer.from(createdTasks[2]!.body, "base64").toString("utf8");
    const delOffloadRef = JSON.parse(delOffloadStr);
    const delKvKey = getTaskPayloadKvKey(delOffloadRef.__soliluTaskPayloadRef);
    await dbCtx.db.update(actor).set({ state: "deleting" });
    const deletingDropRes = await instance.app.request(
      "https://long.solilu.example/internal/tasks/fedify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: delOffloadStr,
      },
    );
    expect(deletingDropRes.status).toBe(200);
    expect(await deletingDropRes.json()).toEqual({ ok: true, dropped: "deleting" });
    expect(await dbCtx.kv.get(delKvKey)).toBeUndefined();
  });

  it("renders long-post collapse controls on timeline (including mixed media badges, English locale, and showSensitiveWithoutCw) but not on CW or thread pages", async () => {
    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 34, g: 197, b: 94 } },
    })
      .png()
      .toBuffer();
    const storedImg = await instance.mediaStorage.put(
      "posts/test-collapse.png",
      pngBuf,
      "image/png",
    );
    const storedVid = await instance.mediaStorage.put(
      "posts/test-collapse.mp4",
      Buffer.from("fake-mp4"),
      "video/mp4",
    );

    // 1. Normal post with 1 image + 1 video attachment
    const normalWithMedia = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Normal post with image and video",
      attachments: [
        {
          storagePath: storedImg.storagePath,
          publicUrl: storedImg.publicUrl,
          mediaType: "image/png",
          altText: "green square",
          width: 16,
          height: 16,
          blurhash: null,
        },
        {
          storagePath: storedVid.storagePath,
          publicUrl: storedVid.publicUrl,
          mediaType: "video/mp4",
          altText: "sample video",
          width: 640,
          height: 360,
          blurhash: null,
        },
      ],
    });

    // 2. Post with CW text
    const cwPost = await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "CW body text",
      cwSummary: "Spoiler warning",
    });

    // 3. Sensitive post without CW text
    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Sensitive without CW body",
      isSensitive: true,
    });

    // Default: showSensitiveWithoutCw = false -> only normalWithMedia gets data-collapsible-post
    const tl1 = await instance.app.request("https://long.solilu.example/");
    expect(tl1.status).toBe(200);
    const tlHtml1 = await tl1.text();
    expect((tlHtml1.match(/data-collapsible-post/g) ?? []).length).toBe(1);
    expect(tlHtml1).toContain('aria-label="画像 1 件"');
    expect(tlHtml1).toContain('aria-label="動画 1 件"');

    // Partial timeline JSON also includes collapse wrapper
    const partialRes = await instance.app.request("https://long.solilu.example/?partial=1", {
      headers: { Accept: "application/json" },
    });
    expect(partialRes.status).toBe(200);
    const partialJson = (await partialRes.json()) as { html: string };
    expect((partialJson.html.match(/data-collapsible-post/g) ?? []).length).toBe(1);

    // Individual thread page never collapses long posts
    const threadRes = await instance.app.request(
      `https://long.solilu.example/posts/${normalWithMedia.id}`,
    );
    expect(threadRes.status).toBe(200);
    const threadHtml = await threadRes.text();
    expect(threadHtml).not.toContain("data-collapsible-post");

    // Enable showSensitiveWithoutCw = true and switch locale to en ->
    // sensitive post without CW becomes eligible (count: 2), explicit CW stays in <details>,
    // and English labels ("Show more", "1 image", "1 video") render properly
    const [settingsRow] = await dbCtx.db.select().from(siteSettings).limit(1);
    await dbCtx.db
      .update(siteSettings)
      .set({ showSensitiveWithoutCw: true, locale: "en" })
      .where(eq(siteSettings.id, settingsRow!.id));

    const tl2 = await instance.app.request("https://long.solilu.example/");
    expect(tl2.status).toBe(200);
    const tlHtml2 = await tl2.text();
    expect((tlHtml2.match(/data-collapsible-post/g) ?? []).length).toBe(2);
    expect(tlHtml2).toContain("Spoiler warning");
    expect(tlHtml2).toContain("Show more");
    expect(tlHtml2).toContain('aria-label="1 image"');
    expect(tlHtml2).toContain('aria-label="1 video"');

    // Enable expandCwByDefault via POST /admin/settings (with showSensitiveWithoutCw off) ->
    // CW post renders <details open> AND becomes eligible for long-post collapse (count: 2),
    // while sensitive-only post folds back into closed <details>
    const settingsFd = new FormData();
    settingsFd.append("csrf_token", csrfToken);
    settingsFd.append("site_name", "Solo Notes");
    settingsFd.append("site_description", "desc");
    settingsFd.append("locale", "ja");
    settingsFd.append("timezone", "Asia/Tokyo");
    settingsFd.append("color_mode", "system");
    settingsFd.append("theme_color", "#22c55e");
    settingsFd.append("default_visibility", "public");
    settingsFd.append("expand_cw_by_default", "1");
    const saveSettingsRes = await instance.app.request(
      "https://long.solilu.example/admin/settings",
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: settingsFd,
      },
    );
    expect(saveSettingsRes.status).toBe(302);

    const tl3 = await instance.app.request("https://long.solilu.example/");
    expect(tl3.status).toBe(200);
    const tlHtml3 = await tl3.text();
    expect((tlHtml3.match(/<details\s+open(?:="")?>/g) ?? []).length).toBe(1);
    expect((tlHtml3.match(/<details>/g) ?? []).length).toBe(1);
    expect((tlHtml3.match(/data-collapsible-post/g) ?? []).length).toBe(2);

    // Partial infinite scroll with expandCwByDefault = true includes <details open> + collapse wrapper
    const partial3 = await instance.app.request("https://long.solilu.example/?partial=1", {
      headers: { Accept: "application/json" },
    });
    expect(partial3.status).toBe(200);
    const partial3Json = (await partial3.json()) as { html: string };
    expect(partial3Json.html).toMatch(/<details\s+open(?:="")?>/);
    expect((partial3Json.html.match(/data-collapsible-post/g) ?? []).length).toBe(2);

    // Thread page for CW post renders <details open> WITHOUT long-post collapse
    const cwThreadRes = await instance.app.request(
      `https://long.solilu.example/posts/${cwPost.id}`,
    );
    expect(cwThreadRes.status).toBe(200);
    const cwThreadHtml = await cwThreadRes.text();
    expect(cwThreadHtml).toMatch(/<details\s+open(?:="")?>/);
    expect(cwThreadHtml).not.toContain("data-collapsible-post");

    // Admin settings page reflects expand_cw_by_default checked state and persists unchecking it
    const adminPageRes = await instance.app.request("https://long.solilu.example/admin", {
      headers: { Cookie: cookieHeader },
    });
    expect(adminPageRes.status).toBe(200);
    const adminPageHtml = await adminPageRes.text();
    expect(adminPageHtml).toMatch(/name="expand_cw_by_default"[^>]*checked/);

    // Turning both ON makes all 3 posts (normal + CW + sensitive-only) eligible for long-post collapse,
    // with CW in <details open> and sensitive-only unwrapped (no closed <details>)
    await dbCtx.db
      .update(siteSettings)
      .set({ showSensitiveWithoutCw: true })
      .where(eq(siteSettings.id, settingsRow!.id));
    const tl4 = await instance.app.request("https://long.solilu.example/");
    expect(tl4.status).toBe(200);
    const tlHtml4 = await tl4.text();
    expect((tlHtml4.match(/<details\s+open(?:="")?>/g) ?? []).length).toBe(1);
    expect((tlHtml4.match(/<details>/g) ?? []).length).toBe(0);
    expect((tlHtml4.match(/data-collapsible-post/g) ?? []).length).toBe(3);

    // Unchecking both via POST /admin/settings resets expandCwByDefault and showSensitiveWithoutCw to false
    const resetSettingsFd = new FormData();
    resetSettingsFd.append("csrf_token", csrfToken);
    resetSettingsFd.append("site_name", "Solo Notes");
    resetSettingsFd.append("site_description", "desc");
    resetSettingsFd.append("locale", "ja");
    resetSettingsFd.append("timezone", "Asia/Tokyo");
    resetSettingsFd.append("color_mode", "system");
    resetSettingsFd.append("theme_color", "#22c55e");
    resetSettingsFd.append("default_visibility", "public");
    const resetSettingsRes = await instance.app.request(
      "https://long.solilu.example/admin/settings",
      {
        method: "POST",
        headers: { Cookie: cookieHeader, Origin: config.APP_ORIGIN },
        body: resetSettingsFd,
      },
    );
    expect(resetSettingsRes.status).toBe(302);
    const [reloadedSettings] = await dbCtx.db.select().from(siteSettings).limit(1);
    expect(reloadedSettings!.expandCwByDefault).toBe(false);
    expect(reloadedSettings!.showSensitiveWithoutCw).toBe(false);
  });
});
