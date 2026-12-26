import { and, eq, gt, lt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import { adminSessions } from "../db/schema.js";
import { hashToken, randomToken, timingSafeEqualStr } from "../security/crypto.js";

export const SESSION_COOKIE_NAME = "solilu_session";
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export interface AdminSessionInfo {
  tokenHash: string;
  actorId: number;
  csrfToken: string;
  expiresAt: Date;
}

export async function createAdminSession(
  dbCtx: DatabaseContext,
  actorId: number,
): Promise<{ rawToken: string; csrfToken: string; expiresAt: Date }> {
  const rawToken = randomToken(32);
  const tokenHash = hashToken(rawToken);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  // Clean up expired sessions opportunistically
  await dbCtx.db.delete(adminSessions).where(lt(adminSessions.expiresAt, new Date()));

  await dbCtx.db.insert(adminSessions).values({
    tokenHash,
    actorId,
    csrfToken,
    expiresAt,
  });

  return { rawToken, csrfToken, expiresAt };
}

export function setSessionCookie(
  c: Context,
  config: AppConfig,
  rawToken: string,
  expiresAt: Date,
): void {
  const secure =
    config.APP_ORIGIN.startsWith("https://") && !config.ALLOW_INSECURE_LOCAL_COOKIES;
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(c: Context, config: AppConfig): void {
  const secure =
    config.APP_ORIGIN.startsWith("https://") && !config.ALLOW_INSECURE_LOCAL_COOKIES;
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
  });
}

export async function getAdminSession(
  c: Context,
  dbCtx: DatabaseContext,
): Promise<AdminSessionInfo | null> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!rawToken) return null;

  const tokenHash = hashToken(rawToken);
  const rows = await dbCtx.db
    .select()
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, tokenHash), gt(adminSessions.expiresAt, new Date())))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    tokenHash: row.tokenHash,
    actorId: row.actorId,
    csrfToken: row.csrfToken,
    expiresAt: row.expiresAt,
  };
}

export async function destroyAdminSession(
  c: Context,
  config: AppConfig,
  dbCtx: DatabaseContext,
): Promise<void> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (rawToken) {
    await dbCtx.db
      .delete(adminSessions)
      .where(eq(adminSessions.tokenHash, hashToken(rawToken)));
  }
  clearSessionCookie(c, config);
}

export function verifyCsrfRequest(
  c: Context,
  config: AppConfig,
  session: AdminSessionInfo,
  submittedCsrfToken?: string | null,
): boolean {
  const originHeader = c.req.header("origin");
  if (originHeader && originHeader !== config.APP_ORIGIN) {
    return false;
  }

  const candidate =
    submittedCsrfToken ?? c.req.header("x-csrf-token") ?? "";
  if (!candidate) return false;
  return timingSafeEqualStr(candidate, session.csrfToken);
}
