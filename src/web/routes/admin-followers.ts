import { eq, like, or } from "drizzle-orm";
import {
  approveFollowRequest,
  blockActorAndReject,
  federateActorProfileUpdate,
  rejectFollowRequest,
  removeFollower,
} from "../../ap/federation.js";
import { resolveActorUriForBlock } from "../../ap/remote-follow.js";
import { verifyCsrfRequest } from "../../auth/session.js";
import {
  actor,
  blockedActors,
  blockedDomains,
  followers,
  followRequests,
  type FollowPolicy,
} from "../../db/schema.js";
import { getMessages } from "../../i18n/index.js";
import { sanitizePlainText } from "../../security/sanitize.js";
import {
  adminLogger,
  normalizeDomainInput,
  type AdminHono,
  type AdminRouteDeps,
} from "./admin-helpers.js";
import { getOrDefaultSiteSettings } from "./public.js";

export function registerAdminFollowerRoutes(adminApp: AdminHono, deps: AdminRouteDeps): void {
  const { dbCtx, config, federation, remoteFollowFetch, validateRemoteFollowUrl } = deps;

  // Domain blocklist management
  adminApp.post("/blocks", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);

    const domain = normalizeDomainInput(String(form.domain ?? ""));
    const ownHost = new URL(config.APP_ORIGIN).hostname.toLowerCase();
    if (!domain || domain === ownHost) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidDomain));
    }

    const reason = sanitizePlainText(String(form.reason ?? ""), 200);
    await dbCtx.db.transaction(async (tx) => {
      await tx
        .insert(blockedDomains)
        .values({ domain, reason })
        .onConflictDoUpdate({
          target: blockedDomains.domain,
          set: { reason, blockedAt: new Date() },
        });
      // Immediately drop existing followers and pending requests from the blocked domain and its subdomains
      await tx
        .delete(followers)
        .where(or(eq(followers.domain, domain), like(followers.domain, `%.${domain}`)));
      await tx
        .delete(followRequests)
        .where(or(eq(followRequests.domain, domain), like(followRequests.domain, `%.${domain}`)));
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashDomainBlocked(domain)));
  });

  // Follow policy management (auto / manual / closed)
  adminApp.post("/follow-policy", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const rawPolicy = String(form.follow_policy ?? "auto").trim();
    const followPolicy: FollowPolicy =
      rawPolicy === "manual" || rawPolicy === "closed" ? rawPolicy : "auto";

    await dbCtx.db
      .update(actor)
      .set({
        followPolicy,
        updatedAt: new Date(),
      })
      .where(eq(actor.id, session.actorId));

    await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
      adminLogger.warn("Failed to federate follow policy update: {error}", { error: err });
    });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashFollowPolicyUpdated));
  });

  // Approve pending follow request
  adminApp.post("/follow-requests/approve", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const approved = actorUri
      ? await approveFollowRequest(dbCtx, config, federation, actorUri)
      : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" +
        encodeURIComponent(approved ? t.flashFollowRequestApproved : t.flashFollowRequestNotFound),
    );
  });

  // Reject pending follow request
  adminApp.post("/follow-requests/reject", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const rejected = actorUri
      ? await rejectFollowRequest(dbCtx, config, federation, actorUri)
      : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" +
        encodeURIComponent(rejected ? t.flashFollowRequestRejected : t.flashFollowRequestNotFound),
    );
  });

  // Remove existing follower (sends Reject(Follow) and deletes from followers)
  adminApp.post("/followers/remove", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    const removed = actorUri ? await removeFollower(dbCtx, config, federation, actorUri) : false;

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" + encodeURIComponent(removed ? t.flashFollowerRemoved : t.flashFollowerNotFound),
    );
  });

  // Account-level blocklist management
  adminApp.post("/actor-blocks", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    const rawTarget = String(form.actor_uri ?? form.account ?? "").trim();
    const reason = sanitizePlainText(String(form.reason ?? ""), 200);
    const localHost = new URL(config.APP_ORIGIN).hostname.toLowerCase();

    const resolved = await resolveActorUriForBlock({
      rawInput: rawTarget,
      localHost,
      allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
      safeFetch: remoteFollowFetch,
      validateUrl: validateRemoteFollowUrl,
    });

    if (!resolved.ok) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidActorBlock));
    }

    await blockActorAndReject(dbCtx, config, federation, {
      actorUri: resolved.actorUri,
      domain: resolved.domain,
      reason,
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashActorBlocked));
  });

  adminApp.post("/actor-blocks/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const actorUri = String(form.actor_uri ?? "").trim();
    if (actorUri) {
      await dbCtx.db.delete(blockedActors).where(eq(blockedActors.actorUri, actorUri));
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashActorUnblocked));
  });

  adminApp.post("/blocks/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    const domain = normalizeDomainInput(String(form.domain ?? ""));
    if (!domain) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidDomain));
    }
    await dbCtx.db.delete(blockedDomains).where(eq(blockedDomains.domain, domain));
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashDomainUnblocked(domain)));
  });
}
