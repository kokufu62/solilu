import fs from "node:fs/promises";
import path from "node:path";
import { Storage } from "@google-cloud/storage";
import type { AppConfig } from "../config.js";

export interface StoredMedia {
  storagePath: string;
  publicUrl: string;
}

export interface MediaStorage {
  put(key: string, buffer: Buffer, contentType: string): Promise<StoredMedia>;
  getLocalFile?(storagePath: string): Promise<Buffer | null>;
  delete(storagePath: string): Promise<void>;
}

const SAFE_STORAGE_KEY_REGEX = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9._-]+)*$/;

function validateStorageKey(rawKey: string): string | null {
  if (!rawKey || rawKey.includes("\0") || rawKey.includes("\\") || rawKey.startsWith("/")) {
    return null;
  }
  if (!SAFE_STORAGE_KEY_REGEX.test(rawKey)) {
    return null;
  }
  const segments = rawKey.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || seg.includes(".."))) {
    return null;
  }
  return rawKey;
}

export class LocalMediaStorage implements MediaStorage {
  readonly #baseDir: string;
  readonly #baseDirWithSep: string;
  readonly #origin: string;

  constructor(baseDir: string, origin: string) {
    this.#baseDir = path.resolve(baseDir);
    this.#baseDirWithSep = this.#baseDir.endsWith(path.sep)
      ? this.#baseDir
      : `${this.#baseDir}${path.sep}`;
    this.#origin = origin;
  }

  #resolveContainedPath(storagePath: string): { safeKey: string; fullPath: string } | null {
    const safeKey = validateStorageKey(storagePath);
    if (!safeKey) return null;
    const fullPath = path.resolve(this.#baseDir, safeKey);
    if (!fullPath.startsWith(this.#baseDirWithSep)) {
      return null;
    }
    return { safeKey, fullPath };
  }

  async put(key: string, buffer: Buffer, _contentType: string): Promise<StoredMedia> {
    const resolved = this.#resolveContainedPath(key);
    if (!resolved) {
      throw new Error("Invalid media storage key");
    }
    await fs.mkdir(path.dirname(resolved.fullPath), { recursive: true });
    await fs.writeFile(resolved.fullPath, buffer);
    return {
      storagePath: resolved.safeKey,
      publicUrl: `${this.#origin}/media/${resolved.safeKey}`,
    };
  }

  async getLocalFile(storagePath: string): Promise<Buffer | null> {
    const resolved = this.#resolveContainedPath(storagePath);
    if (!resolved) return null;
    try {
      return await fs.readFile(resolved.fullPath);
    } catch {
      return null;
    }
  }

  async delete(storagePath: string): Promise<void> {
    const resolved = this.#resolveContainedPath(storagePath);
    if (!resolved) return;
    try {
      await fs.unlink(resolved.fullPath);
    } catch {
      // ignore already deleted
    }
  }
}

export class GcsMediaStorage implements MediaStorage {
  readonly #storage: Storage;
  readonly #bucketName: string;
  readonly #publicBaseUrl: string;

  constructor(bucketName: string, publicBaseUrl?: string) {
    this.#storage = new Storage();
    this.#bucketName = bucketName;
    this.#publicBaseUrl = (
      publicBaseUrl ?? `https://storage.googleapis.com/${bucketName}`
    ).replace(/\/+$/, "");
  }

  async put(key: string, buffer: Buffer, contentType: string): Promise<StoredMedia> {
    const safeKey = validateStorageKey(key);
    if (!safeKey) {
      throw new Error("Invalid media storage key");
    }
    const file = this.#storage.bucket(this.#bucketName).file(safeKey);
    await file.save(buffer, {
      contentType,
      resumable: false,
      metadata: {
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
    return {
      storagePath: safeKey,
      publicUrl: `${this.#publicBaseUrl}/${safeKey}`,
    };
  }

  async delete(storagePath: string): Promise<void> {
    const safeKey = validateStorageKey(storagePath);
    if (!safeKey) return;
    try {
      await this.#storage.bucket(this.#bucketName).file(safeKey).delete({
        ignoreNotFound: true,
      });
    } catch {
      // ignore
    }
  }
}

export function createMediaStorage(config: AppConfig): MediaStorage {
  if (config.MEDIA_BACKEND === "gcs") {
    return new GcsMediaStorage(config.GCS_BUCKET_NAME!, config.GCS_PUBLIC_BASE_URL);
  }
  return new LocalMediaStorage(config.LOCAL_MEDIA_DIR, config.APP_ORIGIN);
}
