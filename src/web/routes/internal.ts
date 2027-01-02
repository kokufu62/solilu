import type { KvKey, Message } from "@fedify/fedify";
import type { Hono } from "hono";
import {
  isSiteFederationActive,
  runWithOutboxDeliveryTracking,
  type AppFederation,
} from "../../ap/federation.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor } from "../../db/schema.js";
import {
  getTaskPayloadKvKey,
  isOffloadedTaskPayloadRef,
  verifyCloudTasksOidcRequest,
} from "../../queue/cloud-tasks.js";
import { recordDeliverySuccess } from "../../queue/delivery.js";

function isDeleteActivityMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const activity = (message as { activity?: { type?: unknown } }).activity;
  if (!activity || typeof activity !== "object") return false;
  const t = activity.type;
  return t === "Delete" || (Array.isArray(t) && t.includes("Delete"));
}

function getOutboxInboxUrl(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const m = message as { type?: unknown; inbox?: unknown };
  if (m.type === "outbox" && typeof m.inbox === "string" && m.inbox) {
    return m.inbox;
  }
  return null;
}

export function registerInternalRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
): void {
  /**
   * Internal Cloud Tasks worker endpoint.
   * Protected by Google OIDC ID token verification (and Cloud Run IAM).
   * Idempotent: Fedify's processQueuedTask safely handles duplicate deliveries.
   */
  app.post("/internal/tasks/fedify", async (c) => {
    if (config.QUEUE_BACKEND === "cloud-tasks") {
      const valid = await verifyCloudTasksOidcRequest(
        c.req.header("authorization"),
        config,
      );
      if (!valid) {
        return c.json({ error: "Unauthorized task invocation" }, 401);
      }
    } else if (config.NODE_ENV === "production") {
      return c.json({ error: "Forbidden" }, 403);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    let message: Message;
    let offloadedKvKey: KvKey | null = null;
    const hasOffloadEnvelopeKey =
      rawBody !== null &&
      typeof rawBody === "object" &&
      !Array.isArray(rawBody) &&
      Object.prototype.hasOwnProperty.call(rawBody, "__soliluTaskPayloadRef");

    if (hasOffloadEnvelopeKey) {
      if (!isOffloadedTaskPayloadRef(rawBody)) {
        return c.json({ error: "Invalid offloaded task payload reference" }, 400);
      }
      offloadedKvKey = getTaskPayloadKvKey(rawBody.__soliluTaskPayloadRef);
      const stored = await dbCtx.kv.get<Message>(offloadedKvKey);
      if (!stored) {
        return c.json({ ok: true, dropped: "expired_payload" }, 200);
      }
      message = stored;
    } else {
      message = rawBody as Message;
    }

    // Respect two-phase decommission state: drop stale queued tasks with 200 OK so Cloud Tasks stops retrying
    const [actorRow] = await dbCtx.db.select({ state: actor.state }).from(actor).limit(1);
    if (actorRow?.state === "tombstoned") {
      if (offloadedKvKey) await dbCtx.kv.delete(offloadedKvKey).catch(() => {});
      return c.json({ ok: true, dropped: "tombstoned" }, 200);
    }
    if (actorRow?.state === "deleting" && !isDeleteActivityMessage(message)) {
      if (offloadedKvKey) await dbCtx.kv.delete(offloadedKvKey).catch(() => {});
      return c.json({ ok: true, dropped: "deleting" }, 200);
    }
    if (actorRow?.state === "active" && !(await isSiteFederationActive(dbCtx, config))) {
      if (offloadedKvKey) await dbCtx.kv.delete(offloadedKvKey).catch(() => {});
      return c.json({ ok: true, dropped: "federation_disabled" }, 200);
    }

    const outboxInbox = getOutboxInboxUrl(message);
    const { failed } = await runWithOutboxDeliveryTracking(outboxInbox, () =>
      federation.processQueuedTask({ dbCtx, config }, message),
    );
    if (offloadedKvKey) {
      await dbCtx.kv.delete(offloadedKvKey).catch(() => {});
    }

    if (outboxInbox && !failed) {
      await recordDeliverySuccess(dbCtx, outboxInbox).catch(() => {});
    }

    return c.json({ ok: true }, 200);
  });

  app.get("/healthz", (c) => c.json({ status: "ok", software: "solilu" }, 200));
}
