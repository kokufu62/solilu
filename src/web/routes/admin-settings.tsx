import { count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { federateActorProfileUpdate } from "../../ap/federation.js";
import { verifyCsrfRequest } from "../../auth/session.js";
import { isFederationActive } from "../../config.js";
import {
  actor,
  blockedActors,
  blockedDomains,
  followers,
  followRequests,
  passkeys,
  siteSettings,
  type FontSize,
  type LikeCountVisibility,
  type MediaThumbnailSize,
} from "../../db/schema.js";
import {
  defaultTimezoneForLocale,
  getDefaultLegalMarkdown,
  getMessages,
  normalizeLocale,
  normalizeTimezone,
} from "../../i18n/index.js";
import { processUploadedImage, processUploadedSiteIcon } from "../../media/processor.js";
import { sanitizePlainText } from "../../security/sanitize.js";
import { AdminSettingsPage } from "../views/admin-pages.js";
import {
  adminLogger,
  extractManagedMediaKey,
  MAX_LEGAL_MARKDOWN_LEN,
  resolveAdminPageBase,
  SIMPLE_EMAIL_REGEX,
  type AdminHono,
  type AdminRouteDeps,
} from "./admin-helpers.js";
import { getOrDefaultSiteSettings } from "./public.js";

export function registerAdminSettingsRoutes(adminApp: AdminHono, deps: AdminRouteDeps): void {
  const { dbCtx, config, federation, mediaStorage } = deps;

  // Dedicated administration & settings screen
  adminApp.get("/", async (c) => {
    const session = c.get("adminSession");
    const { settings, actorRow } = await resolveAdminPageBase(c, dbCtx);
    const prevFollowersLastSeenAt = settings.followersLastSeenAt;
    const secPurpose = (c.req.header("sec-purpose") ?? "").toLowerCase();
    const isNonViewRequest =
      c.req.method === "HEAD" ||
      secPurpose.includes("prefetch") ||
      secPurpose.includes("prerender") ||
      secPurpose.includes("preview") ||
      (c.req.header("purpose") ?? "").toLowerCase() === "prefetch";

    const [
      followerCounts,
      [newFollowerCountRow],
      [pendingCountRow],
      followerList,
      pendingRequests,
      blocked,
      blockedActorList,
      registeredPasskeys,
    ] = await Promise.all([
      dbCtx.db
        .select({ isDead: followers.isDead, value: count() })
        .from(followers)
        .groupBy(followers.isDead),
      dbCtx.db
        .select({ value: count() })
        .from(followers)
        .where(gt(followers.followedAt, prevFollowersLastSeenAt)),
      dbCtx.db.select({ value: count() }).from(followRequests),
      dbCtx.db.select().from(followers).orderBy(desc(followers.followedAt)).limit(200),
      dbCtx.db.select().from(followRequests).orderBy(desc(followRequests.requestedAt)).limit(200),
      dbCtx.db.select().from(blockedDomains).orderBy(desc(blockedDomains.blockedAt)),
      dbCtx.db.select().from(blockedActors).orderBy(desc(blockedActors.blockedAt)),
      dbCtx.db.select().from(passkeys).orderBy(desc(passkeys.createdAt)),
    ]);

    if (!actorRow) {
      return c.text("Actor not initialized. Run pnpm cli init.", 500);
    }

    let activeFollowers = 0;
    let deadFollowers = 0;
    for (const row of followerCounts) {
      if (row.isDead) {
        deadFollowers = Number(row.value ?? 0);
      } else {
        activeFollowers = Number(row.value ?? 0);
      }
    }

    const pendingCount = Number(pendingCountRow?.value ?? 0);
    const newFollowerActorUris: string[] = [];
    for (const f of followerList) {
      if (f.followedAt.getTime() > prevFollowersLastSeenAt.getTime()) {
        newFollowerActorUris.push(f.actorUri);
      }
    }
    const newFollowerCount = Math.max(
      Number(newFollowerCountRow?.value ?? 0),
      newFollowerActorUris.length,
    );

    const federationActive = isFederationActive(settings.federationEnabled, config);

    // Mark displayed new followers as seen atomically & monotonically (preserving Postgres microsecond precision
    // and never swallowing concurrent followers that arrive after this query snapshot).
    if (federationActive && newFollowerActorUris.length > 0 && !isNonViewRequest) {
      await dbCtx.db
        .update(siteSettings)
        .set({
          followersLastSeenAt: sql`GREATEST(${siteSettings.followersLastSeenAt}, COALESCE((SELECT MAX(${followers.followedAt}) FROM ${followers} WHERE ${inArray(followers.actorUri, newFollowerActorUris)}), ${siteSettings.followersLastSeenAt}))`,
        })
        .where(eq(siteSettings.id, 1));
    }

    const followBadgeCount = !federationActive
      ? 0
      : isNonViewRequest
        ? pendingCount + newFollowerCount
        : pendingCount;
    const flash = c.req.query("msg");

    return c.html(
      <AdminSettingsPage
        settings={settings}
        actorRow={actorRow}
        origin={config.APP_ORIGIN}
        followerStats={{
          active: activeFollowers,
          dead: deadFollowers,
          pending: pendingCount,
        }}
        followerList={followerList}
        pendingRequests={pendingRequests}
        newFollowerCount={newFollowerCount}
        newFollowerActorUris={newFollowerActorUris}
        blocked={blocked}
        blockedActorList={blockedActorList}
        registeredPasskeys={registeredPasskeys}
        csrfToken={session.csrfToken}
        flashMessage={flash}
        followBadgeCount={followBadgeCount}
        federationActive={federationActive}
        queueBackendNone={config.QUEUE_BACKEND === "none"}
      />,
    );
  });

  // Profile settings (display name, bio, avatar, header)
  adminApp.post("/profile", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const [settings, [prevActor]] = await Promise.all([
      getOrDefaultSiteSettings(dbCtx),
      dbCtx.db.select().from(actor).where(eq(actor.id, session.actorId)).limit(1),
    ]);
    const t = getMessages(settings.locale);

    const displayName = sanitizePlainText(String(form.display_name ?? ""), 80);
    const summary = String(form.summary ?? "")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
      .trim()
      .slice(0, 500);

    let processedAvatar: Awaited<ReturnType<typeof processUploadedImage>> | undefined;
    let processedHeader: Awaited<ReturnType<typeof processUploadedImage>> | undefined;
    try {
      if (form.avatar instanceof File && form.avatar.size > 0) {
        processedAvatar = await processUploadedImage(
          Buffer.from(await form.avatar.arrayBuffer()),
          form.avatar.type,
        );
      }
      if (form.header instanceof File && form.header.size > 0) {
        processedHeader = await processUploadedImage(
          Buffer.from(await form.header.arrayBuffer()),
          form.header.type,
        );
      }
    } catch (err) {
      adminLogger.warn("Profile image validation failed: {error}", { error: err });
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidImage));
    }

    let avatarUrl: string | undefined;
    let headerUrl: string | undefined;
    const uploadedKeys: string[] = [];

    try {
      if (processedAvatar) {
        const stored = await mediaStorage.put(
          `profile/avatar-${uuidv7()}.${processedAvatar.extension}`,
          processedAvatar.buffer,
          processedAvatar.mediaType,
        );
        uploadedKeys.push(stored.storagePath);
        avatarUrl = stored.publicUrl;
      }

      if (processedHeader) {
        const stored = await mediaStorage.put(
          `profile/header-${uuidv7()}.${processedHeader.extension}`,
          processedHeader.buffer,
          processedHeader.mediaType,
        );
        uploadedKeys.push(stored.storagePath);
        headerUrl = stored.publicUrl;
      }

      await dbCtx.db
        .update(actor)
        .set({
          ...(displayName ? { displayName } : {}),
          summary,
          ...(avatarUrl ? { avatarUrl } : {}),
          ...(headerUrl ? { headerUrl } : {}),
          updatedAt: new Date(),
        })
        .where(eq(actor.id, session.actorId));
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      throw err;
    }

    // Purge replaced profile images after DB commit
    if (avatarUrl) {
      const oldKey = extractManagedMediaKey(prevActor?.avatarUrl, config, "profile/");
      if (oldKey) await mediaStorage.delete(oldKey).catch(() => {});
    }
    if (headerUrl) {
      const oldKey = extractManagedMediaKey(prevActor?.headerUrl, config, "profile/");
      if (oldKey) await mediaStorage.delete(oldKey).catch(() => {});
    }

    await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
      adminLogger.warn("Failed to federate profile update: {error}", { error: err });
    });

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashProfileUpdated));
  });

  // ActivityPub federation mode (ON/OFF) & Fediverse consent signals (discoverable / indexable) in Advanced Settings
  adminApp.post("/federation", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const prevSettings = await getOrDefaultSiteSettings(dbCtx);
    const hasFederationField =
      form.federation_enabled_present === "1" || form.federation_enabled !== undefined;
    const requestedFederationEnabled = hasFederationField
      ? form.federation_enabled === "1" || form.federation_enabled === "on"
      : prevSettings.federationEnabled;
    const federationBlockedByQueueNone =
      config.QUEUE_BACKEND === "none" &&
      hasFederationField &&
      (form.federation_enabled === "1" || form.federation_enabled === "on");
    const federationEnabled =
      config.QUEUE_BACKEND === "none" ? false : requestedFederationEnabled;

    if (hasFederationField) {
      await dbCtx.db
        .insert(siteSettings)
        .values({
          id: 1,
          federationEnabled,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: siteSettings.id,
          set: {
            federationEnabled,
            updatedAt: new Date(),
          },
        });
    }

    const hasConsentFields =
      form.consent_fields_present === "1" ||
      form.discoverable !== undefined ||
      form.indexable !== undefined;
    if (hasConsentFields) {
      const discoverable = form.discoverable === "1" || form.discoverable === "on";
      const indexable = form.indexable === "1" || form.indexable === "on";

      await dbCtx.db
        .update(actor)
        .set({
          discoverable,
          indexable,
          updatedAt: new Date(),
        })
        .where(eq(actor.id, session.actorId));

      await federateActorProfileUpdate(dbCtx, config, federation).catch((err) => {
        adminLogger.warn("Failed to federate consent update: {error}", { error: err });
      });
    }

    const t = getMessages(prevSettings.locale);
    const flashMsg = federationBlockedByQueueNone
      ? t.flashFederationQueueNone
      : t.flashFederationUpdated;
    return c.redirect("/admin?msg=" + encodeURIComponent(flashMsg));
  });

  // Site settings (name, description, contact email, locale, timezone, color mode, theme color, icon, default visibility)
  adminApp.post("/settings", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const prevSettings = await getOrDefaultSiteSettings(dbCtx);
    const locale = normalizeLocale(String(form.locale ?? prevSettings.locale));
    const t = getMessages(locale);

    const siteName = sanitizePlainText(String(form.site_name ?? ""), 60) || "solilu";
    const siteDescription = sanitizePlainText(String(form.site_description ?? ""), 200);
    const contactEmail = sanitizePlainText(String(form.contact_email ?? ""), 120);
    if (contactEmail && !SIMPLE_EMAIL_REGEX.test(contactEmail)) {
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidEmail));
    }

    const timezone = normalizeTimezone(
      String(form.timezone ?? ""),
      defaultTimezoneForLocale(locale),
    );
    const rawColorMode = String(form.color_mode ?? "system").trim();
    const colorMode: "system" | "light" | "dark" =
      rawColorMode === "dark" || rawColorMode === "light" ? rawColorMode : "system";
    const themeColorRaw = String(form.theme_color ?? "#22c55e").trim();
    const themeColor = /^#[0-9a-fA-F]{6}$/.test(themeColorRaw) ? themeColorRaw : "#22c55e";
    const rawFontSize = String(form.font_size ?? prevSettings.fontSize ?? "md").trim();
    const fontSize: FontSize =
      rawFontSize === "xs" ||
      rawFontSize === "sm" ||
      rawFontSize === "md" ||
      rawFontSize === "lg" ||
      rawFontSize === "xl"
        ? rawFontSize
        : "md";
    const defaultVisibility =
      String(form.default_visibility ?? "public") === "followers" ? "followers" : "public";
    const mediaThumbnailSize: MediaThumbnailSize =
      String(form.media_thumbnail_size ?? prevSettings.mediaThumbnailSize ?? "large") === "small"
        ? "small"
        : "large";
    const rawLikeVis = String(
      form.like_count_visibility ?? prevSettings.likeCountVisibility ?? "public",
    ).trim();
    const likeCountVisibility: LikeCountVisibility =
      rawLikeVis === "admin" || rawLikeVis === "hidden" ? rawLikeVis : "public";
    const expandCwByDefault =
      form.expand_cw_by_default === "1" || form.expand_cw_by_default === "on";
    const showSensitiveWithoutCw =
      form.show_sensitive_without_cw === "1" || form.show_sensitive_without_cw === "on";
    const resetSiteIcon = form.reset_site_icon === "1" || form.reset_site_icon === "on";
    const resetSiteAppIcon =
      form.reset_site_app_icon === "1" || form.reset_site_app_icon === "on";

    let processedSiteIcon: Awaited<ReturnType<typeof processUploadedSiteIcon>> | undefined;
    let processedSiteAppIcon: Awaited<ReturnType<typeof processUploadedSiteIcon>> | undefined;
    try {
      if (form.site_icon instanceof File && form.site_icon.size > 0) {
        processedSiteIcon = await processUploadedSiteIcon(
          Buffer.from(await form.site_icon.arrayBuffer()),
          form.site_icon.type,
          { fit: "contain" },
        );
      }
      if (form.site_app_icon instanceof File && form.site_app_icon.size > 0) {
        processedSiteAppIcon = await processUploadedSiteIcon(
          Buffer.from(await form.site_app_icon.arrayBuffer()),
          form.site_app_icon.type,
          { fit: "cover" },
        );
      }
    } catch (err) {
      adminLogger.warn("Site icon validation failed: {error}", { error: err });
      return c.redirect("/admin?msg=" + encodeURIComponent(t.flashInvalidImage));
    }

    const uploadedKeys: string[] = [];
    let siteIconPatch: { siteIconUrl: string | null; siteIcon512Url: string | null } | undefined;
    let siteAppIconPatch:
      | { siteAppIconUrl: string | null; siteAppIcon512Url: string | null }
      | undefined;

    try {
      if (processedSiteIcon) {
        const iconId = uuidv7();
        const [stored192, stored512] = await Promise.all([
          mediaStorage.put(`site/icon-192-${iconId}.png`, processedSiteIcon.png192, "image/png"),
          mediaStorage.put(`site/icon-512-${iconId}.png`, processedSiteIcon.png512, "image/png"),
        ]);
        uploadedKeys.push(stored192.storagePath, stored512.storagePath);
        siteIconPatch = {
          siteIconUrl: stored192.publicUrl,
          siteIcon512Url: stored512.publicUrl,
        };
      } else if (resetSiteIcon) {
        siteIconPatch = {
          siteIconUrl: null,
          siteIcon512Url: null,
        };
      }

      if (processedSiteAppIcon) {
        const iconId = uuidv7();
        const [stored192, stored512] = await Promise.all([
          mediaStorage.put(
            `site/app-icon-192-${iconId}.png`,
            processedSiteAppIcon.png192,
            "image/png",
          ),
          mediaStorage.put(
            `site/app-icon-512-${iconId}.png`,
            processedSiteAppIcon.png512,
            "image/png",
          ),
        ]);
        uploadedKeys.push(stored192.storagePath, stored512.storagePath);
        siteAppIconPatch = {
          siteAppIconUrl: stored192.publicUrl,
          siteAppIcon512Url: stored512.publicUrl,
        };
      } else if (resetSiteAppIcon) {
        siteAppIconPatch = {
          siteAppIconUrl: null,
          siteAppIcon512Url: null,
        };
      }

      const defaultLegal = getDefaultLegalMarkdown(locale, {
        federationEnabled: isFederationActive(prevSettings.federationEnabled, config),
      });
      await dbCtx.db
        .insert(siteSettings)
        .values({
          id: 1,
          siteName,
          siteDescription,
          contactEmail,
          locale,
          timezone,
          colorMode,
          themeColor,
          fontSize,
          defaultVisibility,
          mediaThumbnailSize,
          likeCountVisibility,
          expandCwByDefault,
          showSensitiveWithoutCw,
          aboutMarkdown: defaultLegal.aboutMarkdown,
          privacyMarkdown: defaultLegal.privacyMarkdown,
          ...(siteIconPatch ?? {}),
          ...(siteAppIconPatch ?? {}),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: siteSettings.id,
          set: {
            siteName,
            siteDescription,
            contactEmail,
            locale,
            timezone,
            colorMode,
            themeColor,
            fontSize,
            defaultVisibility,
            mediaThumbnailSize,
            likeCountVisibility,
            expandCwByDefault,
            showSensitiveWithoutCw,
            ...(siteIconPatch ?? {}),
            ...(siteAppIconPatch ?? {}),
            updatedAt: new Date(),
          },
        });
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      throw err;
    }

    // Purge previous custom site icons when replaced or reset
    if (siteIconPatch) {
      const old192 = extractManagedMediaKey(prevSettings.siteIconUrl, config, "site/");
      const old512 = extractManagedMediaKey(prevSettings.siteIcon512Url, config, "site/");
      if (old192) await mediaStorage.delete(old192).catch(() => {});
      if (old512) await mediaStorage.delete(old512).catch(() => {});
    }
    if (siteAppIconPatch) {
      const oldApp192 = extractManagedMediaKey(prevSettings.siteAppIconUrl, config, "site/");
      const oldApp512 = extractManagedMediaKey(prevSettings.siteAppIcon512Url, config, "site/");
      if (oldApp192) await mediaStorage.delete(oldApp192).catch(() => {});
      if (oldApp512) await mediaStorage.delete(oldApp512).catch(() => {});
    }

    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashSiteSettingsSaved));
  });

  // Legal pages (About / Terms & Privacy Policy)
  adminApp.post("/legal", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const aboutMarkdown = String(form.about_markdown ?? "").slice(0, MAX_LEGAL_MARKDOWN_LEN);
    const privacyMarkdown = String(form.privacy_markdown ?? "").slice(0, MAX_LEGAL_MARKDOWN_LEN);

    await dbCtx.db
      .insert(siteSettings)
      .values({
        id: 1,
        aboutMarkdown,
        privacyMarkdown,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: siteSettings.id,
        set: {
          aboutMarkdown,
          privacyMarkdown,
          updatedAt: new Date(),
        },
      });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashLegalSaved));
  });

  // Reset About & Privacy Policy to default templates for the current site language
  adminApp.post("/legal/reset", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const locale = normalizeLocale(settings.locale);
    const defaultLegal = getDefaultLegalMarkdown(locale, {
      federationEnabled: isFederationActive(settings.federationEnabled, config),
    });

    await dbCtx.db
      .insert(siteSettings)
      .values({
        id: 1,
        aboutMarkdown: defaultLegal.aboutMarkdown,
        privacyMarkdown: defaultLegal.privacyMarkdown,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: siteSettings.id,
        set: {
          aboutMarkdown: defaultLegal.aboutMarkdown,
          privacyMarkdown: defaultLegal.privacyMarkdown,
          updatedAt: new Date(),
        },
      });

    const t = getMessages(locale);
    return c.redirect("/admin?msg=" + encodeURIComponent(t.flashLegalReset));
  });

  // Delete backup Passkey (atomically prevent removing the last Passkey)
  adminApp.post("/passkeys/delete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    if (!verifyCsrfRequest(c, config, session, String(form.csrf_token ?? ""))) {
      return c.text("Invalid CSRF token", 403);
    }

    const passkeyId = String(form.passkey_id ?? "").trim();
    const deleted = await dbCtx.db.transaction(async (tx) => {
      const all = await tx.select({ id: passkeys.id }).from(passkeys);
      if (all.length <= 1 || !passkeyId) {
        return false;
      }
      const res = await tx.delete(passkeys).where(eq(passkeys.id, passkeyId)).returning();
      return res.length > 0;
    });

    const settings = await getOrDefaultSiteSettings(dbCtx);
    const t = getMessages(settings.locale);
    return c.redirect(
      "/admin?msg=" + encodeURIComponent(deleted ? t.flashPasskeyDeleted : t.flashPasskeyKeepOne),
    );
  });
}
