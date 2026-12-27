import { getDocumentLoader, type DocumentLoader } from "@fedify/fedify";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveActorUriForBlock } from "../src/ap/remote-follow.js";
import { createApp, type AppInstance } from "../src/app.js";
import { createAdminSession, SESSION_COOKIE_NAME } from "../src/auth/session.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import {
  actor,
  blockedActors,
  followers,
  followRequests,
} from "../src/db/schema.js";
import { SsrfBlockedError } from "../src/security/ssrf.js";

function makeTestConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://solilu.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    LOCAL_MEDIA_DIR: "/tmp/solilu-test-media-fc",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
    ALLOW_INSECURE_LOCAL_COOKIES: "true",
  });
}

interface OutboxQueueMessage {
  type: "outbox";
  inbox: string;
  activity: {
    type?: string;
    object?: { id?: string; type?: string; actor?: string } | string;
    to?: string | string[];
  };
}

function getEnqueuedOutboxActivities(instance: AppInstance): OutboxQueueMessage[] {
  return (instance.localQueue?.enqueuedMessages ?? []).filter(
    (m): m is OutboxQueueMessage =>
      Boolean(m && typeof m === "object" && (m as { type?: unknown }).type === "outbox"),
  );
}

function makeMockDocumentLoader(): DocumentLoader {
  const defaultLoader = getDocumentLoader({ allowPrivateAddress: true });
  return async (url: string) => {
    const match = /^https:\/\/remote\.example\/users\/([a-z0-9_]+)$/.exec(url);
    if (match?.[1]) {
      const username = match[1];
      return {
        contextUrl: null,
        documentUrl: url,
        document: {
          "@context": [
            "https://www.w3.org/ns/activitystreams",
            "https://w3id.org/security/v1",
          ],
          id: `https://remote.example/users/${username}`,
          type: "Person",
          preferredUsername: username,
          name: username,
          inbox: `https://remote.example/users/${username}/inbox`,
          outbox: `https://remote.example/users/${username}/outbox`,
          endpoints: {
            sharedInbox: "https://remote.example/inbox",
          },
          icon: {
            type: "Image",
            mediaType: "image/png",
            url: `https://remote.example/avatars/${username}.png`,
          },
        },
      };
    }
    return await defaultLoader(url);
  };
}

