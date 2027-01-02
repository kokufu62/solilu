import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import {
  createAdminSession,
  destroyAdminSession,
  getAdminSession,
  setSessionCookie,
  verifyCsrfRequest,
} from "../../auth/session.js";
import {
  finishPasskeyAuthentication,
  finishPasskeyRegistration,
  startPasskeyAuthentication,
  startPasskeyRegistration,
  validateSetupToken,
} from "../../auth/webauthn.js";
import { isFederationActive } from "../../config.js";
import { siteSettings } from "../../db/schema.js";
import { getDefaultLegalMarkdown, normalizeLocale } from "../../i18n/index.js";
import { AdminLoginPage, AdminSetupPage } from "../views/admin-pages.js";
import { adminLogger, type AdminHono, type AdminRouteDeps } from "./admin-helpers.js";
import { getOrDefaultSiteSettings } from "./public.js";

export function registerAdminPublicAuthRoutes(app: Hono, deps: AdminRouteDeps): void {
  const { dbCtx, config } = deps;

  app.get("/admin/login", async (c) => {
    const session = await getAdminSession(c, dbCtx);
    if (session) return c.redirect("/admin/compose");
    const settings = await getOrDefaultSiteSettings(dbCtx);
    c.header("Cache-Control", "no-store");
    return c.html(<AdminLoginPage settings={settings} />);
  });

  app.get("/admin/setup", async (c) => {
    const token = c.req.query("token") ?? "";
    const [settings, valid] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      validateSetupToken(dbCtx, token),
    ]);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(
      <AdminSetupPage
        settings={settings}
        token={token}
        valid={valid}
        queueBackendNone={config.QUEUE_BACKEND === "none"}
        federationActive={isFederationActive(settings.federationEnabled, config)}
      />,
    );
  });

  // WebAuthn Passkey registration endpoints (requires valid setupToken OR active admin session + CSRF)
  app.post("/admin/auth/register/options", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { setupToken?: string };
    const session = await getAdminSession(c, dbCtx);

    if (session) {
      if (!verifyCsrfRequest(c, config, session)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
    } else {
      const ok = await validateSetupToken(
        dbCtx,
        typeof body.setupToken === "string" ? body.setupToken : "",
      );
      if (!ok) {
        return c.json({ error: "Valid setup token or admin session required" }, 403);
      }
    }

    try {
      const result = await startPasskeyRegistration(dbCtx, config);
      return c.json(result);
    } catch (err) {
      adminLogger.error("Passkey registration options error: {error}", { error: err });
      return c.json({ error: "Failed to start Passkey registration" }, 400);
    }
  });

  app.post("/admin/auth/register/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      setupToken?: unknown;
      challengeId?: unknown;
      label?: unknown;
      federationEnabled?: unknown;
      response?: RegistrationResponseJSON;
    };

    const session = await getAdminSession(c, dbCtx);
    const setupToken = typeof body.setupToken === "string" ? body.setupToken : "";
    if (session) {
      if (!verifyCsrfRequest(c, config, session)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
    } else {
      const ok = await validateSetupToken(dbCtx, setupToken);
      if (!ok) {
        return c.json({ error: "Setup token invalid or expired" }, 403);
      }
    }

    if (
      typeof body.challengeId !== "string" ||
      !body.challengeId ||
      !body.response ||
      typeof body.response !== "object" ||
      typeof body.response.id !== "string"
    ) {
      return c.json({ error: "Missing or invalid challengeId or response" }, 400);
    }

    const label = typeof body.label === "string" ? body.label : undefined;

    try {
      const verified = await finishPasskeyRegistration(
        dbCtx,
        config,
        body.challengeId,
        body.response,
        label,
        session ? undefined : setupToken,
      );

      if (!session) {
        if (typeof body.federationEnabled === "boolean") {
          const nextFederationEnabled =
            config.QUEUE_BACKEND === "none" ? false : body.federationEnabled;
          const prevSettings = await getOrDefaultSiteSettings(dbCtx);
          const locale = normalizeLocale(prevSettings.locale);
          const prevDefaults = getDefaultLegalMarkdown(locale, {
            federationEnabled: prevSettings.federationEnabled,
          });
          const nextDefaults = getDefaultLegalMarkdown(locale, {
            federationEnabled: nextFederationEnabled,
          });
          const updatePatch: Partial<typeof siteSettings.$inferInsert> = {
            federationEnabled: nextFederationEnabled,
            updatedAt: new Date(),
          };
          if (prevSettings.aboutMarkdown === prevDefaults.aboutMarkdown) {
            updatePatch.aboutMarkdown = nextDefaults.aboutMarkdown;
          }
          if (prevSettings.privacyMarkdown === prevDefaults.privacyMarkdown) {
            updatePatch.privacyMarkdown = nextDefaults.privacyMarkdown;
          }
          if (
            prevSettings.siteDescription === "Solo ActivityPub microblog" &&
            !nextFederationEnabled
          ) {
            updatePatch.siteDescription = "Solo microblog";
          } else if (
            prevSettings.siteDescription === "Solo microblog" &&
            nextFederationEnabled
          ) {
            updatePatch.siteDescription = "Solo ActivityPub microblog";
          }
          await dbCtx.db.update(siteSettings).set(updatePatch).where(eq(siteSettings.id, 1));
        }

        const created = await createAdminSession(dbCtx, verified.actorId);
        setSessionCookie(c, config, created.rawToken, created.expiresAt);
      }

      return c.json({ ok: true, credentialId: verified.credentialId });
    } catch (err) {
      adminLogger.error("Passkey registration verification error: {error}", { error: err });
      const isTokenErr = err instanceof Error && err.message.includes("Setup token");
      return c.json(
        { error: isTokenErr ? "Setup token invalid or expired" : "Passkey registration failed" },
        isTokenErr ? 403 : 400,
      );
    }
  });

  // WebAuthn Passkey login endpoints
  app.post("/admin/auth/login/options", async (c) => {
    try {
      const result = await startPasskeyAuthentication(dbCtx, config);
      return c.json(result);
    } catch (err) {
      adminLogger.error("Passkey login options error: {error}", { error: err });
      return c.json({ error: "Failed to start Passkey authentication" }, 400);
    }
  });

  app.post("/admin/auth/login/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      challengeId?: unknown;
      response?: AuthenticationResponseJSON;
    };

    if (
      typeof body.challengeId !== "string" ||
      !body.challengeId ||
      !body.response ||
      typeof body.response !== "object" ||
      typeof body.response.id !== "string"
    ) {
      return c.json({ error: "Missing or invalid challengeId or response" }, 400);
    }

    try {
      const verified = await finishPasskeyAuthentication(
        dbCtx,
        config,
        body.challengeId,
        body.response,
      );
      const created = await createAdminSession(dbCtx, verified.actorId);
      setSessionCookie(c, config, created.rawToken, created.expiresAt);
      return c.json({ ok: true });
    } catch (err) {
      adminLogger.error("Passkey login verification error: {error}", { error: err });
      return c.json({ error: "Passkey authentication failed" }, 401);
    }
  });
}

export function registerAdminLogoutRoute(adminApp: AdminHono, deps: AdminRouteDeps): void {
  const { dbCtx, config } = deps;

  adminApp.post("/logout", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }
    await destroyAdminSession(c, config, dbCtx);
    return c.redirect("/");
  });
}
