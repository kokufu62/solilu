import type { Message } from "@fedify/fedify";
import type { Hono } from "hono";
import type { AppFederation } from "../../ap/federation.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor } from "../../db/schema.js";
import { verifyCloudTasksOidcRequest } from "../../queue/cloud-tasks.js";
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

    let message: Message;
    try {
      message = (await c.req.json()) as Message;
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    // Respect two-phase decommission state: drop stale queued tasks with 200 OK so Cloud Tasks stops retrying
    const [actorRow] = await dbCtx.db.select({ state: actor.state }).from(actor).limit(1);
    if (actorRow?.state === "tombstoned") {
      return c.json({ ok: true, dropped: "tombstoned" }, 200);
    }
    if (actorRow?.state === "deleting" && !isDeleteActivityMessage(message)) {
      return c.json({ ok: true, dropped: "deleting" }, 200);
    }

    await federation.processQueuedTask({ dbCtx, config }, message);

    const outboxInbox = getOutboxInboxUrl(message);
    if (outboxInbox) {
      await recordDeliverySuccess(dbCtx, outboxInbox).catch(() => {});
    }

    return c.json({ ok: true }, 200);
  });

  app.get("/healthz", (c) => c.json({ status: "ok", software: "solilu" }, 200));
}