describe("Follow policy, manual approval, follower removal, and account blocks (#18)", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;
  let queueAbort: AbortController;
  let cookieHeader: string;
  let csrfToken: string;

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

    const mockWebFingerFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (
        url ===
        "https://remote-wf.example/.well-known/webfinger?resource=acct%3Aspammer%40remote-wf.example"
      ) {
        return new Response(
          JSON.stringify({
            subject: "acct:spammer@remote-wf.example",
            links: [
              {
                rel: "self",
                type: "application/activity+json",
                href: "https://remote-wf.example/users/spammer",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/jrd+json" } },
        );
      }
      if (
        url ===
        "https://evil-wf.example/.well-known/webfinger?resource=acct%3Atrick%40evil-wf.example"
      ) {
        return new Response(
          JSON.stringify({
            subject: "acct:trick@evil-wf.example",
            links: [
              {
                rel: "self",
                type: "application/activity+json",
                href: "https://innocent.example/users/victim",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/jrd+json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    queueAbort = new AbortController();
    instance = createApp(dbCtx, config, {
      autoProcessLocalQueue: false,
      documentLoader: makeMockDocumentLoader(),
      remoteFollowFetch: mockWebFingerFetch,
      validateRemoteFollowUrl: async () => undefined,
    });
    void instance.federation.startQueue({ dbCtx, config }, { signal: queueAbort.signal });

    const session = await createAdminSession(dbCtx, 1);
    cookieHeader = `${SESSION_COOKIE_NAME}=${session.rawToken}`;
    csrfToken = session.csrfToken;
  });

  afterEach(async () => {
    queueAbort.abort();
    instance.localQueue?.stop();
    await dbCtx.close();
  });

  function postAdminForm(path: string, fields: Record<string, string>, useAuth = true) {
    return instance.app.request(`https://solilu.example${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(useAuth ? { Cookie: cookieHeader } : {}),
        Origin: "https://solilu.example",
      },
      body: new URLSearchParams(fields).toString(),
    });
  }

  function postInbox(activity: Record<string, unknown>) {
    return instance.app.request("https://solilu.example/users/alice/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/activity+json" },
      body: JSON.stringify(activity),
    });
  }

  it("updates manuallyApprovesFollowers, UI follow button, and /follow/remote across auto/manual/closed policies", async () => {
    // Default "auto"
    const apAuto = await instance.app.request("https://solilu.example/users/alice", {
      headers: { Accept: "application/activity+json" },
    });
    const autoDoc = (await apAuto.json()) as { manuallyApprovesFollowers?: boolean };
    expect(autoDoc.manuallyApprovesFollowers).toBe(false);

    // Switch to "manual"
    const resManual = await postAdminForm("/admin/follow-policy", {
      csrf_token: csrfToken,
      follow_policy: "manual",
    });
    expect(resManual.status).toBe(302);

    const apManual = await instance.app.request("https://solilu.example/users/alice", {
      headers: { Accept: "application/activity+json" },
    });
    const manualDoc = (await apManual.json()) as { manuallyApprovesFollowers?: boolean };
    expect(manualDoc.manuallyApprovesFollowers).toBe(true);

    const htmlManual = await (await instance.app.request("https://solilu.example/")).text();
    expect(htmlManual).toContain('data-open-dialog="solilu-follow-modal"');

    // Switch to "closed"
    const resClosed = await postAdminForm("/admin/follow-policy", {
      csrf_token: csrfToken,
      follow_policy: "closed",
    });
    expect(resClosed.status).toBe(302);

    const apClosed = await instance.app.request("https://solilu.example/users/alice", {
      headers: { Accept: "application/activity+json" },
    });
    const closedDoc = (await apClosed.json()) as { manuallyApprovesFollowers?: boolean };
    expect(closedDoc.manuallyApprovesFollowers).toBe(true);

    // Public UI hides follow button & modal when closed
    const htmlClosed = await (await instance.app.request("https://solilu.example/")).text();
    expect(htmlClosed).not.toContain('data-open-dialog="solilu-follow-modal"');
    expect(htmlClosed).not.toContain('id="solilu-follow-modal"');

    // /follow/remote returns 403 when closed
    const rfRes = await instance.app.request("https://solilu.example/follow/remote", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ account: "@user@misskey.io" }),
    });
    expect(rfRes.status).toBe(403);
  });

  it("handles manual follow approval, rejection, Undo(Follow), and Delete(Actor) while keeping followers private and image-free", async () => {
    await dbCtx.db.update(actor).set({ followPolicy: "manual" }).where(eq(actor.id, 1));

    const bobUri = "https://remote.example/users/bob";
    const carolUri = "https://remote.example/users/carol";
    const daveUri = "https://remote.example/users/dave";
    const erinUri = "https://remote.example/users/erin";

    // 1. Bob sends Follow -> stored in follow_requests, NOT in followers, NO Accept queued yet
    const followBobId = "https://remote.example/activities/follow-bob-1";
    const resFollowBob = await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: followBobId,
      type: "Follow",
      actor: bobUri,
      object: "https://solilu.example/users/alice",
    });
    expect(resFollowBob.status).toBe(202);
    await instance.localQueue?.drain();

    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);
    const pending1 = await dbCtx.db.select().from(followRequests);
    expect(pending1).toHaveLength(1);
    expect(pending1[0]?.actorUri).toBe(bobUri);
    expect(pending1[0]?.followActivityId).toBe(followBobId);
    expect(getEnqueuedOutboxActivities(instance)).toHaveLength(0);

    // Public /users/alice/followers MUST remain 403
    const pubFollowers = await instance.app.request(
      "https://solilu.example/users/alice/followers",
      { headers: { Accept: "application/activity+json" } },
    );
    expect(pubFollowers.status).toBe(403);

    // Admin HTML displays Bob text-only with NO remote avatar <img>
    const adminHtml = await (
      await instance.app.request("https://solilu.example/admin", {
        headers: { Cookie: cookieHeader },
      })
    ).text();
    expect(adminHtml).toContain("remote.example/users/bob");
    expect(adminHtml).not.toContain("/avatars/bob.png");

    // 2. Operator approves Bob -> moves to followers and enqueues Accept(Follow) with matching Follow ID
    const approveRes = await postAdminForm("/admin/follow-requests/approve", {
      csrf_token: csrfToken,
      actor_uri: bobUri,
    });
    expect(approveRes.status).toBe(302);

    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);
    const currentFollowers = await dbCtx.db.select().from(followers);
    expect(currentFollowers).toHaveLength(1);
    expect(currentFollowers[0]?.actorUri).toBe(bobUri);

    const acceptMsg = getEnqueuedOutboxActivities(instance).find(
      (a) => a.activity.type === "Accept" && a.inbox === "https://remote.example/users/bob/inbox",
    );
    expect(acceptMsg).toBeDefined();
    expect((acceptMsg?.activity.object as { id?: string })?.id).toBe(followBobId);

    // 3. Carol sends Follow -> operator rejects -> deleted and enqueues Reject(Follow)
    const followCarolId = "https://remote.example/activities/follow-carol-1";
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: followCarolId,
      type: "Follow",
      actor: carolUri,
      object: "https://solilu.example/users/alice",
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(1);

    const rejectRes = await postAdminForm("/admin/follow-requests/reject", {
      csrf_token: csrfToken,
      actor_uri: carolUri,
    });
    expect(rejectRes.status).toBe(302);

    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);
    expect(await dbCtx.db.select().from(followers)).toHaveLength(1); // still only Bob
    const rejectCarol = getEnqueuedOutboxActivities(instance).find(
      (a) => a.activity.type === "Reject" && a.inbox === "https://remote.example/users/carol/inbox",
    );
    expect(rejectCarol).toBeDefined();
    expect((rejectCarol?.activity.object as { id?: string })?.id).toBe(followCarolId);

    // 4. Dave sends Follow then Undo(Follow) -> pending request immediately deleted
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/follow-dave-1",
      type: "Follow",
      actor: daveUri,
      object: "https://solilu.example/users/alice",
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(1);

    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/undo-dave-1",
      type: "Undo",
      actor: daveUri,
      object: {
        id: "https://remote.example/activities/follow-dave-1",
        type: "Follow",
        actor: daveUri,
        object: "https://solilu.example/users/alice",
      },
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);

    // 5. Erin sends Follow then Delete(Actor) -> pending request immediately deleted
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/follow-erin-1",
      type: "Follow",
      actor: erinUri,
      object: "https://solilu.example/users/alice",
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(1);

    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/delete-erin-1",
      type: "Delete",
      actor: erinUri,
      object: erinUri,
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);
  });

  it("auto-rejects new follows in closed policy, supports individual follower removal, and enforces account blocks", async () => {
    const bobUri = "https://remote.example/users/bob";
    const frankUri = "https://remote.example/users/frank";

    // 1. Seed Bob as an existing follower, then remove Bob individually -> Reject(Follow) enqueued & deleted
    await dbCtx.db.insert(followers).values({
      actorUri: bobUri,
      inboxUri: "https://remote.example/users/bob/inbox",
      sharedInboxUri: "https://remote.example/inbox",
      domain: "remote.example",
    });

    const removeRes = await postAdminForm("/admin/followers/remove", {
      csrf_token: csrfToken,
      actor_uri: bobUri,
    });
    expect(removeRes.status).toBe(302);
    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);
    expect(
      getEnqueuedOutboxActivities(instance).some(
        (a) => a.activity.type === "Reject" && a.inbox === "https://remote.example/users/bob/inbox",
      ),
    ).toBe(true);

    // 2. Closed policy auto-rejects new Follow from Frank
    await dbCtx.db.update(actor).set({ followPolicy: "closed" }).where(eq(actor.id, 1));
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/follow-frank-closed",
      type: "Follow",
      actor: frankUri,
      object: "https://solilu.example/users/alice",
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);
    expect(
      getEnqueuedOutboxActivities(instance).some(
        (a) =>
          a.activity.type === "Reject" && a.inbox === "https://remote.example/users/frank/inbox",
      ),
    ).toBe(true);

    // 3. Switch back to auto; block Bob while he is a follower -> removes & rejects, then auto-rejects re-follow
    await dbCtx.db.update(actor).set({ followPolicy: "auto" }).where(eq(actor.id, 1));
    await dbCtx.db.insert(followers).values({
      actorUri: bobUri,
      inboxUri: "https://remote.example/users/bob/inbox",
      sharedInboxUri: "https://remote.example/inbox",
      domain: "remote.example",
    });
    instance.localQueue!.enqueuedMessages.length = 0;

    const blockBobRes = await postAdminForm("/admin/actor-blocks", {
      csrf_token: csrfToken,
      actor_uri: bobUri,
      reason: "unwanted",
    });
    expect(blockBobRes.status).toBe(302);
    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);
    expect(await dbCtx.db.select().from(blockedActors)).toHaveLength(1);
    expect(
      getEnqueuedOutboxActivities(instance).some(
        (a) => a.activity.type === "Reject" && a.inbox === "https://remote.example/users/bob/inbox",
      ),
    ).toBe(true);

    // Blocked Bob tries to re-follow -> auto-rejected and never stored
    instance.localQueue!.enqueuedMessages.length = 0;
    await postInbox({
      "@context": "https://www.w3.org/ns/activitystreams",
      id: "https://remote.example/activities/follow-bob-blocked",
      type: "Follow",
      actor: bobUri,
      object: "https://solilu.example/users/alice",
    });
    await instance.localQueue?.drain();
    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);
    expect(
      getEnqueuedOutboxActivities(instance).some(
        (a) => a.activity.type === "Reject" && a.inbox === "https://remote.example/users/bob/inbox",
      ),
    ).toBe(true);

    // 4. Block by @user@domain handle via WebFinger resolution (and reject cross-domain WebFinger forgery)
    const blockByHandleRes = await postAdminForm("/admin/actor-blocks", {
      csrf_token: csrfToken,
      account: "@spammer@remote-wf.example",
      reason: "handle block",
    });
    expect(blockByHandleRes.status).toBe(302);

    const forgedBlockRes = await postAdminForm("/admin/actor-blocks", {
      csrf_token: csrfToken,
      account: "@trick@evil-wf.example",
    });
    expect(forgedBlockRes.status).toBe(302);

    const allBlocked = await dbCtx.db.select().from(blockedActors);
    expect(allBlocked.some((b) => b.actorUri === "https://remote-wf.example/users/spammer")).toBe(
      true,
    );
    expect(allBlocked.some((b) => b.actorUri === "https://innocent.example/users/victim")).toBe(
      false,
    );

    // 5. Unblock Bob
    const unblockRes = await postAdminForm("/admin/actor-blocks/delete", {
      csrf_token: csrfToken,
      actor_uri: bobUri,
    });
    expect(unblockRes.status).toBe(302);
    const remainingBlocked = await dbCtx.db.select().from(blockedActors);
    expect(remainingBlocked.some((b) => b.actorUri === bobUri)).toBe(false);
  });

  it("purges pending follow requests on domain block and enforces auth & CSRF on all new admin routes", async () => {
    await dbCtx.db.insert(followRequests).values([
      {
        actorUri: "https://spam.example/users/u1",
        inboxUri: "https://spam.example/users/u1/inbox",
        domain: "spam.example",
      },
      {
        actorUri: "https://sub.spam.example/users/u2",
        inboxUri: "https://sub.spam.example/users/u2/inbox",
        domain: "sub.spam.example",
      },
    ]);

    const blockDomainRes = await postAdminForm("/admin/blocks", {
      csrf_token: csrfToken,
      domain: "spam.example",
    });
    expect(blockDomainRes.status).toBe(302);
    expect(await dbCtx.db.select().from(followRequests)).toHaveLength(0);

    const protectedPaths = [
      "/admin/follow-policy",
      "/admin/follow-requests/approve",
      "/admin/follow-requests/reject",
      "/admin/followers/remove",
      "/admin/actor-blocks",
      "/admin/actor-blocks/delete",
    ];
    for (const path of protectedPaths) {
      const unauth = await postAdminForm(path, { csrf_token: csrfToken }, false);
      expect(unauth.status, `expected 302 unauth for ${path}`).toBe(302);

      const badCsrf = await postAdminForm(path, { csrf_token: "invalid-csrf" }, true);
      expect(badCsrf.status, `expected 403 bad CSRF for ${path}`).toBe(403);
    }
  });

  it("validates resolveActorUriForBlock against direct URIs, self-domain, and SSRF", async () => {
    const direct = await resolveActorUriForBlock({
      rawInput: "https://mastodon.example/users/someone",
      localHost: "solilu.example",
      validateUrl: async () => undefined,
    });
    expect(direct).toEqual({
      ok: true,
      actorUri: "https://mastodon.example/users/someone",
      domain: "mastodon.example",
    });

    const selfUri = await resolveActorUriForBlock({
      rawInput: "https://solilu.example/users/alice",
      localHost: "solilu.example",
      validateUrl: async () => undefined,
    });
    expect(selfUri).toEqual({ ok: false, code: "self_domain" });

    const ssrf = await resolveActorUriForBlock({
      rawInput: "https://private.example/users/x",
      localHost: "solilu.example",
      validateUrl: async () => {
        throw new SsrfBlockedError("Blocked private IP");
      },
    });
    expect(ssrf).toEqual({ ok: false, code: "ssrf_blocked" });
  });
});
