import crypto from "node:crypto";

export interface EncryptedPayload {
  encryptedPrivateKey: string;
  iv: string;
  authTag: string;
}

export function deriveMasterKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}

export function encryptSecret(plaintext: string, masterKeyRaw: string): EncryptedPayload {
  const key = deriveMasterKey(masterKeyRaw);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedPrivateKey: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
  };
}

export function decryptSecret(payload: EncryptedPayload, masterKeyRaw: string): string {
  const key = deriveMasterKey(masterKeyRaw);
  const iv = Buffer.from(payload.iv, "base64");
  const authTag = Buffer.from(payload.authTag, "base64");
  const ciphertext = Buffer.from(payload.encryptedPrivateKey, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Produces an irreversible, domain-separated HMAC-SHA256 digest of a remote Actor URI
 * for anonymous Like deduplication & Undo/Delete cleanup without storing raw actor identities.
 */
export function hmacActorForLike(actorUri: string, masterKeyRaw: string): string {
  const key = deriveMasterKey(masterKeyRaw);
  return crypto
    .createHmac("sha256", key)
    .update(`solilu:like-actor:v1:${actorUri}`, "utf8")
    .digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function toPem(der: ArrayBuffer, label: "PUBLIC KEY" | "PRIVATE KEY"): string {
  const base64 = Buffer.from(der).toString("base64");
  const lines = base64.match(/.{1,64}/g)?.join("\n") ?? base64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----\n`;
}

function fromPem(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const buf = Buffer.from(body, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.length));
  out.set(buf);
  return out;
}

export type SupportedActorKeyAlgorithm = "RSASSA-PKCS1-v1_5" | "Ed25519";

export interface GeneratedActorKeyPem {
  algorithm: SupportedActorKeyAlgorithm;
  publicKeyPem: string;
  privateKeyPem: string;
}

export async function generateActorKeyPairPem(
  algorithm: SupportedActorKeyAlgorithm,
): Promise<GeneratedActorKeyPem> {
  let pair: CryptoKeyPair;
  if (algorithm === "RSASSA-PKCS1-v1_5") {
    pair = (await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
  } else {
    pair = (await globalThis.crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
  }

  const spki = await globalThis.crypto.subtle.exportKey("spki", pair.publicKey);
  const pkcs8 = await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return {
    algorithm,
    publicKeyPem: toPem(spki, "PUBLIC KEY"),
    privateKeyPem: toPem(pkcs8, "PRIVATE KEY"),
  };
}

export async function importActorKeyPairFromPem(
  algorithm: SupportedActorKeyAlgorithm,
  publicKeyPem: string,
  privateKeyPem: string,
): Promise<CryptoKeyPair> {
  const spki = fromPem(publicKeyPem);
  const pkcs8 = fromPem(privateKeyPem);

  if (algorithm === "RSASSA-PKCS1-v1_5") {
    const algo = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
    const [publicKey, privateKey] = await Promise.all([
      globalThis.crypto.subtle.importKey("spki", spki, algo, true, ["verify"]),
      globalThis.crypto.subtle.importKey("pkcs8", pkcs8, algo, true, ["sign"]),
    ]);
    return { publicKey, privateKey };
  }

  const algo = { name: "Ed25519" } as const;
  const [publicKey, privateKey] = await Promise.all([
    globalThis.crypto.subtle.importKey("spki", spki, algo, true, ["verify"]),
    globalThis.crypto.subtle.importKey("pkcs8", pkcs8, algo, true, ["sign"]),
  ]);
  return { publicKey, privateKey };
}
