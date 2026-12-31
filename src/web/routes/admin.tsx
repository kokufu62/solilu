import { Hono } from "hono";
import type { AppFederation } from "../../ap/federation.js";
import { requireAdminAuth, type AdminVariables } from "../../auth/middleware.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import type { MediaStorage } from "../../media/storage.js";
import { sanitizeReturnTo } from "../../security/sanitize.js";
import { registerAdminLogoutRoute, registerAdminPublicAuthRoutes } from "./admin-auth.js";
import { registerAdminFollowerRoutes } from "./admin-followers.js";
import type { AdminRouteDeps } from "./admin-helpers.js";
import { registerAdminMediaRoutes } from "./admin-media.js";
import { registerAdminPostRoutes } from "./admin-posts.js";
import { registerAdminSettingsRoutes } from "./admin-settings.js";

export { sanitizeReturnTo };

export function registerAdminRoutes(
  app: Hono,
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  mediaStorage: MediaStorage,
  options: {
    remoteFollowFetch?: typeof fetch;
    validateRemoteFollowUrl?: (url: string) => Promise<unknown>;
  } = {},
): void {
  const deps: AdminRouteDeps = {
    dbCtx,
    config,
    federation,
    mediaStorage,
    remoteFollowFetch: options.remoteFollowFetch,
    validateRemoteFollowUrl: options.validateRemoteFollowUrl,
  };

  // Publicly accessible admin auth pages & WebAuthn endpoints
  registerAdminPublicAuthRoutes(app, deps);

  // Protected admin sub-app with typed AdminVariables and blanket authentication middleware
  const adminApp = new Hono<{ Variables: AdminVariables }>();
  const authMw = requireAdminAuth(dbCtx);

  // Convert POST 3xx redirects into JSON { ok: true, redirectUrl } when client sends X-Solilu-Ajax: 1
  // so client JS can navigate cleanly without leaving compose/edit/settings POSTs in browser history.
  adminApp.use("*", async (c, next) => {
    await next();
    if (
      c.req.method === "POST" &&
      c.req.header("x-solilu-ajax") === "1" &&
      c.res.status >= 300 &&
      c.res.status < 400
    ) {
      const location = c.res.headers.get("location");
      if (location) {
        const headers = new Headers();
        const setCookies =
          typeof c.res.headers.getSetCookie === "function" ? c.res.headers.getSetCookie() : [];
        for (const cookie of setCookies) {
          headers.append("Set-Cookie", cookie);
        }
        headers.set("Content-Type", "application/json; charset=utf-8");
        headers.set("Cache-Control", "no-store, private");
        c.res = new Response(JSON.stringify({ ok: true, redirectUrl: location }), {
          status: 200,
          headers,
        });
      }
    }
  });

  adminApp.use("*", async (c, next) => authMw(c, next));

  registerAdminLogoutRoute(adminApp, deps);
  registerAdminMediaRoutes(adminApp, deps);
  registerAdminPostRoutes(adminApp, deps);
  registerAdminFollowerRoutes(adminApp, deps);
  registerAdminSettingsRoutes(adminApp, deps);

  app.route("/admin", adminApp);
}
