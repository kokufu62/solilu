import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAndFederatePost } from "../src/ap/posts.js";
import { createApp, type AppInstance } from "../src/app.js";
import { buildActorDeletePayload, runDecommission } from "../src/cli/decommission.js";
import { initializeSoloInstance } from "../src/cli/init.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { createDatabase, type DatabaseContext } from "../src/db/index.js";
import { decommissionDeliveries, followers } from "../src/db/schema.js";

function makeConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    APP_ORIGIN: "https://retire.example",
    DATABASE_URL: "memory",
    APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    QUEUE_BACKEND: "local",
    MEDIA_BACKEND: "local",
    SKIP_SIGNATURE_VERIFICATION: "true",
    ALLOW_PRIVATE_ADDRESS: "true",
  });
}

describe("Two-phase server decommissioning CLI", () => {
  let dbCtx: DatabaseContext;
  let config: AppConfig;
  let instance: AppInstance;

  beforeEach(async () => {
    config = makeConfig();
    dbCtx = await createDatabase("memory");
    await dbCtx.migrate();
    await initializeSoloInstance(dbCtx, config, {
      username: "solo",
      displayName: "Solo Operator",
    });
    instance = createApp(dbCtx, config, { autoProcessLocalQueue: false });

    await createAndFederatePost(dbCtx, config, instance.federation, {
      contentMarkdown: "Hello before retirement",
    });

    await dbCtx.db.insert(followers).values([
      {
        actorUri: "https://mastodon.example/users/u1",
        inboxUri: "https://mastodon.example/users/u1/inbox",
        sharedInboxUri: "https://mastodon.example/inbox",
        domain: "mastodon.example",
      },
      {
        actorUri: "https://mastodon.example/users/u2",
        inboxUri: "https://mastodon.example/users/u2/inbox",
        sharedInboxUri: "https://mastodon.example/inbox", // deduplicated by sharedInbox
        domain: "mastodon.example",
      },
      {
        actorUri: "https://misskey.example/users/u3",
        inboxUri: "https://misskey.example/users/u3/inbox",
        sharedInboxUri: "https://misskey.example/inbox",
        domain: "misskey.example",
      },
    ]);
  });

  afterEach(async () => {
    instance.localQueue?.stop();
    await dbCtx.close();
  });

  it("never includes formerType in Delete(Actor) Tombstone payload", () => {
    const payload = buildActorDeletePayload(
      "https://retire.example/users/solo",
      new Date("2026-06-01T00:00:00Z"),
    );
    const obj = payload.object as Record<string, unknown>;
    expect(payload.type).toBe("Delete");
    expect(obj.type).toBe("Tombstone");
    expect("formerType" in obj).toBe(false);
  });

  it("enforces --confirm-origin, supports --dry-run, and executes safe Phase 1 -> Phase 2 transitions", async () => {
    await expect(
      runDecommission(dbCtx, config, {
        phase: 1,
        confirmOrigin: "https://wrong.example",
      }),
    ).rejects.toThrow(/--confirm-origin mismatch/);

    // Dry-run does not modify state
    const dryRes = await runDecommission(dbCtx, config, {
      phase: 1,
      confirmOrigin: "https://retire.example",
      dryRun: true,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.inboxesPlanned).toBe(2); // 3 followers collapsed to 2 unique sharedInboxes

    // Phase 1 real execution with mocked outbound fetch
    const deliveredTo: Array<{ url: string; body: Record<string, unknown>; signed: boolean }> = [];
    const mockFetch: typeof fetch = async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const body = JSON.parse(await req.text()) as Record<string, unknown>;
      deliveredTo.push({
        url: req.url,
        body,
        signed: Boolean(req.headers.get("signature")),
      });
      return new Response(null, { status: 202 });
    };

    const t0 = new Date();
    const p1 = await runDecommission(dbCtx, config, {
      phase: 1,
      confirmOrigin: "https://retire.example",
      fetchFn: mockFetch,
      now: t0,
    });
    expect(p1.actorStateAfter).toBe("deleting");
    expect(deliveredTo).toHaveLength(2);
    for (const d of deliveredTo) {
      expect(d.signed).toBe(true);
      const obj = d.body.object as Record<string, unknown>;
      expect(obj.type).toBe("Tombstone");
      expect(obj.formerType).toBeUndefined();
    }

    // During Phase 1 ('deleting'), Actor MUST still return 200 Person + public keys!
    const actorDeletingRes = await instance.app.request(
      "https://retire.example/users/solo",
      { headers: { Accept: "application/activity+json" } },
    );
    expect(actorDeletingRes.status).toBe(200);
    const actorDeletingDoc = (await actorDeletingRes.json()) as Record<string, unknown>;
    expect(actorDeletingDoc.type).toBe("Person");

    const tracked = await dbCtx.db.select().from(decommissionDeliveries);
    expect(tracked).toHaveLength(2);
    expect(tracked.every((t) => t.status === "delivered")).toBe(true);

    // Phase 2 immediately after Phase 1 must be blocked by the 10-minute wait guard
    await expect(
      runDecommission(dbCtx, config, {
        phase: 2,
        confirmOrigin: "https://retire.example",
        waitMinutes: 10,
        now: new Date(Date.now() + 2 * 60_000),
      }),
    ).rejects.toThrow(/Wait guard active/);

    // Phase 2 after wait window completes
    const p2 = await runDecommission(dbCtx, config, {
      phase: 2,
      confirmOrigin: "https://retire.example",
      waitMinutes: 10,
      now: new Date(Date.now() + 15 * 60_000),
    });
    expect(p2.actorStateAfter).toBe("tombstoned");

    // Followers purged
    expect(await dbCtx.db.select().from(followers)).toHaveLength(0);

    // Actor returns 410 Gone Tombstone (no formerType)
    const actorTombRes = await instance.app.request(
      "https://retire.example/users/solo",
      { headers: { Accept: "application/activity+json" } },
    );
    expect(actorTombRes.status).toBe(410);
    const actorTombDoc = (await actorTombRes.json()) as Record<string, unknown>;
    expect(actorTombDoc.type).toBe("Tombstone");
    expect(actorTombDoc.formerType).toBeUndefined();

    // Inbox returns 410 Gone
    const inboxTombRes = await instance.app.request("https://retire.example/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/activity+json" },
      body: JSON.stringify({ type: "Follow" }),
    });
    expect(inboxTombRes.status).toBe(410);

    // NodeInfo returns 200 OK with 0 users & 0 posts
    const niRes = await instance.app.request("https://retire.example/nodeinfo/2.1");
    expect(niRes.status).toBe(200);
    const niJson = (await niRes.json()) as {
      usage: { users: { total: number }; localPosts: number };
    };
    expect(niJson.usage.users.total).toBe(0);
    expect(niJson.usage.localPosts).toBe(0);
  });
});
