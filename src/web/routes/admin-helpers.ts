import type { Context, Hono } from "hono";
import { uuidv7 } from "uuidv7";
import type { AppFederation } from "../../ap/federation.js";
import type { AdminVariables } from "../../auth/middleware.js";
import type { AppConfig } from "../../config.js";
import type { DatabaseContext } from "../../db/index.js";
import { actor } from "../../db/schema.js";
import { getAppLogger } from "../../logging.js";
import {
  ALLOWED_VIDEO_MIME_TYPES,
  isVideoMimeType,
  processUploadedImage,
  processUploadedVideo,
} from "../../media/processor.js";
import type { MediaStorage } from "../../media/storage.js";
import { decryptSecret, encryptSecret, type EncryptedPayload } from "../../security/crypto.js";
import { getOrDefaultSiteSettings } from "./public.js";

export type AdminHono = Hono<{ Variables: AdminVariables }>;

export interface AdminRouteDeps {
  dbCtx: DatabaseContext;
  config: AppConfig;
  federation: AppFederation;
  mediaStorage: MediaStorage;
  remoteFollowFetch?: typeof fetch;
  validateRemoteFollowUrl?: (url: string) => Promise<unknown>;
}

export const adminLogger = getAppLogger("admin");

export const DOMAIN_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;
export const SIMPLE_EMAIL_REGEX = /^[^\s@?&#/\\]+@[^\s@?&#/\\]+\.[^\s@?&#/\\]+$/;
export const MAX_LEGAL_MARKDOWN_LEN = 50_000;
export const DIRECT_GCS_UPLOAD_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MiB (safely below Cloud Run 32 MiB limit)
export const UPLOADED_MEDIA_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

const SAFE_VIDEO_STORAGE_KEY_REGEX = /^posts\/[a-zA-Z0-9_-]+\.(mp4|webm)$/;
const SAFE_POSTER_STORAGE_KEY_REGEX = /^posts\/[a-zA-Z0-9_-]+\.webp$/;

export interface DirectUploadTicketPayload {
  v: 1;
  kind: "direct-upload-ticket";
  actorId: number;
  exp: number;
  storagePath: string;
  mediaType: "video/mp4" | "video/webm";
}

export interface UploadedMediaTokenPayload {
  v: 1;
  actorId: number;
  exp: number;
  storagePath: string;
  publicUrl: string;
  mediaType: "video/mp4" | "video/webm";
  width: number;
  height: number;
  blurhash: string | null;
  posterStoragePath: string | null;
  posterUrl: string | null;
}

export interface PreUploadedAttachment {
  payload: UploadedMediaTokenPayload;
  alt: string;
}

export interface StoredPostAttachmentInput {
  storagePath: string;
  publicUrl: string;
  mediaType: string;
  altText: string;
  width: number;
  height: number;
  blurhash: string | null;
  posterStoragePath?: string | null;
  posterUrl?: string | null;
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function firstStr(val: unknown): string {
  if (Array.isArray(val)) return String(val[0] ?? "");
  return String(val ?? "");
}

export function strList(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v ?? ""));
  if (val !== undefined) return [String(val ?? "")];
  return [];
}

function encodeEncryptedJsonToken(payload: unknown, encryptionKey: string): string {
  const encrypted = encryptSecret(JSON.stringify(payload), encryptionKey);
  return Buffer.from(JSON.stringify(encrypted), "utf8").toString("base64url");
}

function decodeEncryptedJsonToken(token: string, encryptionKey: string): unknown | null {
  try {
    const raw = Buffer.from(token, "base64url").toString("utf8");
    const encrypted = JSON.parse(raw) as EncryptedPayload;
    if (
      !encrypted ||
      typeof encrypted.encryptedPrivateKey !== "string" ||
      typeof encrypted.iv !== "string" ||
      typeof encrypted.authTag !== "string"
    ) {
      return null;
    }
    const plaintext = decryptSecret(encrypted, encryptionKey);
    return JSON.parse(plaintext);
  } catch {
    return null;
  }
}

export function encodeDirectUploadTicket(
  payload: DirectUploadTicketPayload,
  encryptionKey: string,
): string {
  return encodeEncryptedJsonToken(payload, encryptionKey);
}

