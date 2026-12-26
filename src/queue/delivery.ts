import { eq, or, sql } from "drizzle-orm";
import type { DatabaseContext } from "../db/index.js";
import { followers } from "../db/schema.js";

const DEAD_SERVER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 continuous days of failures

/**
 * Records a delivery failure for a remote inbox and trips the 7-day circuit breaker
 * when failures persist continuously for 7 days.
 */
export async function recordDeliveryFailure(
  dbCtx: DatabaseContext,
  inboxUri: string,
  now = new Date(),
): Promise<{ markedDead: boolean }> {
  const threshold = new Date(now.getTime() - DEAD_SERVER_WINDOW_MS);
  const updated = await dbCtx.db
    .update(followers)
    .set({
      consecutiveFailures: sql`${followers.consecutiveFailures} + 1`,
      firstFailureAt: sql`COALESCE(${followers.firstFailureAt}, ${now})`,
      lastFailureAt: now,
      isDead: sql`${followers.isDead} OR COALESCE(${followers.firstFailureAt}, ${now}) <= ${threshold}`,
    })
    .where(or(eq(followers.inboxUri, inboxUri), eq(followers.sharedInboxUri, inboxUri)))
    .returning({ isDead: followers.isDead });

  return { markedDead: updated.some((row) => row.isDead) };
}

/**
 * Marks followers matching an inbox as permanently dead (e.g. HTTP 404/410 on delivery).
 */
export async function recordPermanentDeliveryFailure(
  dbCtx: DatabaseContext,
  inboxUri: string,
  now = new Date(),
): Promise<void> {
  await dbCtx.db
    .update(followers)
    .set({
      consecutiveFailures: sql`${followers.consecutiveFailures} + 1`,
      lastFailureAt: now,
      isDead: true,
    })
    .where(or(eq(followers.inboxUri, inboxUri), eq(followers.sharedInboxUri, inboxUri)));
}

/**
 * Resets failure counters when a server succeeds or re-follows.
 */
export async function recordDeliverySuccess(
  dbCtx: DatabaseContext,
  inboxUri: string,
): Promise<void> {
  await dbCtx.db
    .update(followers)
    .set({
      consecutiveFailures: 0,
      firstFailureAt: null,
      lastFailureAt: null,
      isDead: false,
    })
    .where(or(eq(followers.inboxUri, inboxUri), eq(followers.sharedInboxUri, inboxUri)));
}

/**
 * Returns active (non-dead) follower recipients ready for Fedify sendActivity().
 * Fedify automatically deduplicates deliveries by sharedInbox when preferSharedInbox is enabled.
 */
export async function getActiveFollowerRecipients(dbCtx: DatabaseContext) {
  const rows = await dbCtx.db
    .select()
    .from(followers)
    .where(eq(followers.isDead, false));

  return rows.map((row) => ({
    id: new URL(row.actorUri),
    inboxId: new URL(row.inboxUri),
    endpoints: row.sharedInboxUri
      ? { sharedInbox: new URL(row.sharedInboxUri) }
      : undefined,
  }));
}
