import type { MiddlewareHandler } from "hono";
import type { DatabaseContext } from "../db/index.js";
import { getAdminSession, type AdminSessionInfo } from "./session.js";

export interface AdminVariables {
  adminSession: AdminSessionInfo;
}

export function requireAdminAuth(dbCtx: DatabaseContext): MiddlewareHandler<{
  Variables: AdminVariables;
}> {
  return async (c, next) => {
    const session = await getAdminSession(c, dbCtx);
    if (!session) {
      const accept = c.req.header("accept") ?? "";
      if (accept.includes("application/json") || c.req.path.startsWith("/admin/api/")) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      return c.redirect("/admin/login");
    }
    c.header("Cache-Control", "no-store, private");
    c.set("adminSession", session);
    await next();
  };
}
