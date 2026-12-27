import { encode as encodeBlurhash } from "blurhash";
import sharp from "sharp";
import { sanitizeMp4Buffer } from "./video-mp4.js";
import { sanitizeWebmBuffer } from "./video-webm.js";

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
]);

export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB
const MAX_DIMENSION = 2048;

export function isVideoMimeType(mime?: string | null): boolean {
  return Boolean(mime && ALLOWED_VIDEO_MIME_TYPES.has(mime.toLowerCase()));
}

export function isImageMimeType(mime?: string | null): boolean {
  return Boolean(mime && ALLOWED_IMAGE_MIME_TYPES.has(mime.toLowerCase()));
}

export interface ProcessedImage {
  buffer: Buffer;
  mediaType: string;
  extension: string;
  width: number;
  height: number;
  blurhash: string;
}

export interface ProcessedVideo {
  buffer: Buffer;
  mediaType: "video/mp4" | "video/webm";
  extension: "mp4" | "webm";
  width: number;
  height: number;
}

/**
 * Validates and re-encodes an uploaded image, stripping ALL EXIF, GPS, XMP, and IPTC metadata.
 * Applies EXIF orientation before stripping so portrait photos remain upright.
 */
export async function processUploadedImage(
  inputBuffer: Buffer,
  declaredMimeType?: string,
): Promise<ProcessedImage> {
  if (inputBuffer.length === 0) {
    throw new Error("Uploaded image is empty");
  }
  if (inputBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error(`Uploaded image exceeds maximum size of ${MAX_IMAGE_UPLOAD_BYTES} bytes`);
  }
  if (declaredMimeType && !ALLOWED_IMAGE_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
    throw new Error(`Unsupported image MIME type: ${declaredMimeType}`);
  }

  const probe = await sharp(inputBuffer, { limitInputPixels: 40_000_000 }).metadata();
  if (!probe.format || !["jpeg", "png", "webp", "avif", "gif"].includes(probe.format)) {
    throw new Error(`Unsupported or unrecognized image format: ${probe.format ?? "unknown"}`);
  }

  const pipeline = sharp(inputBuffer, { limitInputPixels: 40_000_000 })
    .rotate() // auto-orient based on EXIF before metadata is discarded
    .resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: "inside",
      withoutEnlargement: true,
    });

  // Output without keepMetadata() / withMetadata() => strips all EXIF, GPS, ICC, XMP, IPTC
  const outputBuffer = await pipeline.webp({ quality: 85 }).toBuffer();
  const outMeta = await sharp(outputBuffer).metadata();
  const width = outMeta.width ?? 1;
  const height = outMeta.height ?? 1;

  // Compute compact BlurHash from a small 32px thumbnail
  const thumb = await sharp(outputBuffer)
    .resize(32, 32, { fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const hash = encodeBlurhash(
    new Uint8ClampedArray(thumb.data),
    thumb.info.width,
    thumb.info.height,
    4,
    3,
  );

  return {
    buffer: outputBuffer,
    mediaType: "image/webp",
    extension: "webp",
    width,
    height,
    blurhash: hash,
  };
}

export interface ProcessedSiteIcon {
  png192: Buffer;
  png512: Buffer;
}

/**
 * Validates and re-encodes an uploaded server icon into square 192x192 and 512x512 PNGs,
 * stripping ALL EXIF, GPS, XMP, and IPTC metadata.
 */
export async function processUploadedSiteIcon(
  inputBuffer: Buffer,
  declaredMimeType?: string,
  options: { fit?: "cover" | "contain" } = {},
): Promise<ProcessedSiteIcon> {
  if (inputBuffer.length === 0) {
    throw new Error("Uploaded icon is empty");
  }
  if (inputBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error(`Uploaded icon exceeds maximum size of ${MAX_IMAGE_UPLOAD_BYTES} bytes`);
  }
  if (declaredMimeType && !ALLOWED_IMAGE_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
    throw new Error(`Unsupported image MIME type: ${declaredMimeType}`);
  }

  const probe = await sharp(inputBuffer, { limitInputPixels: 40_000_000 }).metadata();
  if (!probe.format || !["jpeg", "png", "webp", "avif", "gif"].includes(probe.format)) {
    throw new Error(`Unsupported or unrecognized image format: ${probe.format ?? "unknown"}`);
  }

  const fit = options.fit ?? "cover";
  const resizeOpts =
    fit === "contain"
      ? ({ fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } } as const)
      : ({ fit: "cover", position: "centre" } as const);

  const [png192, png512] = await Promise.all([
    sharp(inputBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(192, 192, resizeOpts)
      .png({ compressionLevel: 9 })
      .toBuffer(),
    sharp(inputBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(512, 512, resizeOpts)
      .png({ compressionLevel: 9 })
      .toBuffer(),
  ]);

  return { png192, png512 };
}

function detectVideoFormat(input: Buffer): "mp4" | "webm" | null {
  if (input.length >= 12 && input.subarray(4, 8).toString("latin1") === "ftyp") {
    return "mp4";
  }
  if (
    input.length >= 4 &&
    input[0] === 0x1a &&
    input[1] === 0x45 &&
    input[2] === 0xdf &&
    input[3] === 0xa3
  ) {
    return "webm";
  }
  return null;
}

/**
 * Validates and sanitizes an uploaded MP4 or WebM video without lossy re-encoding:
 * - MP4: strips metadata boxes (meta/udta/uuid/etc.), non-AV tracks, timestamps, and applies +faststart
 * - WebM: validates webm DocType & video track, overwrites metadata elements with EBML Void
 */
export async function processUploadedVideo(
  inputBuffer: Buffer,
  declaredMimeType?: string,
): Promise<ProcessedVideo> {
  if (inputBuffer.length === 0) {
    throw new Error("Uploaded video is empty");
  }
  if (inputBuffer.length > MAX_VIDEO_UPLOAD_BYTES) {
    throw new Error(`Uploaded video exceeds maximum size of ${MAX_VIDEO_UPLOAD_BYTES} bytes`);
  }
  const normalizedMime = declaredMimeType?.toLowerCase();
  if (normalizedMime && !ALLOWED_VIDEO_MIME_TYPES.has(normalizedMime)) {
    throw new Error(`Unsupported video MIME type: ${declaredMimeType}`);
  }

  const detected = detectVideoFormat(inputBuffer);
  if (!detected) {
    throw new Error("Unsupported or unrecognized video container format (expected MP4 or WebM)");
  }
  if (normalizedMime === "video/mp4" && detected !== "mp4") {
    throw new Error("Declared video/mp4 does not match container signature");
  }
  if (normalizedMime === "video/webm" && detected !== "webm") {
    throw new Error("Declared video/webm does not match container signature");
  }

  if (detected === "mp4") {
    const result = await sanitizeMp4Buffer(inputBuffer);
    return {
      buffer: Buffer.from(result.data.buffer, result.data.byteOffset, result.data.byteLength),
      mediaType: "video/mp4",
      extension: "mp4",
      width: result.width,
      height: result.height,
    };
  }

  const result = sanitizeWebmBuffer(inputBuffer);
  return {
    buffer: Buffer.from(result.data.buffer, result.data.byteOffset, result.data.byteLength),
    mediaType: "video/webm",
    extension: "webm",
    width: result.width,
    height: result.height,
  };
}
