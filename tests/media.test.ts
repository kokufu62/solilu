import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { processUploadedImage, processUploadedSiteIcon } from "../src/media/processor.js";

describe("Media pipeline: EXIF/GPS metadata removal & BlurHash", () => {
  it("completely removes EXIF and GPS metadata from uploaded JPEG images", async () => {
    // Create a JPEG with embedded EXIF camera + GPS metadata
    const withExif = await sharp({
      create: {
        width: 320,
        height: 240,
        channels: 3,
        background: { r: 79, g: 70, b: 229 },
      },
    })
      .jpeg()
      .withExif({
        IFD0: {
          Make: "SecretCameraCorp",
          Model: "SpyCam-X1",
        },
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLongitudeRef: "E",
        },
      })
      .toBuffer();

    const preMeta = await sharp(withExif).metadata();
    expect(preMeta.exif).toBeDefined();

    const processed = await processUploadedImage(withExif, "image/jpeg");
    expect(processed.mediaType).toBe("image/webp");
    expect(processed.width).toBe(320);
    expect(processed.height).toBe(240);
    expect(processed.blurhash.length).toBeGreaterThan(10);

    const postMeta = await sharp(processed.buffer).metadata();
    expect(postMeta.exif).toBeUndefined();
    expect(postMeta.xmp).toBeUndefined();
    expect(postMeta.iptc).toBeUndefined();
    expect(processed.buffer.includes(Buffer.from("SecretCameraCorp"))).toBe(false);
  });

  it("rejects unsupported MIME types", async () => {
    await expect(
      processUploadedImage(Buffer.from("<svg></svg>"), "image/svg+xml"),
    ).rejects.toThrow(/Unsupported image MIME type/);
  });

  it("generates square 192x192 and 512x512 EXIF-free PNG server icons", async () => {
    const withExif = await sharp({
      create: {
        width: 800,
        height: 400,
        channels: 3,
        background: { r: 34, g: 197, b: 94 },
      },
    })
      .jpeg()
      .withExif({ IFD0: { Make: "IconCam" } })
      .toBuffer();

    const icons = await processUploadedSiteIcon(withExif, "image/jpeg");
    const meta192 = await sharp(icons.png192).metadata();
    const meta512 = await sharp(icons.png512).metadata();

    expect(meta192.format).toBe("png");
    expect(meta192.width).toBe(192);
    expect(meta192.height).toBe(192);
    expect(meta192.exif).toBeUndefined();

    expect(meta512.format).toBe("png");
    expect(meta512.width).toBe(512);
    expect(meta512.height).toBe(512);
    expect(meta512.exif).toBeUndefined();
  });
});
