import { eq } from "drizzle-orm";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import { actor, actorKeys, siteSettings } from "../db/schema.js";
import { createSetupToken } from "../auth/webauthn.js";
import {
  defaultTimezoneForLocale,
  getDefaultLegalMarkdown,
  normalizeLocale,
  normalizeTimezone,
  type SupportedLocale,
} from "../i18n/index.js";
import { encryptSecret, generateActorKeyPairPem } from "../security/crypto.js";

export interface InitActorOptions {
  username: string;
  displayName: string;
  siteName?: string;
  contactEmail?: string;
  locale?: SupportedLocale;
  timezone?: string;
  federationEnabled?: boolean;
}

const USERNAME_PATTERN = /^[a-zA-Z0-9_]{1,32}$/;

export async function initializeSoloInstance(
  dbCtx: DatabaseContext,
  config: AppConfig,
  options: InitActorOptions,
): Promise<{
  actorId: number;
  username: string;
  setupUrl: string;
  setupTokenExpiresAt: Date;
  createdKeys: boolean;
  federationEnabled: boolean;
}> {
  if (!USERNAME_PATTERN.test(options.username)) {
    throw new Error(
      "Username must contain only ASCII alphanumerics and underscores (1-32 chars), per RFC 7033 / SPEC.md",
    );
  }

  if (config.QUEUE_BACKEND === "none" && options.federationEnabled === true) {
    throw new Error("Cannot enable ActivityPub federation when QUEUE_BACKEND=none");
  }
  const federationEnabled =
    config.QUEUE_BACKEND === "none" ? false : (options.federationEnabled ?? true);

  const locale = normalizeLocale(options.locale);
  const timezone = normalizeTimezone(options.timezone, defaultTimezoneForLocale(locale));
  const defaultLegal = getDefaultLegalMarkdown(locale, { federationEnabled });

  // Ensure site_settings row exists
  const [existingSettings] = await dbCtx.db.select().from(siteSettings).limit(1);
  if (!existingSettings) {
    await dbCtx.db.insert(siteSettings).values({
      id: 1,
      siteName: options.siteName?.trim() || "solilu",
      siteDescription: federationEnabled ? "Solo ActivityPub microblog" : "Solo microblog",
      locale,
      timezone,
      federationEnabled,
      contactEmail: options.contactEmail?.trim() || "",
      aboutMarkdown: defaultLegal.aboutMarkdown,
      privacyMarkdown: defaultLegal.privacyMarkdown,
    });
  } else if (
    options.siteName ||
    options.contactEmail ||
    options.locale ||
    options.timezone ||
    options.federationEnabled !== undefined
  ) {
    await dbCtx.db
      .update(siteSettings)
      .set({
        ...(options.siteName ? { siteName: options.siteName.trim() } : {}),
        ...(options.contactEmail ? { contactEmail: options.contactEmail.trim() } : {}),
        ...(options.locale ? { locale } : {}),
        ...(options.timezone ? { timezone } : {}),
        ...(options.federationEnabled !== undefined ? { federationEnabled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(siteSettings.id, existingSettings.id));
  }

  // Ensure single actor row exists
  let [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    const [inserted] = await dbCtx.db
      .insert(actor)
      .values({
        id: 1,
        username: options.username,
        displayName: options.displayName.trim() || options.username,
        summary: "",
        discoverable: false,
        indexable: false,
        state: "active",
      })
      .returning();
    actorRow = inserted!;
  }

  // Generate RSA-2048 & Ed25519 keys if missing
  const existingKeys = await dbCtx.db
    .select()
    .from(actorKeys)
    .where(eq(actorKeys.actorId, actorRow.id));

  let createdKeys = false;
  const hasRsa = existingKeys.some((k) => k.algorithm === "RSASSA-PKCS1-v1_5");
  const hasEd = existingKeys.some((k) => k.algorithm === "Ed25519");

  if (!hasRsa) {
    const rsa = await generateActorKeyPairPem("RSASSA-PKCS1-v1_5");
    const enc = encryptSecret(rsa.privateKeyPem, config.APP_ENCRYPTION_KEY);
    await dbCtx.db.insert(actorKeys).values({
      id: "main-key",
      actorId: actorRow.id,
      algorithm: "RSASSA-PKCS1-v1_5",
      publicKeyPem: rsa.publicKeyPem,
      ...enc,
    });
    createdKeys = true;
  }

  if (!hasEd) {
    const ed = await generateActorKeyPairPem("Ed25519");
    const enc = encryptSecret(ed.privateKeyPem, config.APP_ENCRYPTION_KEY);
    await dbCtx.db.insert(actorKeys).values({
      id: "ed25519-key",
      actorId: actorRow.id,
      algorithm: "Ed25519",
      publicKeyPem: ed.publicKeyPem,
      ...enc,
    });
    createdKeys = true;
  }

  const { rawToken, expiresAt } = await createSetupToken(dbCtx, 30);
  const setupUrl = `${config.APP_ORIGIN}/admin/setup?token=${encodeURIComponent(rawToken)}`;

  return {
    actorId: actorRow.id,
    username: actorRow.username,
    setupUrl,
    setupTokenExpiresAt: expiresAt,
    createdKeys,
    federationEnabled,
  };
}
