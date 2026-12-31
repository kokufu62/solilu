import fs from "node:fs/promises";
import path from "node:path";
import { Storage } from "@google-cloud/storage";
import type { AppConfig } from "../config.js";

export interface StoredMedia {
  storagePath: string;
  publicUrl: string;
}

export interface DirectUploadTarget {
  uploadUrl: string;
  storagePath: string;
  publicUrl: string;
}

export interface MediaStorage {
  put(key: string, buffer: Buffer, contentType: string): Promise<StoredMedia>;
  getLocalFile?(storagePath: string): Promise<Buffer | null>;
  getLocalFilePath?(storagePath: string): string | null;
  createDirectUploadUrl?(
    key: string,
    contentType: string,
    origin: string,
  ): Promise<DirectUploadTarget>;
  getObjectInfo?(storagePath: string): Promise<{ size: number; publicUrl: string } | null>;
  readRange?(storagePath: string, start: number, end: number): Promise<Uint8Array | null>;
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

  getLocalFilePath(storagePath: string): string | null {
    const resolved = this.#resolveContainedPath(storagePath);
    return resolved ? resolved.fullPath : null;
  }

  async getObjectInfo(storagePath: string): Promise<{ size: number; publicUrl: string } | null> {
    const resolved = this.#resolveContainedPath(storagePath);
    if (!resolved) return null;
    try {
      const st = await fs.stat(resolved.fullPath);
      if (!st.isFile()) return null;
      return {
        size: st.size,
        publicUrl: `${this.#origin}/media/${resolved.safeKey}`,
      };
    } catch {
      return null;
    }
  }

  async readRange(storagePath: string, start: number, end: number): Promise<Uint8Array | null> {
    const resolved = this.#resolveContainedPath(storagePath);
    if (!resolved || end <= start || start < 0) return null;
    let fh: fs.FileHandle | null = null;
    try {
      fh = await fs.open(resolved.fullPath, "r");
      const length = end - start;
      const buf = Buffer.alloc(length);
      let totalRead = 0;
      while (totalRead < length) {
        const { bytesRead } = await fh.read(buf, totalRead, length - totalRead, start + totalRead);
        if (bytesRead <= 0) break;
        totalRead += bytesRead;
      }
      return buf.subarray(0, totalRead);
    } catch {
      return null;
    } finally {
      await fh?.close();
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
      resumable: buffer.length > 5 * 1024 * 1024,
      metadata: {
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
    return {
      storagePath: safeKey,
      publicUrl: `${this.#publicBaseUrl}/${safeKey}`,
    };
  }

  async createDirectUploadUrl(
    key: string,
    contentType: string,
    origin: string,
  ): Promise<DirectUploadTarget> {
    const safeKey = validateStorageKey(key);
    if (!safeKey) {
      throw new Error("Invalid media storage key");
    }
    const file = this.#storage.bucket(this.#bucketName).file(safeKey);
    const [uploadUrl] = await file.createResumableUpload({
      origin,
      metadata: {
        contentType,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
    return {
      uploadUrl,
      storagePath: safeKey,
      publicUrl: `${this.#publicBaseUrl}/${safeKey}`,
    };
  }

  async getObjectInfo(storagePath: string): Promise<{ size: number; publicUrl: string } | null> {
    const safeKey = validateStorageKey(storagePath);
    if (!safeKey) return null;
    try {
      const [metadata] = await this.#storage.bucket(this.#bucketName).file(safeKey).getMetadata();
      const size = Number(metadata.size ?? 0);
      if (!Number.isFinite(size) || size <= 0) return null;
      return {
        size,
        publicUrl: `${this.#publicBaseUrl}/${safeKey}`,
      };
    } catch {
      return null;
    }
  }

  async readRange(storagePath: string, start: number, end: number): Promise<Uint8Array | null> {
    const safeKey = validateStorageKey(storagePath);
    if (!safeKey || end <= start || start < 0) return null;
    try {
      const [buf] = await this.#storage
        .bucket(this.#bucketName)
        .file(safeKey)
        .download({ start, end: end - 1 });
      return buf;
    } catch {
      return null;
    }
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