export function decodeDirectUploadTicket(
  ticket: string,
  expectedActorId: number,
  encryptionKey: string,
): DirectUploadTicketPayload | null {
  const data = decodeEncryptedJsonToken(ticket, encryptionKey) as Partial<DirectUploadTicketPayload> | null;
  if (
    !data ||
    data.v !== 1 ||
    data.kind !== "direct-upload-ticket" ||
    data.actorId !== expectedActorId ||
    typeof data.exp !== "number" ||
    data.exp < Date.now() ||
    typeof data.storagePath !== "string" ||
    !SAFE_VIDEO_STORAGE_KEY_REGEX.test(data.storagePath) ||
    (data.mediaType !== "video/mp4" && data.mediaType !== "video/webm")
  ) {
    return null;
  }
  return data as DirectUploadTicketPayload;
}

export function encodeUploadedMediaToken(
  payload: UploadedMediaTokenPayload,
  encryptionKey: string,
): string {
  return encodeEncryptedJsonToken(payload, encryptionKey);
}

export function decodeUploadedMediaToken(
  token: string,
  expectedActorId: number,
  encryptionKey: string,
): UploadedMediaTokenPayload | null {
  const data = decodeEncryptedJsonToken(token, encryptionKey) as Partial<UploadedMediaTokenPayload> | null;
  if (
    !data ||
    data.v !== 1 ||
    data.actorId !== expectedActorId ||
    typeof data.exp !== "number" ||
    data.exp < Date.now() ||
    typeof data.storagePath !== "string" ||
    !SAFE_VIDEO_STORAGE_KEY_REGEX.test(data.storagePath) ||
    typeof data.publicUrl !== "string" ||
    typeof data.mediaType !== "string" ||
    !ALLOWED_VIDEO_MIME_TYPES.has(data.mediaType) ||
    typeof data.width !== "number" ||
    data.width <= 0 ||
    typeof data.height !== "number" ||
    data.height <= 0
  ) {
    return null;
  }
  if (
    data.posterStoragePath !== null &&
    (typeof data.posterStoragePath !== "string" ||
      !SAFE_POSTER_STORAGE_KEY_REGEX.test(data.posterStoragePath))
  ) {
    return null;
  }
  return data as UploadedMediaTokenPayload;
}

export function normalizeDomainInput(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const host = new URL(withScheme).hostname.toLowerCase();
    return DOMAIN_REGEX.test(host) ? host : "";
  } catch {
    return "";
  }
}

export function extractManagedMediaKey(
  publicUrl: string | null | undefined,
  config: AppConfig,
  allowedPrefix: "profile/" | "site/",
): string | null {
  if (!publicUrl) return null;
  let key: string | null = null;
  const localPrefix = `${config.APP_ORIGIN}/media/`;
  if (publicUrl.startsWith(localPrefix)) {
    key = publicUrl.slice(localPrefix.length);
  } else if (config.MEDIA_BACKEND === "gcs" && config.GCS_BUCKET_NAME) {
    const gcsBase = (
      config.GCS_PUBLIC_BASE_URL ?? `https://storage.googleapis.com/${config.GCS_BUCKET_NAME}`
    ).replace(/\/+$/, "");
    if (publicUrl.startsWith(`${gcsBase}/`)) {
      key = publicUrl.slice(gcsBase.length + 1);
    }
  }
  return key && key.startsWith(allowedPrefix) ? key : null;
}

export async function resolveAdminPageBase(
  c: Context<{ Variables: AdminVariables }>,
  dbCtx: DatabaseContext,
) {
  const base = c.get("adminPageBase");
  if (base) {
    return base;
  }
  const [settings, [actorRow]] = await Promise.all([
    getOrDefaultSiteSettings(dbCtx),
    dbCtx.db.select().from(actor).limit(1),
  ]);
  return { settings, actorRow: actorRow ?? null };
}

export function collectPreUploadedStorageKeys(items: PreUploadedAttachment[]): string[] {
  const keys: string[] = [];
  for (const pre of items) {
    keys.push(pre.payload.storagePath);
    if (pre.payload.posterStoragePath) {
      keys.push(pre.payload.posterStoragePath);
    }
  }
  return keys;
}

export async function deleteStorageKeysQuietly(
  mediaStorage: MediaStorage,
  keys: string[],
): Promise<void> {
  if (keys.length === 0) return;
  await Promise.allSettled(keys.map((k) => mediaStorage.delete(k)));
}

