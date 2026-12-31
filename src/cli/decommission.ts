import { CloudTasksClient } from "@google-cloud/tasks";
import { signRequest } from "@fedify/fedify";
import { eq } from "drizzle-orm";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import {
  actor,
  actorKeys,
  decommissionDeliveries,
  followers,
  followRequests,
  type DecommissionDeliveryRow,
} from "../db/schema.js";
import { decryptSecret, importActorKeyPairFromPem } from "../security/crypto.js";
import { createSafeFetch } from "../security/ssrf.js";
import { APP_USER_AGENT_SOFTWARE } from "../version.js";

export interface DecommissionOptions {
  confirmOrigin: string;
  phase: 1 | 2;
  dryRun?: boolean;
  waitMinutes?: number;
  forceSkipWait?: boolean;
  fetchFn?: typeof fetch;
  now?: Date;
}

export interface DecommissionResult {
  phase: 1 | 2;
  dryRun: boolean;
  actorStateBefore: string;
  actorStateAfter: string;
  inboxesPlanned: number;
  deliveries?: DecommissionDeliveryRow[];
  summary: string;
}

const TERMINAL_STATUSES = new Set(["delivered", "permanent_failure", "abandoned"]);

/**
 * Builds the ActivityPub Delete(Actor) JSON-LD payload.
 * CRITICAL SPEC.md RULE: Tombstone MUST NOT include `formerType` so Misskey's
 * ApInboxService does not reject `"as:Person"`.
 */
export function buildActorDeletePayload(actorUri: string, now: Date): Record<string, unknown> {
  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    id: `${actorUri}#delete-actor-${now.getTime()}`,
    type: "Delete",
    actor: actorUri,
    to: ["https://www.w3.org/ns/activitystreams#Public"],
    object: {
      id: actorUri,
      type: "Tombstone",
      deleted: now.toISOString(),
    },
    published: now.toISOString(),
  };
}

