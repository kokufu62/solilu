import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { DatabaseContext } from "../db/index.js";
import { actor, type ActorRow, type SiteSettingsRow } from "../db/schema.js";
import { getOrDefaultSiteSettings } from "../web/routes/public.js";
import { getAdminSession, SESSION_COOKIE_NAME, type AdminSessionInfo } from "./session.js";

export interface AdminPageBase {
  settings: SiteSettingsRow;
  actorRow: ActorRow | null;
}

export interface AdminVariables {
  adminSession: AdminSessionInfo;
  adminPageBase?: AdminPageBase;
}

export function requireAdminAuth(dbCtx: DatabaseContext): MiddlewareHandler<{
  Variables: AdminVariables;
}> {
  return async (c, next) => {
    const accept = c.req.header("accept") ?? "";
    const isJsonApi = accept.includes("application/json") || c.req.path.startsWith("/admin/api/");
    const hasSessionCookie = Boolean(getCookie(c, SESSION_COOKIE_NAME));
    const shouldPrefetchBase = hasSessionCookie && c.req.method === "GET" && !isJsonApi;

    let session: AdminSessionInfo | null;
    let pageBase: AdminPageBase | undefined;

    if (shouldPrefetchBase) {
      const [sess, settings, actorRows] = await Promise.all([
        getAdminSession(c, dbCtx),
        getOrDefaultSiteSettings(dbCtx),
        dbCtx.db.select().from(actor).limit(1),
      ]);
      session = sess;
      pageBase = { settings, actorRow: actorRows[0] ?? null };
    } else {
      session = await getAdminSession(c, dbCtx);
    }

    if (!session) {
      if (isJsonApi) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      return c.redirect("/admin/login");
    }
    c.header("Cache-Control", "no-store, private");
    c.set("adminSession", session);
    if (pageBase) {
      c.set("adminPageBase", pageBase);
    }
    await next();
  };
}