export async function parsePreUploadedAttachments(
  form: Record<string, unknown>,
  actorId: number,
  encryptionKey: string,
  mediaStorage: MediaStorage,
): Promise<{ ok: true; items: PreUploadedAttachment[] } | { ok: false }> {
  const rawTokens = strList(form.uploaded_media_tokens);
  const rawTokenAlts = strList(form.uploaded_media_alts);
  const items: PreUploadedAttachment[] = [];
  const seenPaths = new Set<string>();

  for (let i = 0; i < rawTokens.length && items.length < 4; i++) {
    const tokenStr = rawTokens[i]?.trim();
    if (!tokenStr) continue;
    const decoded = decodeUploadedMediaToken(tokenStr, actorId, encryptionKey);
    if (!decoded) {
      await deleteStorageKeysQuietly(mediaStorage, collectPreUploadedStorageKeys(items));
      return { ok: false };
    }
    if (seenPaths.has(decoded.storagePath)) continue;
    seenPaths.add(decoded.storagePath);
    items.push({ payload: decoded, alt: rawTokenAlts[i] ?? "" });
  }

  return { ok: true, items };
}

export function extractPairedDirectMediaFiles(
  form: Record<string, unknown>,
  maxSlots: number,
): Array<{ file: File; alt: string }> {
  const rawMediaFields = [
    ...(Array.isArray(form.images) ? form.images : form.images ? [form.images] : []),
    ...(Array.isArray(form.image) ? form.image : form.image ? [form.image] : []),
    ...(Array.isArray(form.media) ? form.media : form.media ? [form.media] : []),
  ];
  const rawAlts =
    form.image_alts !== undefined
      ? strList(form.image_alts)
      : form.image_alt !== undefined
        ? [firstStr(form.image_alt)]
        : [];

  const paired: Array<{ file: File; alt: string }> = [];
  for (let i = 0; i < rawMediaFields.length && paired.length < maxSlots; i++) {
    const candidate = rawMediaFields[i];
    if (candidate instanceof File && candidate.size > 0) {
      paired.push({ file: candidate, alt: rawAlts[i] ?? "" });
    }
  }
  return paired;
}

export interface ProcessedDirectFile {
  buffer: Buffer;
  mediaType: string;
  extension: string;
  width: number;
  height: number;
  blurhash: string | null;
  alt: string;
}

export async function processDirectMediaFiles(
  pairedFiles: Array<{ file: File; alt: string }>,
): Promise<ProcessedDirectFile[]> {
  return await Promise.all(
    pairedFiles.map(async ({ file, alt }) => {
      const rawBuf = Buffer.from(await file.arrayBuffer());
      if (isVideoMimeType(file.type)) {
        const processed = await processUploadedVideo(rawBuf, file.type);
        return {
          buffer: processed.buffer,
          mediaType: processed.mediaType,
          extension: processed.extension,
          width: processed.width,
          height: processed.height,
          blurhash: null,
          alt,
        };
      }
      const processed = await processUploadedImage(rawBuf, file.type);
      return {
        buffer: processed.buffer,
        mediaType: processed.mediaType,
        extension: processed.extension,
        width: processed.width,
        height: processed.height,
        blurhash: processed.blurhash,
        alt,
      };
    }),
  );
}

export async function storeProcessedAndPreUploadedMedia(
  mediaStorage: MediaStorage,
  processedFiles: ProcessedDirectFile[],
  preUploaded: PreUploadedAttachment[],
): Promise<{ attachments: StoredPostAttachmentInput[]; uploadedKeys: string[] }> {
  const uploadedKeys = collectPreUploadedStorageKeys(preUploaded);
  try {
    const storedDirect = await Promise.all(
      processedFiles.map(async (item) => {
        const storageKey = `posts/${uuidv7()}.${item.extension}`;
        const stored = await mediaStorage.put(storageKey, item.buffer, item.mediaType);
        uploadedKeys.push(stored.storagePath);
        return {
          storagePath: stored.storagePath,
          publicUrl: stored.publicUrl,
          mediaType: item.mediaType,
          altText: item.alt,
          width: item.width,
          height: item.height,
          blurhash: item.blurhash,
        } satisfies StoredPostAttachmentInput;
      }),
    );

    const attachments: StoredPostAttachmentInput[] = [
      ...storedDirect,
      ...preUploaded.map(({ payload, alt }) => ({
        storagePath: payload.storagePath,
        publicUrl: payload.publicUrl,
        mediaType: payload.mediaType,
        altText: alt,
        width: payload.width,
        height: payload.height,
        blurhash: payload.blurhash,
        posterStoragePath: payload.posterStoragePath,
        posterUrl: payload.posterUrl,
      })),
    ];

    return { attachments, uploadedKeys };
  } catch (err) {
    await deleteStorageKeysQuietly(mediaStorage, uploadedKeys);
    throw err;
  }
}
