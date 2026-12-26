import { encode as encodeBlurhash } from "blurhash";
import sharp from "sharp";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_DIMENSION = 2048;

export interface ProcessedImage {
  buffer: Buffer;
  mediaType: string;
  extension: string;
  width: number;
  height: number;
  blurhash: string;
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
  if (inputBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`Uploaded image exceeds maximum size of ${MAX_UPLOAD_BYTES} bytes`);
  }
  if (declaredMimeType && !ALLOWED_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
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
): Promise<ProcessedSiteIcon> {
  if (inputBuffer.length === 0) {
    throw new Error("Uploaded icon is empty");
  }
  if (inputBuffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`Uploaded icon exceeds maximum size of ${MAX_UPLOAD_BYTES} bytes`);
  }
  if (declaredMimeType && !ALLOWED_MIME_TYPES.has(declaredMimeType.toLowerCase())) {
    throw new Error(`Unsupported image MIME type: ${declaredMimeType}`);
  }

  const probe = await sharp(inputBuffer, { limitInputPixels: 40_000_000 }).metadata();
  if (!probe.format || !["jpeg", "png", "webp", "avif", "gif"].includes(probe.format)) {
    throw new Error(`Unsupported or unrecognized image format: ${probe.format ?? "unknown"}`);
  }

  const [png192, png512] = await Promise.all([
    sharp(inputBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(192, 192, { fit: "cover", position: "centre" })
      .png({ compressionLevel: 9 })
      .toBuffer(),
    sharp(inputBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(512, 512, { fit: "cover", position: "centre" })
      .png({ compressionLevel: 9 })
      .toBuffer(),
  ]);

  return { png192, png512 };
}
