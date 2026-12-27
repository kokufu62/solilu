import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  processUploadedImage,
  processUploadedSiteIcon,
  processUploadedVideo,
} from "../src/media/processor.js";
import { inspectMp4Buffer } from "../src/media/video-mp4.js";

function mp4Box(type: string, ...payloads: Buffer[]): Buffer {
  const body = Buffer.concat(payloads);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length, 0);
  header.write(type, 4, 4, "latin1");
  return Buffer.concat([header, body]);
}

function buildSyntheticMp4(options: {
  width: number;
  height: number;
  rotated90?: boolean;
  secretMeta?: string;
}): Buffer {
  const ftyp = mp4Box(
    "ftyp",
    Buffer.from("mp42"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("isommp42"),
  );
  const samplePayload = Buffer.from("0123456789abcdefVIDEO_FRAME_DATA");
  const mdat = mp4Box("mdat", samplePayload);
  const originalChunkOffset = ftyp.length + 8; // inside mdat payload

  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(0x12345678, 4); // creation_time
  mvhd.writeUInt32BE(0x87654321, 8); // modification_time
  mvhd.writeUInt32BE(1000, 12); // timescale
  mvhd.writeUInt32BE(5000, 16); // duration = 5s

  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(0x11111111, 4); // creation_time
  tkhd.writeUInt32BE(0x22222222, 8); // modification_time
  if (options.rotated90) {
    // 90-degree rotation matrix: a=0, b=1, c=-1, d=0 (16.16 fixed point)
    tkhd.writeInt32BE(0, 40);
    tkhd.writeInt32BE(0x00010000, 44);
    tkhd.writeInt32BE(-0x00010000, 52);
    tkhd.writeInt32BE(0, 56);
  } else {
    tkhd.writeInt32BE(0x00010000, 40);
    tkhd.writeInt32BE(0x00010000, 56);
  }
  tkhd.writeUInt32BE(options.width * 65536, 76);
  tkhd.writeUInt32BE(options.height * 65536, 80);

  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(0x33333333, 4);
  mdhd.writeUInt32BE(0x44444444, 8);

  const hdlr = Buffer.concat([
    Buffer.alloc(8),
    Buffer.from("vide"),
    Buffer.alloc(12),
    Buffer.from("SecretPhoneCameraApp\0"),
  ]);

  const stsd = Buffer.concat([
    Buffer.alloc(8),
    Buffer.from([0, 0, 0, 16]),
    Buffer.from("avc1"),
    Buffer.alloc(8),
  ]);
  const stco = Buffer.alloc(12);
  stco.writeUInt32BE(1, 4); // entry_count = 1
  stco.writeUInt32BE(originalChunkOffset, 8);

  const stbl = mp4Box("stbl", mp4Box("stsd", stsd), mp4Box("stco", stco));
  const minf = mp4Box("minf", stbl);
  const mdia = mp4Box("mdia", mp4Box("mdhd", mdhd), mp4Box("hdlr", hdlr), minf);
  const videoTrak = mp4Box("trak", mp4Box("tkhd", tkhd), mdia);

  // Add a telemetry/meta track that must be stripped completely
  const metaHdlr = Buffer.concat([
    Buffer.alloc(8),
    Buffer.from("meta"),
    Buffer.alloc(12),
    Buffer.from("GPSTrack\0"),
  ]);
  const metaTrak = mp4Box("trak", mp4Box("mdia", mp4Box("hdlr", metaHdlr)));

  const secretBox = mp4Box(
    "meta",
    Buffer.from(options.secretMeta ?? "com.android.version=14;GPS=+35.68+139.76"),
  );
  const moov = mp4Box("moov", mp4Box("mvhd", mvhd), secretBox, videoTrak, metaTrak);

  // Place mdat BEFORE moov (non-faststart) to verify faststart relocation & offset rewrite
  return Buffer.concat([ftyp, mdat, moov]);
}

function ebmlVintSize(size: number): Buffer {
  if (size < 126) return Buffer.from([0x80 | size]);
  if (size < 16382) return Buffer.from([0x40 | (size >> 8), size & 0xff]);
  throw new Error("Test helper supports sizes < 16382");
}

function ebmlElem(idBytes: number[], payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(idBytes), ebmlVintSize(payload.length), payload]);
}

