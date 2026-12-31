import { uuidv7 } from "uuidv7";
import { verifyCsrfRequest } from "../../auth/session.js";
import { actor } from "../../db/schema.js";
import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_VIDEO_UPLOAD_BYTES,
  processUploadedImage,
  processUploadedVideo,
} from "../../media/processor.js";
import { inspectMp4RangeReader } from "../../media/video-mp4.js";
import { inspectWebmPrefix } from "../../media/video-webm.js";
import {
  adminLogger,
  decodeDirectUploadTicket,
  DIRECT_GCS_UPLOAD_THRESHOLD_BYTES,
  encodeDirectUploadTicket,
  encodeUploadedMediaToken,
  UPLOADED_MEDIA_TOKEN_TTL_MS,
  type AdminHono,
  type AdminRouteDeps,
  type UploadedMediaTokenPayload,
} from "./admin-helpers.js";

export function registerAdminMediaRoutes(adminApp: AdminHono, deps: AdminRouteDeps): void {
  const { dbCtx, config, mediaStorage } = deps;

  adminApp.post("/media/video/init", async (c) => {
    const session = c.get("adminSession");
    if (!verifyCsrfRequest(c, config, session)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      contentType?: unknown;
      size?: unknown;
      preferDirect?: unknown;
    };
    const contentType =
      typeof body.contentType === "string" ? body.contentType.trim().toLowerCase() : "";
    const size = typeof body.size === "number" ? body.size : Number(body.size);

    if (!ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
      return c.json({ error: "Unsupported video MIME type (expected MP4 or WebM)" }, 400);
    }
    if (!Number.isFinite(size) || size <= 0 || size > MAX_VIDEO_UPLOAD_BYTES) {
      return c.json(
        { error: `Video size must be between 1 byte and ${MAX_VIDEO_UPLOAD_BYTES} bytes` },
        400,
      );
    }

    const ext = contentType === "video/webm" ? "webm" : "mp4";
    const useDirectGcs =
      config.MEDIA_BACKEND === "gcs" &&
      typeof mediaStorage.createDirectUploadUrl === "function" &&
      (size > DIRECT_GCS_UPLOAD_THRESHOLD_BYTES || body.preferDirect === true);

    if (useDirectGcs) {
      try {
        const storageKey = `posts/${uuidv7()}.${ext}`;
        const target = await mediaStorage.createDirectUploadUrl!(
          storageKey,
          contentType,
          config.APP_ORIGIN,
        );
        const uploadTicket = encodeDirectUploadTicket(
          {
            v: 1,
            kind: "direct-upload-ticket",
            actorId: session.actorId,
            exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
            storagePath: target.storagePath,
            mediaType: contentType as "video/mp4" | "video/webm",
          },
          config.APP_ENCRYPTION_KEY,
        );
        return c.json({
          mode: "direct-gcs" as const,
          uploadUrl: target.uploadUrl,
          uploadTicket,
          storagePath: target.storagePath,
          publicUrl: target.publicUrl,
        });
      } catch (err) {
        adminLogger.error("Failed to create direct GCS video upload session: {error}", {
          error: err,
        });
        if (size > DIRECT_GCS_UPLOAD_THRESHOLD_BYTES) {
          return c.json({ error: "Failed to initialize direct GCS video upload" }, 500);
        }
        // Fall back to server upload for videos small enough for Cloud Run
      }
    }

    return c.json({
      mode: "server" as const,
      uploadUrl: "/admin/media/video/upload",
    });
  });

  adminApp.post("/media/video/upload", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    const submittedCsrf = typeof form.csrf_token === "string" ? form.csrf_token : undefined;
    if (!verifyCsrfRequest(c, config, session, submittedCsrf)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const videoFile = form.video;
    if (!(videoFile instanceof File) || videoFile.size === 0) {
      return c.json({ error: "Missing video file" }, 400);
    }

    let processedVideo: Awaited<ReturnType<typeof processUploadedVideo>>;
    try {
      const rawBuf = Buffer.from(await videoFile.arrayBuffer());
      processedVideo = await processUploadedVideo(rawBuf, videoFile.type);
    } catch (err) {
      adminLogger.warn("Video upload validation failed: {error}", { error: err });
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid video file" },
        400,
      );
    }

    let processedPoster: Awaited<ReturnType<typeof processUploadedImage>> | null = null;
    if (form.poster instanceof File && form.poster.size > 0) {
      try {
        const posterBuf = Buffer.from(await form.poster.arrayBuffer());
        processedPoster = await processUploadedImage(posterBuf, form.poster.type);
      } catch (err) {
        adminLogger.warn("Ignoring invalid video poster image: {error}", { error: err });
      }
    }

    const uploadedKeys: string[] = [];
    try {
      const videoKey = `posts/${uuidv7()}.${processedVideo.extension}`;
      const storedVideo = await mediaStorage.put(
        videoKey,
        processedVideo.buffer,
        processedVideo.mediaType,
      );
      uploadedKeys.push(storedVideo.storagePath);

      let posterStoragePath: string | null = null;
      let posterUrl: string | null = null;
      let blurhash: string | null = null;

      if (processedPoster) {
        const posterKey = `posts/${uuidv7()}.${processedPoster.extension}`;
        const storedPoster = await mediaStorage.put(
          posterKey,
          processedPoster.buffer,
          processedPoster.mediaType,
        );
        uploadedKeys.push(storedPoster.storagePath);
        posterStoragePath = storedPoster.storagePath;
        posterUrl = storedPoster.publicUrl;
        blurhash = processedPoster.blurhash;
      }

      const payload: UploadedMediaTokenPayload = {
        v: 1,
        actorId: session.actorId,
        exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
        storagePath: storedVideo.storagePath,
        publicUrl: storedVideo.publicUrl,
        mediaType: processedVideo.mediaType,
        width: processedVideo.width,
        height: processedVideo.height,
        blurhash,
        posterStoragePath,
        posterUrl,
      };

      const token = encodeUploadedMediaToken(payload, config.APP_ENCRYPTION_KEY);
      return c.json({
        token,
        publicUrl: payload.publicUrl,
        posterUrl: payload.posterUrl,
        mediaType: payload.mediaType,
        width: payload.width,
        height: payload.height,
      });
    } catch (err) {
      await Promise.allSettled(uploadedKeys.map((k) => mediaStorage.delete(k)));
      adminLogger.error("Failed to store uploaded video: {error}", { error: err });
      return c.json({ error: "Failed to store uploaded video" }, 500);
    }
  });

  adminApp.post("/media/video/complete", async (c) => {
    const session = c.get("adminSession");
    const form = await c.req.parseBody();
    const submittedCsrf = typeof form.csrf_token === "string" ? form.csrf_token : undefined;
    if (!verifyCsrfRequest(c, config, session, submittedCsrf)) {
      return c.json({ error: "Invalid CSRF token" }, 403);
    }

    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") {
      return c.json({ error: "Posting is currently paused" }, 409);
    }

    const rawTicket = String(form.upload_ticket ?? "").trim();
    const ticket = decodeDirectUploadTicket(
      rawTicket,
      session.actorId,
      config.APP_ENCRYPTION_KEY,
    );
    if (!ticket) {
      return c.json({ error: "Invalid or expired upload ticket" }, 400);
    }
    const { storagePath, mediaType } = ticket;

    if (!mediaStorage.getObjectInfo || !mediaStorage.readRange) {
      return c.json({ error: "Direct upload verification is not supported by storage backend" }, 400);
    }

    const info = await mediaStorage.getObjectInfo(storagePath);
    if (!info || info.size <= 0 || info.size > MAX_VIDEO_UPLOAD_BYTES) {
      await mediaStorage.delete(storagePath).catch(() => {});
      return c.json({ error: "Uploaded video is missing or exceeds size limit" }, 400);
    }

    let width = 0;
    let height = 0;
    try {
      if (mediaType === "video/mp4") {
        const inspected = await inspectMp4RangeReader({
          size: info.size,
          async read(start: number, end: number): Promise<Uint8Array> {
            const chunk = await mediaStorage.readRange!(storagePath, start, end);
            if (!chunk) throw new Error("Failed to read MP4 byte range from storage");
            return chunk;
          },
        });
        if (inspected.hasMetadata) {
          throw new Error("MP4 still contains unstripped metadata boxes");
        }
        width = inspected.width;
        height = inspected.height;
      } else {
        const prefixLen = Math.min(info.size, 256 * 1024);
        const prefix = await mediaStorage.readRange(storagePath, 0, prefixLen);
        if (!prefix) throw new Error("Failed to read WebM prefix from storage");
        const inspected = inspectWebmPrefix(prefix);
        if (inspected.hasMetadata) {
          throw new Error("WebM still contains unstripped metadata elements");
        }
        width = inspected.width;
        height = inspected.height;
      }
    } catch (err) {
      await mediaStorage.delete(storagePath).catch(() => {});
      adminLogger.warn("Direct video upload verification failed: {error}", { error: err });
      return c.json(
        { error: err instanceof Error ? err.message : "Invalid uploaded video" },
        400,
      );
    }

    let posterStoragePath: string | null = null;
    let posterUrl: string | null = null;
    let blurhash: string | null = null;

    if (form.poster instanceof File && form.poster.size > 0) {
      try {
        const posterBuf = Buffer.from(await form.poster.arrayBuffer());
        const processedPoster = await processUploadedImage(posterBuf, form.poster.type);
        const posterKey = `posts/${uuidv7()}.${processedPoster.extension}`;
        const storedPoster = await mediaStorage.put(
          posterKey,
          processedPoster.buffer,
          processedPoster.mediaType,
        );
        posterStoragePath = storedPoster.storagePath;
        posterUrl = storedPoster.publicUrl;
        blurhash = processedPoster.blurhash;
      } catch (err) {
        adminLogger.warn("Ignoring invalid poster image on direct video upload: {error}", {
          error: err,
        });
      }
    }

    const payload: UploadedMediaTokenPayload = {
      v: 1,
      actorId: session.actorId,
      exp: Date.now() + UPLOADED_MEDIA_TOKEN_TTL_MS,
      storagePath,
      publicUrl: info.publicUrl,
      mediaType,
      width,
      height,
      blurhash,
      posterStoragePath,
      posterUrl,
    };

    const token = encodeUploadedMediaToken(payload, config.APP_ENCRYPTION_KEY);
    return c.json({
      token,
      publicUrl: payload.publicUrl,
      posterUrl: payload.posterUrl,
      mediaType: payload.mediaType,
      width: payload.width,
      height: payload.height,
    });
  });
}
