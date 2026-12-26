import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, eq, gt, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import { actor, passkeys, setupTokens, siteSettings, webauthnChallenges } from "../db/schema.js";
import { hashToken, randomToken } from "../security/crypto.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function getRpId(origin: string): string {
  return new URL(origin).hostname;
}

export async function createSetupToken(
  dbCtx: DatabaseContext,
  ttlMinutes = 30,
): Promise<{ rawToken: string; expiresAt: Date }> {
  const now = new Date();
  await dbCtx.db
    .delete(setupTokens)
    .where(or(lt(setupTokens.expiresAt, now), isNotNull(setupTokens.usedAt)));
  const rawToken = randomToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
  await dbCtx.db.insert(setupTokens).values({ tokenHash, expiresAt });
  return { rawToken, expiresAt };
}

export async function validateSetupToken(
  dbCtx: DatabaseContext,
  rawToken: string,
): Promise<boolean> {
  if (!rawToken) return false;
  const tokenHash = hashToken(rawToken);
  const rows = await dbCtx.db
    .select()
    .from(setupTokens)
    .where(
      and(
        eq(setupTokens.tokenHash, tokenHash),
        isNull(setupTokens.usedAt),
        gt(setupTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function consumeSetupToken(
  dbCtx: DatabaseContext,
  rawToken: string,
): Promise<boolean> {
  const tokenHash = hashToken(rawToken);
  const updated = await dbCtx.db
    .update(setupTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(setupTokens.tokenHash, tokenHash),
        isNull(setupTokens.usedAt),
        gt(setupTokens.expiresAt, new Date()),
      ),
    )
    .returning();
  return updated.length > 0;
}

export async function startPasskeyRegistration(
  dbCtx: DatabaseContext,
  config: AppConfig,
) {
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    throw new Error("Actor is not initialized. Run `pnpm cli init` first.");
  }
  const [settings] = await dbCtx.db.select().from(siteSettings).limit(1);
  const existingKeys = await dbCtx.db
    .select()
    .from(passkeys)
    .where(eq(passkeys.actorId, actorRow.id));

  const rpID = getRpId(config.APP_ORIGIN);
  const rpName = settings?.siteName || "solilu";

  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userName: actorRow.username,
    userDisplayName: actorRow.displayName,
    userID: new TextEncoder().encode(`solilu-actor-${actorRow.id}`),
    attestationType: "none",
    excludeCredentials: existingKeys.map((k) => ({
      id: k.id,
      transports: k.transports as AuthenticatorTransport[],
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: config.NODE_ENV === "production" ? "required" : "preferred",
    },
  });

  const challengeId = randomToken(16);
  await dbCtx.db
    .delete(webauthnChallenges)
    .where(lt(webauthnChallenges.expiresAt, new Date()));
  await dbCtx.db.insert(webauthnChallenges).values({
    id: challengeId,
    purpose: "registration",
    challenge: options.challenge,
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });

  return { challengeId, options };
}

export async function finishPasskeyRegistration(
  dbCtx: DatabaseContext,
  config: AppConfig,
  challengeId: string,
  response: RegistrationResponseJSON,
  label = "Passkey",
  setupToken?: string,
): Promise<{ credentialId: string; actorId: number }> {
  // Atomically consume the one-time challenge (prevents TOCTOU replay)
  const [challengeRow] = await dbCtx.db
    .delete(webauthnChallenges)
    .where(
      and(
        eq(webauthnChallenges.id, challengeId),
        eq(webauthnChallenges.purpose, "registration"),
        gt(webauthnChallenges.expiresAt, new Date()),
      ),
    )
    .returning();

  if (!challengeRow) {
    throw new Error("Registration challenge expired or invalid");
  }

  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    throw new Error("Actor not found");
  }

  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: config.APP_ORIGIN,
    expectedRPID: getRpId(config.APP_ORIGIN),
    requireUserVerification: config.NODE_ENV === "production",
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error("Passkey registration verification failed");
  }

  const { credential, credentialDeviceType, credentialBackedUp } =
    verification.registrationInfo;

  await dbCtx.db.transaction(async (tx) => {
    if (setupToken !== undefined) {
      const tokenHash = hashToken(setupToken);
      const consumed = await tx
        .update(setupTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(setupTokens.tokenHash, tokenHash),
            isNull(setupTokens.usedAt),
            gt(setupTokens.expiresAt, new Date()),
          ),
        )
        .returning();
      if (consumed.length === 0) {
        throw new Error("Setup token invalid or expired");
      }
    }

    await tx.insert(passkeys).values({
      id: credential.id,
      actorId: actorRow.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      transports: (credential.transports ?? []) as string[],
      label: label.trim().slice(0, 60) || "Passkey",
    });
  });

  return { credentialId: credential.id, actorId: actorRow.id };
}

export async function startPasskeyAuthentication(
  dbCtx: DatabaseContext,
  config: AppConfig,
) {
  const existingKeys = await dbCtx.db.select().from(passkeys);
  if (existingKeys.length === 0) {
    throw new Error("No Passkey registered yet. Run `pnpm cli init` to register one.");
  }

  const options = await generateAuthenticationOptions({
    rpID: getRpId(config.APP_ORIGIN),
    userVerification: config.NODE_ENV === "production" ? "required" : "preferred",
    allowCredentials: existingKeys.map((k) => ({
      id: k.id,
      transports: k.transports as AuthenticatorTransport[],
    })),
  });

  const challengeId = randomToken(16);
  await dbCtx.db
    .delete(webauthnChallenges)
    .where(lt(webauthnChallenges.expiresAt, new Date()));
  await dbCtx.db.insert(webauthnChallenges).values({
    id: challengeId,
    purpose: "authentication",
    challenge: options.challenge,
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });

  return { challengeId, options };
}

export async function finishPasskeyAuthentication(
  dbCtx: DatabaseContext,
  config: AppConfig,
  challengeId: string,
  response: AuthenticationResponseJSON,
): Promise<{ actorId: number }> {
  // Atomically consume the one-time challenge (prevents TOCTOU replay)
  const [challengeRow] = await dbCtx.db
    .delete(webauthnChallenges)
    .where(
      and(
        eq(webauthnChallenges.id, challengeId),
        eq(webauthnChallenges.purpose, "authentication"),
        gt(webauthnChallenges.expiresAt, new Date()),
      ),
    )
    .returning();

  if (!challengeRow) {
    throw new Error("Authentication challenge expired or invalid");
  }

  const [credRow] = await dbCtx.db
    .select()
    .from(passkeys)
    .where(eq(passkeys.id, response.id))
    .limit(1);

  if (!credRow) {
    throw new Error("Unknown Passkey credential");
  }

  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: config.APP_ORIGIN,
    expectedRPID: getRpId(config.APP_ORIGIN),
    requireUserVerification: config.NODE_ENV === "production",
    credential: {
      id: credRow.id,
      publicKey: new Uint8Array(Buffer.from(credRow.publicKey, "base64url")),
      counter: credRow.counter,
      transports: credRow.transports as AuthenticatorTransport[],
    },
  });

  if (!verification.verified) {
    throw new Error("Passkey authentication verification failed");
  }

  await dbCtx.db
    .update(passkeys)
    .set({
      counter: verification.authenticationInfo.newCounter,
      lastUsedAt: new Date(),
    })
    .where(eq(passkeys.id, credRow.id));

  return { actorId: credRow.actorId };
}