function buildSyntheticWebm(secretApp: string, secretTag: string): Buffer {
  const ebmlHeader = ebmlElem([0x1a, 0x45, 0xdf, 0xa3], ebmlElem([0x42, 0x82], Buffer.from("webm")));
  const info = ebmlElem(
    [0x15, 0x49, 0xa9, 0x66],
    Buffer.concat([
      ebmlElem([0x4d, 0x80], Buffer.from(secretApp)), // MuxingApp
      ebmlElem([0x57, 0x41], Buffer.from("SecretWriterTool")), // WritingApp
      ebmlElem([0x7b, 0xa9], Buffer.from("PrivateTitle")), // Title
    ]),
  );
  const video = ebmlElem(
    [0xe0],
    Buffer.concat([
      ebmlElem([0xb0], Buffer.from([0x02, 0x80])), // PixelWidth = 640
      ebmlElem([0xba], Buffer.from([0x01, 0x68])), // PixelHeight = 360
    ]),
  );
  const trackEntry = ebmlElem(
    [0xae],
    Buffer.concat([
      ebmlElem([0x83], Buffer.from([0x01])), // TrackType = video
      ebmlElem([0x53, 0x6e], Buffer.from("SecretTrackName")),
      video,
    ]),
  );
  const tracks = ebmlElem([0x16, 0x54, 0xae, 0x6b], trackEntry);
  const tags = ebmlElem([0x12, 0x54, 0xc3, 0x67], Buffer.from(secretTag));
  const cluster = ebmlElem([0x1f, 0x43, 0xb6, 0x75], Buffer.from("WEBM_MEDIA_BYTES"));
  const segment = ebmlElem(
    [0x18, 0x53, 0x80, 0x67],
    Buffer.concat([info, tracks, cluster, tags]),
  );
  return Buffer.concat([ebmlHeader, segment]);
}

describe("Media pipeline: EXIF/GPS metadata removal, video sanitization & BlurHash", () => {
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

  it("strips MP4 metadata atoms/tracks/timestamps, applies faststart, and updates chunk offsets", async () => {
    const rawMp4 = buildSyntheticMp4({
      width: 1920,
      height: 1080,
      secretMeta: "com.android.version=14;GPS=+35.68+139.76",
    });

    const before = await inspectMp4Buffer(rawMp4);
    expect(before.isFaststart).toBe(false);
    expect(before.hasMetadata).toBe(true);
    expect(rawMp4.includes(Buffer.from("com.android.version"))).toBe(true);
    expect(rawMp4.includes(Buffer.from("SecretPhoneCameraApp"))).toBe(true);
    expect(rawMp4.includes(Buffer.from("GPSTrack"))).toBe(true);

    const processed = await processUploadedVideo(rawMp4, "video/mp4");
    expect(processed.mediaType).toBe("video/mp4");
    expect(processed.extension).toBe("mp4");
    expect(processed.width).toBe(1920);
    expect(processed.height).toBe(1080);

    // All privacy-sensitive metadata must be physically removed
    expect(processed.buffer.includes(Buffer.from("com.android.version"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("GPS=+35.68"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("SecretPhoneCameraApp"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("GPSTrack"))).toBe(false);

    const after = await inspectMp4Buffer(processed.buffer);
    expect(after.isFaststart).toBe(true);
    expect(after.hasMetadata).toBe(false);
    expect(after.width).toBe(1920);
    expect(after.height).toBe(1080);

    // Rewritten stco offset must point to the exact original video payload bytes
    const stcoPos = processed.buffer.indexOf(Buffer.from("stco"));
    expect(stcoPos).toBeGreaterThan(0);
    const updatedOffset = processed.buffer.readUInt32BE(stcoPos + 12);
    expect(
      processed.buffer
        .subarray(updatedOffset, updatedOffset + "0123456789abcdefVIDEO_FRAME_DATA".length)
        .toString("latin1"),
    ).toBe("0123456789abcdefVIDEO_FRAME_DATA");
  });

  it("accounts for 90-degree tkhd rotation matrices when reporting MP4 dimensions", async () => {
    const rawPortrait = buildSyntheticMp4({
      width: 1920,
      height: 1080,
      rotated90: true,
    });
    const processed = await processUploadedVideo(rawPortrait, "video/mp4");
    expect(processed.width).toBe(1080);
    expect(processed.height).toBe(1920);
  });

  it("strips WebM metadata elements in-place with EBML Void without changing file length", async () => {
    const rawWebm = buildSyntheticWebm("SecretMuxer9000", "GPS_TAG_SECRET_COORDS");
    expect(rawWebm.includes(Buffer.from("SecretMuxer9000"))).toBe(true);
    expect(rawWebm.includes(Buffer.from("GPS_TAG_SECRET_COORDS"))).toBe(true);

    const processed = await processUploadedVideo(rawWebm, "video/webm");
    expect(processed.mediaType).toBe("video/webm");
    expect(processed.extension).toBe("webm");
    expect(processed.width).toBe(640);
    expect(processed.height).toBe(360);
    expect(processed.buffer.length).toBe(rawWebm.length);

    expect(processed.buffer.includes(Buffer.from("SecretMuxer9000"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("SecretWriterTool"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("PrivateTitle"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("SecretTrackName"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("GPS_TAG_SECRET_COORDS"))).toBe(false);
    expect(processed.buffer.includes(Buffer.from("WEBM_MEDIA_BYTES"))).toBe(true);
  });

  it("rejects unsupported video formats and mismatched containers", async () => {
    await expect(
      processUploadedVideo(Buffer.from("not-a-video"), "video/quicktime"),
    ).rejects.toThrow(/Unsupported video MIME type/);

    await expect(
      processUploadedVideo(Buffer.from("not-a-video-at-all"), "video/mp4"),
    ).rejects.toThrow(/unrecognized video container/i);
  });
});
