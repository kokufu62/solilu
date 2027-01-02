import type { DocumentLoader } from "@fedify/fedify";
import { federation as fedifyHonoMiddleware } from "@fedify/hono";
import { Hono } from "hono";
import {
  createAppFederation,
  isSiteFederationActive,
  type AppFederation,
} from "./ap/federation.js";
import type { AppConfig } from "./config.js";
import type { DatabaseContext } from "./db/index.js";
import { actor } from "./db/schema.js";
import { getAppLogger } from "./logging.js";
import { createMediaStorage, type MediaStorage } from "./media/storage.js";
import type { LocalDevMessageQueue } from "./queue/local-queue.js";
import { createBodySizeLimiter, createRateLimiter } from "./security/rate-limit.js";
import { registerAdminRoutes } from "./web/routes/admin.js";
import { registerFeedRoutes } from "./web/routes/feed.js";
import { registerInternalRoutes } from "./web/routes/internal.js";
import { registerPublicRoutes } from "./web/routes/public.js";
import { registerPwaAndStaticRoutes } from "./web/routes/pwa.js";

export interface AppInstance {
  app: Hono;
  federation: AppFederation;
  mediaStorage: MediaStorage;
  localQueue?: LocalDevMessageQueue;
}

export function createApp(
  dbCtx: DatabaseContext,
  config: AppConfig,
  options: {
    mediaStorage?: MediaStorage;
    autoProcessLocalQueue?: boolean;
    documentLoader?: DocumentLoader;
    remoteFollowFetch?: typeof fetch;
    validateRemoteFollowUrl?: (url: string) => Promise<unknown>;
  } = {},
): AppInstance {
  const app = new Hono();
  const appLogger = getAppLogger("http");
  app.onError((err, c) => {
    appLogger.error("Unhandled error on {method} {path}: {error}", {
      method: c.req.method,
      path: c.req.path,
      error: err,
    });
    if (c.req.header("accept")?.includes("application/json")) {
      return c.json({ error: "Internal Server Error" }, 500);
    }
    return c.text("Internal Server Error", 500);
  });

  const { federation, localQueue } = createAppFederation(dbCtx, config, {
    autoProcessLocalQueue: options.autoProcessLocalQueue,
    documentLoader: options.documentLoader,
  });
  const mediaStorage = options.mediaStorage ?? createMediaStorage(config);

  // Baseline security headers (preserve route-specific overrides such as no-referrer on /admin/setup)
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("X-Content-Type-Options")) {
      c.header("X-Content-Type-Options", "nosniff");
    }
    if (!c.res.headers.has("X-Frame-Options")) {
      c.header("X-Frame-Options", "DENY");
    }
    if (!c.res.headers.has("Referrer-Policy")) {
      c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    }
  });

  // Rate limiting & body size guards for Inbox and Auth endpoints
  const inboxRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: "inbox",
    trustProxy: config.TRUST_PROXY,
  });
  const inboxSizeLimit = createBodySizeLimiter(256 * 1024); // 256 KiB max ActivityPub JSON payload
  const authRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: "auth",
    trustProxy: config.TRUST_PROXY,
  });

  const authSizeLimit = createBodySizeLimiter(32 * 1024); // 32 KiB max WebAuthn JSON payload
  const remoteFollowRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    keyPrefix: "remote-follow",
    trustProxy: config.TRUST_PROXY,
  });
  const remoteFollowSizeLimit = createBodySizeLimiter(4 * 1024); // 4 KiB max remote follow form/JSON payload

  app.use("/inbox", inboxRateLimit, inboxSizeLimit);
  app.use("/users/*/inbox", inboxRateLimit, inboxSizeLimit);
  app.use("/admin/auth/*", authRateLimit, authSizeLimit);
  app.use("/follow/remote", remoteFollowRateLimit, remoteFollowSizeLimit);

  // STRICT SPEC.md GUARDRAIL: Followers list MUST NEVER be exposed publicly (always 403)
  app.all("/users/:username/followers", (c) => {
    c.header("Cache-Control", "no-store");
    return c.text("Forbidden: followers collection is private", 403);
  });

  // Phase 2 Decommission: Tombstoned Inbox MUST return 410 Gone
  const checkTombstonedInbox = async (
    c: import("hono").Context,
    next: () => Promise<void>,
  ) => {
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (actorRow?.state === "tombstoned") {
      return c.text("Gone: this server has been decommissioned", 410);
    }
    await next();
  };
  app.post("/inbox", checkTombstonedInbox);
  app.post("/users/:username/inbox", checkTombstonedInbox);

  // Ensure Vary: Accept on content-negotiated routes & inject FEP-2c59 `webfinger` on Actor JSON-LD
  app.use("*", async (c, next) => {
    const path = c.req.path;
    const isNegotiated = path.startsWith("/users/") || path.startsWith("/posts/");
    await next();

    if (isNegotiated) {
      const existingVary = c.res.headers.get("vary");
      if (!existingVary) {
        c.res.headers.set("Vary", "Accept");
      } else if (!existingVary.toLowerCase().includes("accept")) {
        c.res.headers.set("Vary", `${existingVary}, Accept`);
      }
    }

    const contentType = (c.res.headers.get("content-type") ?? "").toLowerCase();
    const isActivityJson =
      contentType.includes("application/activity+json") ||
      contentType.includes("application/ld+json");

    // Prevent shared proxy/CDN caching of Authorized Fetch responses for followers-only posts
    if (
      path.startsWith("/posts/") &&
      c.req.method === "GET" &&
      c.res.status === 200 &&
      isActivityJson &&
      (c.req.header("signature") || c.req.header("signature-input"))
    ) {
      c.res.headers.set("Cache-Control", "private, no-store");
      const existingVary = c.res.headers.get("vary") ?? "Accept";
      if (!existingVary.toLowerCase().includes("signature")) {
        c.res.headers.set("Vary", `${existingVary}, Signature`);
      }
    }

    // Add canonical FEP-2c59 `webfinger` property to 200 Actor JSON-LD responses
    const actorMatch = path.match(/^\/users\/([a-zA-Z0-9_]+)$/);
    if (actorMatch && c.req.method === "GET" && c.res.status === 200 && isActivityJson) {
      try {
        const json = (await c.res.clone().json()) as Record<string, unknown>;
        if (json.type === "Person" && typeof json.preferredUsername === "string") {
          const host = new URL(config.APP_ORIGIN).host;
          const fep2c59Context = "https://purl.archive.org/socialweb/webfinger";
          if (Array.isArray(json["@context"])) {
            if (!json["@context"].includes(fep2c59Context)) {
              json["@context"] = [...json["@context"], fep2c59Context];
            }
          } else if (typeof json["@context"] === "string") {
            json["@context"] = [json["@context"], fep2c59Context];
          } else {
            json["@context"] = ["https://www.w3.org/ns/activitystreams", fep2c59Context];
          }
          json.webfinger = `acct:${json.preferredUsername}@${host}`;

          const headers = new Headers(c.res.headers);
          headers.delete("content-length");
          const existingVary = headers.get("vary");
          if (!existingVary) {
            headers.set("Vary", "Accept");
          } else if (!existingVary.toLowerCase().includes("accept")) {
            headers.set("Vary", `${existingVary}, Accept`);
          }
          c.res = new Response(JSON.stringify(json), {
            status: c.res.status,
            headers,
          });
        }
      } catch {
        // leave response untouched if non-JSON
      }
    }
  });

  // Fedify ActivityPub middleware (handles WebFinger, NodeInfo, Actor/Note JSON-LD, Inbox).
  // When ActivityPub federation is disabled, return 404 on AP-only endpoints (preserving 403 /followers
  // and 410 tombstoned responses) and bypass Fedify on /posts/:id so normal HTML rendering proceeds.
  const fedifyMiddleware = fedifyHonoMiddleware(federation, () => ({
    dbCtx,
    config,
  }));

  app.use("*", async (c, next) => {
    const path = c.req.path;
    const isApOnlyEndpoint =
      path === "/.well-known/webfinger" ||
      path === "/.well-known/nodeinfo" ||
      path === "/nodeinfo" ||
      path.startsWith("/nodeinfo/") ||
      path === "/inbox" ||
      path.startsWith("/users/");

    if (isApOnlyEndpoint) {
      const fedActive = await isSiteFederationActive(dbCtx, config);
      if (!fedActive) {
        const [actorRow] = await dbCtx.db.select({ state: actor.state }).from(actor).limit(1);
        if (actorRow?.state !== "tombstoned") {
          c.header("Cache-Control", "no-store");
          return c.text("Not Found: ActivityPub federation is disabled", 404);
        }
      }
      return fedifyMiddleware(c, next);
    }

    if (path.startsWith("/posts/")) {
      const accept = (c.req.header("accept") ?? "").toLowerCase();
      const wantsActivityJson =
        accept.includes("application/activity+json") ||
        accept.includes("application/ld+json");
      if (wantsActivityJson) {
        const fedActive = await isSiteFederationActive(dbCtx, config);
        if (!fedActive) {
          const [actorRow] = await dbCtx.db.select({ state: actor.state }).from(actor).limit(1);
          if (actorRow?.state !== "tombstoned") {
            // Fall through to standard HTML routes instead of serving ActivityPub Note JSON-LD
            return next();
          }
        }
      }
      return fedifyMiddleware(c, next);
    }

    return fedifyMiddleware(c, next);
  });

  // Application routes (HTML GUI, PWA, Feeds, Admin, Internal Cloud Tasks worker)
  registerInternalRoutes(app, dbCtx, config, federation);
  registerPwaAndStaticRoutes(app, dbCtx);
  registerFeedRoutes(app, dbCtx, config);
  registerAdminRoutes(app, dbCtx, config, federation, mediaStorage, {
    remoteFollowFetch: options.remoteFollowFetch,
    validateRemoteFollowUrl: options.validateRemoteFollowUrl,
  });
  registerPublicRoutes(app, dbCtx, config, mediaStorage, {
    remoteFollowFetch: options.remoteFollowFetch,
    validateRemoteFollowUrl: options.validateRemoteFollowUrl,
  });

  return { app, federation, mediaStorage, localQueue };
}