export async function runDecommission(
  dbCtx: DatabaseContext,
  config: AppConfig,
  options: DecommissionOptions,
): Promise<DecommissionResult> {
  if (!options.confirmOrigin || options.confirmOrigin !== config.APP_ORIGIN) {
    throw new Error(
      `--confirm-origin mismatch. Expected exact origin '${config.APP_ORIGIN}', got '${options.confirmOrigin ?? ""}'.`,
    );
  }

  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    throw new Error("No actor found in database.");
  }

  const getNow = () => options.now ?? new Date();
  const startNow = getNow();
  const dryRun = options.dryRun ?? false;
  const actorUri = `${config.APP_ORIGIN}/users/${actorRow.username}`;

  if (options.phase === 1) {
    // Collect distinct federated inboxes (prefer sharedInbox to avoid duplicate requests per domain)
    const allFollowers = await dbCtx.db.select().from(followers);
    const inboxSet = new Set<string>();
    for (const f of allFollowers) {
      inboxSet.add(f.sharedInboxUri ?? f.inboxUri);
    }
    const targetInboxes = Array.from(inboxSet);

    if (dryRun) {
      return {
        phase: 1,
        dryRun: true,
        actorStateBefore: actorRow.state,
        actorStateAfter: "deleting",
        inboxesPlanned: targetInboxes.length,
        summary: `[DRY-RUN] Phase 1 would set actor '${actorRow.username}' to 'deleting' (keeping 200 Person + public keys), purge pending non-Delete jobs, and deliver Delete(Actor) without formerType to ${targetInboxes.length} unique inbox(es).`,
      };
    }

    // 1. Transition actor to 'deleting' (keeps 200 Person & public keys alive for HTTP signature verification!)
    await dbCtx.db
      .update(actor)
      .set({ state: "deleting", updatedAt: startNow })
      .where(eq(actor.id, actorRow.id));

    // 1b. Purge pending non-Delete jobs from Cloud Tasks queue (per SPEC.md Section 4)
    if (
      config.QUEUE_BACKEND === "cloud-tasks" &&
      config.GCP_PROJECT_ID &&
      config.GCP_LOCATION &&
      config.CLOUD_TASKS_QUEUE
    ) {
      const tasksClient = new CloudTasksClient();
      try {
        const queuePath = tasksClient.queuePath(
          config.GCP_PROJECT_ID,
          config.GCP_LOCATION,
          config.CLOUD_TASKS_QUEUE,
        );
        await tasksClient.purgeQueue({ name: queuePath });
      } finally {
        await tasksClient.close().catch(() => {});
      }
    }

    // 2. Seed decommission_deliveries tracking table
    for (const inboxUri of targetInboxes) {
      await dbCtx.db
        .insert(decommissionDeliveries)
        .values({
          inboxUri,
          status: "queued",
          attempts: 0,
          lastError: null,
          updatedAt: startNow,
        })
        .onConflictDoNothing();
    }

    // 3. Load signing keys for outbound Delete(Actor) (RSA for draft-cavage + Ed25519/RSA for RFC 9421 double-knock)
    const keyRows = await dbCtx.db
      .select()
      .from(actorKeys)
      .where(eq(actorKeys.actorId, actorRow.id));
    keyRows.sort((a, b) =>
      a.algorithm === "RSASSA-PKCS1-v1_5" ? -1 : b.algorithm === "RSASSA-PKCS1-v1_5" ? 1 : 0,
    );
    const primaryKeyRow = keyRows[0];
    if (!primaryKeyRow) {
      throw new Error("Actor signing key not found.");
    }

    const privateKeyPem = decryptSecret(
      {
        encryptedPrivateKey: primaryKeyRow.encryptedPrivateKey,
        iv: primaryKeyRow.iv,
        authTag: primaryKeyRow.authTag,
      },
      config.APP_ENCRYPTION_KEY,
    );
    const keyPair = await importActorKeyPairFromPem(
      primaryKeyRow.algorithm,
      primaryKeyRow.publicKeyPem,
      privateKeyPem,
    );
    // Match Fedify's published keyId convention (#main-key for index 0)
    const keyId = new URL(`${actorUri}#main-key`);

    const payload = buildActorDeletePayload(actorUri, startNow);
    const payloadJson = JSON.stringify(payload);
    const fetchImpl =
      options.fetchFn ??
      createSafeFetch({
        allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
        timeoutMs: 10_000,
      });

    // 4. Deliver Delete(Actor) to each unique inbox & track terminal status (RFC 9421 -> draft-cavage-12 double-knock)
    const pendingRows = await dbCtx.db.select().from(decommissionDeliveries);
    for (const row of pendingRows) {
      if (TERMINAL_STATUSES.has(row.status)) continue;

      await dbCtx.db
        .update(decommissionDeliveries)
        .set({ status: "in_flight", attempts: row.attempts + 1, updatedAt: getNow() })
        .where(eq(decommissionDeliveries.inboxUri, row.inboxUri));

      try {
        const buildUnsignedReq = () =>
          new Request(row.inboxUri, {
            method: "POST",
            headers: {
              "Content-Type": "application/activity+json",
              Accept: "application/activity+json",
              "User-Agent": `${APP_USER_AGENT_SOFTWARE} (+${config.APP_ORIGIN})`,
            },
            body: payloadJson,
          });

        let signedReq = await signRequest(buildUnsignedReq(), keyPair.privateKey, keyId, {
          spec: "rfc9421",
        });
        let res = await fetchImpl(signedReq);
        if (res.status === 401 || res.status === 400) {
          signedReq = await signRequest(buildUnsignedReq(), keyPair.privateKey, keyId, {
            spec: "draft-cavage-http-signatures-12",
          });
          res = await fetchImpl(signedReq);
        }

        if (res.ok || res.status === 202) {
          await dbCtx.db
            .update(decommissionDeliveries)
            .set({ status: "delivered", lastError: null, updatedAt: getNow() })
            .where(eq(decommissionDeliveries.inboxUri, row.inboxUri));
        } else if (res.status === 404 || res.status === 410) {
          await dbCtx.db
            .update(decommissionDeliveries)
            .set({
              status: "permanent_failure",
              lastError: `HTTP ${res.status}`,
              updatedAt: getNow(),
            })
            .where(eq(decommissionDeliveries.inboxUri, row.inboxUri));
        } else {
          const nextStatus = row.attempts + 1 >= 3 ? "abandoned" : "retrying";
          await dbCtx.db
            .update(decommissionDeliveries)
            .set({
              status: nextStatus,
              lastError: `HTTP ${res.status}`,
              updatedAt: getNow(),
            })
            .where(eq(decommissionDeliveries.inboxUri, row.inboxUri));
        }
      } catch (err) {
        const nextStatus = row.attempts + 1 >= 3 ? "abandoned" : "retrying";
        await dbCtx.db
          .update(decommissionDeliveries)
          .set({
            status: nextStatus,
            lastError: err instanceof Error ? err.message : String(err),
            updatedAt: getNow(),
          })
          .where(eq(decommissionDeliveries.inboxUri, row.inboxUri));
      }
    }

    const updatedDeliveries = await dbCtx.db.select().from(decommissionDeliveries);
    return {
      phase: 1,
      dryRun: false,
      actorStateBefore: actorRow.state,
      actorStateAfter: "deleting",
      inboxesPlanned: targetInboxes.length,
      deliveries: updatedDeliveries,
      summary: `Phase 1 complete. Actor is now 'deleting' (still serving 200 Person + public keys). Wait 10-30 minutes after all deliveries reach terminal state before running Phase 2.`,
    };
  }

  // Phase 2: Transition to 'tombstoned' (410 Gone everywhere + NodeInfo 0 users/posts)
  const deliveries = await dbCtx.db.select().from(decommissionDeliveries);
  const nonTerminal = deliveries.filter((d) => !TERMINAL_STATUSES.has(d.status));
  if (actorRow.state !== "deleting" && actorRow.state !== "tombstoned") {
    throw new Error(
      `Cannot run Phase 2 from state '${actorRow.state}'. Run Phase 1 (--phase 1) first.`,
    );
  }
  if (nonTerminal.length > 0) {
    throw new Error(
      `Cannot transition to 'tombstoned': ${nonTerminal.length} delivery(ies) are still non-terminal. Re-run Phase 1 first.`,
    );
  }

  const requiredWaitMinutes = options.waitMinutes ?? 10;
  if (!Number.isFinite(requiredWaitMinutes) || requiredWaitMinutes < 0) {
    throw new Error(`Invalid waitMinutes value: ${String(options.waitMinutes)}`);
  }
  const phase2Now = getNow();
  if (!options.forceSkipWait && deliveries.length > 0) {
    const latestUpdate = Math.max(...deliveries.map((d) => d.updatedAt.getTime()));
    const elapsedMin = (phase2Now.getTime() - latestUpdate) / 60_000;
    if (elapsedMin < requiredWaitMinutes) {
      throw new Error(
        `Wait guard active: only ${elapsedMin.toFixed(1)} min elapsed since last Phase 1 delivery (minimum ${requiredWaitMinutes} min required so remote servers finish verifying public keys).`,
      );
    }
  }

  if (dryRun) {
    return {
      phase: 2,
      dryRun: true,
      actorStateBefore: actorRow.state,
      actorStateAfter: "tombstoned",
      inboxesPlanned: deliveries.length,
      deliveries,
      summary: `[DRY-RUN] Phase 2 would switch actor '${actorRow.username}', notes, and inbox to 410 Gone (Tombstone without formerType), NodeInfo to 0 users/0 posts, and purge followers.`,
    };
  }

  await dbCtx.db.transaction(async (tx) => {
    await tx
      .update(actor)
      .set({ state: "tombstoned", updatedAt: phase2Now })
      .where(eq(actor.id, actorRow.id));
    await tx.delete(followers);
    await tx.delete(followRequests);
  });

  return {
    phase: 2,
    dryRun: false,
    actorStateBefore: actorRow.state,
    actorStateAfter: "tombstoned",
    inboxesPlanned: deliveries.length,
    deliveries,
    summary: `Phase 2 complete. Server is now 'tombstoned' (410 Gone on Actor/Notes/Inbox, NodeInfo 200 OK with 0 users & 0 posts, followers purged).`,
  };
}
