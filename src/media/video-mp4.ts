// Pure TypeScript ISO BMFF (MP4) validator, metadata stripper, and faststart optimizer.
// Works identically in both Node.js and browser environments (no Node-specific APIs).

const ALLOWED_MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "mmp4",
  "dash",
  "f4v ",
  "msnv",
  "mp71",
  "hevc",
  "hev1",
  "hvc1",
  "av01",
]);

const ALLOWED_MOOV_CHILDREN = new Set(["mvhd", "trak", "mvex"]);
const ALLOWED_TRAK_CHILDREN = new Set(["tkhd", "edts", "mdia"]);
const ALLOWED_MDIA_CHILDREN = new Set(["mdhd", "hdlr", "minf"]);
const ALLOWED_MINF_CHILDREN = new Set(["vmhd", "smhd", "dinf", "stbl"]);
const ALLOWED_STBL_CHILDREN = new Set([
  "stsd",
  "stts",
  "ctts",
  "stsc",
  "stsz",
  "stz2",
  "stco",
  "co64",
  "stss",
  "sdtp",
  "sgpd",
  "sbgp",
]);

const METADATA_BOX_TYPES = new Set([
  "meta",
  "udta",
  "uuid",
  "cprt",
  "auth",
  "titl",
  "dscp",
  "perf",
  "gnre",
  "yrrc",
]);

const MAX_MOOV_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap for moov atom

export interface Mp4RangeReader {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export interface Mp4BoxInfo {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

export interface Mp4Inspection {
  width: number;
  height: number;
  durationSeconds: number;
  videoCodec: string | null;
  hasAudio: boolean;
  isFaststart: boolean;
  hasMetadata: boolean;
}

export interface SanitizedMp4Parts {
  ftyp: Uint8Array;
  moov: Uint8Array;
  mdatRanges: Array<{ start: number; end: number }>;
  totalSize: number;
  width: number;
  height: number;
  durationSeconds: number;
  videoCodec: string | null;
  hasAudio: boolean;
}

export interface SanitizedMp4Result {
  data: Uint8Array;
  width: number;
  height: number;
  durationSeconds: number;
  videoCodec: string | null;
  hasAudio: boolean;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

function writeAscii(bytes: Uint8Array, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    bytes[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) >>> 0) +
    (bytes[offset + 1]! << 16) +
    (bytes[offset + 2]! << 8) +
    bytes[offset + 3]!
  );
}

function readI32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! << 24) |
    (bytes[offset + 1]! << 16) |
    (bytes[offset + 2]! << 8) |
    bytes[offset + 3]!
  );
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function readU64(bytes: Uint8Array, offset: number): number {
  const hi = readU32(bytes, offset);
  const lo = readU32(bytes, offset + 4);
  const val = hi * 0x1_0000_0000 + lo;
  if (!Number.isSafeInteger(val)) {
    throw new Error("MP4 64-bit integer exceeds safe JS integer range");
  }
  return val;
}

function writeU64(bytes: Uint8Array, offset: number, value: number): void {
  const hi = Math.floor(value / 0x1_0000_0000);
  const lo = value >>> 0;
  writeU32(bytes, offset, hi);
  writeU32(bytes, offset + 4, lo);
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

function parseBoxHeaderFromBytes(
  bytes: Uint8Array,
  offset: number,
  end: number,
): Mp4BoxInfo | null {
  if (offset + 8 > end) return null;
  let size = readU32(bytes, offset);
  const type = readAscii(bytes, offset + 4, 4);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > end) {
      throw new Error(`Truncated 64-bit MP4 box header for '${type}'`);
    }
    size = readU64(bytes, offset + 8);
    headerSize = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < headerSize || offset + size > end) {
    throw new Error(`Invalid MP4 box size (${size}) for '${type}' at offset ${offset}`);
  }
  return { type, offset, size, headerSize };
}

function listChildBoxes(bytes: Uint8Array, start: number, end: number): Mp4BoxInfo[] {
  const children: Mp4BoxInfo[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const box = parseBoxHeaderFromBytes(bytes, pos, end);
    if (!box) break;
    children.push(box);
    pos += box.size;
  }
  return children;
}

function wrapContainerBox(type: string, children: Uint8Array[]): Uint8Array {
  let payloadSize = 0;
  for (const c of children) payloadSize += c.byteLength;
  const totalSize = 8 + payloadSize;
  if (totalSize > 0xffffffff) {
    const out = new Uint8Array(16 + payloadSize);
    writeU32(out, 0, 1);
    writeAscii(out, 4, type);
    writeU64(out, 8, totalSize + 8);
    let pos = 16;
    for (const c of children) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return out;
  }
  const out = new Uint8Array(totalSize);
  writeU32(out, 0, totalSize);
  writeAscii(out, 4, type);
  let pos = 8;
  for (const c of children) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function validateFtyp(ftypBytes: Uint8Array): void {
  const header = parseBoxHeaderFromBytes(ftypBytes, 0, ftypBytes.byteLength);
  if (!header || header.type !== "ftyp" || ftypBytes.byteLength < header.headerSize + 8) {
    throw new Error("Invalid MP4: missing or malformed ftyp box");
  }
  const major = readAscii(ftypBytes, header.headerSize, 4);
  const brands = [major];
  for (let pos = header.headerSize + 8; pos + 4 <= ftypBytes.byteLength; pos += 4) {
    brands.push(readAscii(ftypBytes, pos, 4));
  }
  if (!brands.some((b) => ALLOWED_MP4_BRANDS.has(b))) {
    throw new Error(`Unsupported MP4 brand(s): ${brands.join(", ")}`);
  }
}

function zeroTimestampsInFullBox(boxBytes: Uint8Array, headerSize: number): Uint8Array {
  const copy = new Uint8Array(boxBytes);
  if (copy.byteLength < headerSize + 12) return copy;
  const version = copy[headerSize]!;
  if (version === 1) {
    if (copy.byteLength >= headerSize + 20) {
      copy.fill(0, headerSize + 4, headerSize + 20); // creation_time (8) + modification_time (8)
    }
  } else {
    copy.fill(0, headerSize + 4, headerSize + 12); // creation_time (4) + modification_time (4)
  }
  return copy;
}

function readMvhdDurationSeconds(boxBytes: Uint8Array, headerSize: number): number {
  if (boxBytes.byteLength < headerSize + 20) return 0;
  const version = boxBytes[headerSize]!;
  if (version === 1) {
    if (boxBytes.byteLength < headerSize + 32) return 0;
    const timescale = readU32(boxBytes, headerSize + 20);
    const duration = readU64(boxBytes, headerSize + 24);
    return timescale > 0 ? duration / timescale : 0;
  }
  const timescale = readU32(boxBytes, headerSize + 12);
  const duration = readU32(boxBytes, headerSize + 16);
  return timescale > 0 ? duration / timescale : 0;
}

function readTkhdDimensions(
  boxBytes: Uint8Array,
  headerSize: number,
): { width: number; height: number } {
  if (boxBytes.byteLength < headerSize + 4) return { width: 0, height: 0 };
  const version = boxBytes[headerSize]!;
  const matrixOffset = headerSize + (version === 1 ? 52 : 40);
  const dimOffset = headerSize + (version === 1 ? 88 : 76);
  if (boxBytes.byteLength < dimOffset + 8) return { width: 0, height: 0 };

  const rawW = Math.round(readU32(boxBytes, dimOffset) / 65536);
  const rawH = Math.round(readU32(boxBytes, dimOffset + 4) / 65536);
  if (rawW <= 0 || rawH <= 0) return { width: 0, height: 0 };

  // Inspect tkhd 3x3 display matrix (a, b, u, c, d, v, x, y, w) to detect 90° / 270° rotation
  const a = readI32(boxBytes, matrixOffset) / 65536;
  const b = readI32(boxBytes, matrixOffset + 4) / 65536;
  const c = readI32(boxBytes, matrixOffset + 12) / 65536;
  const d = readI32(boxBytes, matrixOffset + 16) / 65536;
  const isRotated90Or270 =
    Math.abs(a) < 0.01 && Math.abs(d) < 0.01 && Math.abs(b) > 0.5 && Math.abs(c) > 0.5;

  return isRotated90Or270 ? { width: rawH, height: rawW } : { width: rawW, height: rawH };
}

function getTrackHandlerType(moovBytes: Uint8Array, trakBox: Mp4BoxInfo): string | null {
  const trakChildren = listChildBoxes(
    moovBytes,
    trakBox.offset + trakBox.headerSize,
    trakBox.offset + trakBox.size,
  );
  const mdia = trakChildren.find((b) => b.type === "mdia");
  if (!mdia) return null;
  const mdiaChildren = listChildBoxes(
    moovBytes,
    mdia.offset + mdia.headerSize,
    mdia.offset + mdia.size,
  );
  const hdlr = mdiaChildren.find((b) => b.type === "hdlr");
  if (!hdlr || hdlr.size < hdlr.headerSize + 12) return null;
  return readAscii(moovBytes, hdlr.offset + hdlr.headerSize + 8, 4);
}

function sanitizeHdlrBox(
  boxBytes: Uint8Array,
  headerSize: number,
  handlerType: string,
): Uint8Array {
  if (boxBytes.byteLength < headerSize + 24) {
    return new Uint8Array(boxBytes);
  }
  const safeName = handlerType === "vide" ? "VideoHandler\0" : "SoundHandler\0";
  const prefix = boxBytes.subarray(headerSize, headerSize + 24);
  const payload = new Uint8Array(24 + safeName.length);
  payload.set(prefix, 0);
  writeAscii(payload, 24, safeName);
  return wrapContainerBox("hdlr", [payload]);
}

function readStsdCodec(boxBytes: Uint8Array, headerSize: number): string | null {
  // stsd FullBox: version(1) + flags(3) + entry_count(4) + first entry [size(4) + format(4)]
  if (boxBytes.byteLength < headerSize + 16) return null;
  return readAscii(boxBytes, headerSize + 12, 4);
}

interface OffsetMapping {
  oldStart: number;
  oldEnd: number;
  delta: number;
}

function mapChunkOffset(oldOffset: number, mappings: OffsetMapping[]): number {
  for (const m of mappings) {
    if (oldOffset >= m.oldStart && oldOffset < m.oldEnd) {
      const next = oldOffset + m.delta;
      if (next < 0) {
        throw new Error(`Computed negative MP4 chunk offset: ${next}`);
      }
      return next;
    }
  }
  // Only allow exact end-of-mdat boundary offsets (empty trailing sample tables)
  for (const m of mappings) {
    if (oldOffset === m.oldEnd) {
      const next = oldOffset + m.delta;
      if (next >= 0) return next;
    }
  }
  throw new Error(`MP4 chunk offset ${oldOffset} falls outside all mdat boxes`);
}

function rewriteStcoOrCo64(
  boxBytes: Uint8Array,
  headerSize: number,
  type: "stco" | "co64",
  mappings: OffsetMapping[],
): { bytes: Uint8Array; promotedToCo64: boolean } {
  if (boxBytes.byteLength < headerSize + 8) {
    throw new Error(`Malformed ${type} box`);
  }
  const entryCount = readU32(boxBytes, headerSize + 4);
  const entrySize = type === "stco" ? 4 : 8;
  if (boxBytes.byteLength < headerSize + 8 + entryCount * entrySize) {
    throw new Error(`Truncated ${type} box (${entryCount} entries)`);
  }

  const newOffsets: number[] = new Array(entryCount);
  let needs64 = type === "co64";

  for (let i = 0; i < entryCount; i++) {
    const pos = headerSize + 8 + i * entrySize;
    const oldVal = type === "stco" ? readU32(boxBytes, pos) : readU64(boxBytes, pos);
    const updated = mapChunkOffset(oldVal, mappings);
    if (updated > 0xffffffff) {
      needs64 = true;
    }
    newOffsets[i] = updated;
  }

  if (needs64) {
    const payload = new Uint8Array(8 + entryCount * 8);
    payload.set(boxBytes.subarray(headerSize, headerSize + 8), 0); // version, flags, entry_count
    for (let i = 0; i < entryCount; i++) {
      writeU64(payload, 8 + i * 8, newOffsets[i]!);
    }
    return {
      bytes: wrapContainerBox("co64", [payload]),
      promotedToCo64: type === "stco",
    };
  }

  const payload = new Uint8Array(8 + entryCount * 4);
  payload.set(boxBytes.subarray(headerSize, headerSize + 8), 0);
  for (let i = 0; i < entryCount; i++) {
    writeU32(payload, 8 + i * 4, newOffsets[i]!);
  }
  return {
    bytes: wrapContainerBox("stco", [payload]),
    promotedToCo64: false,
  };
}

interface SanitizedMoovBuild {
  moovBytes: Uint8Array;
  width: number;
  height: number;
  durationSeconds: number;
  videoCodec: string | null;
  hasAudio: boolean;
  promotedToCo64: boolean;
}

function buildSanitizedMoov(
  rawMoov: Uint8Array,
  mappings: OffsetMapping[] | null,
): SanitizedMoovBuild {
  const moovHeader = parseBoxHeaderFromBytes(rawMoov, 0, rawMoov.byteLength);
  if (!moovHeader || moovHeader.type !== "moov") {
    throw new Error("Invalid MP4: malformed moov box");
  }

  const children = listChildBoxes(rawMoov, moovHeader.headerSize, moovHeader.size);
  const keptChildren: Uint8Array[] = [];

  let width = 0;
  let height = 0;
  let durationSeconds = 0;
  let videoCodec: string | null = null;
  let hasAudio = false;
  let promotedToCo64 = false;

  for (const child of children) {
    if (!ALLOWED_MOOV_CHILDREN.has(child.type)) {
      continue; // Strip meta, udta, uuid, free, skip, iods, etc.
    }
    const childSlice = rawMoov.subarray(child.offset, child.offset + child.size);

    if (child.type === "mvhd") {
      durationSeconds = readMvhdDurationSeconds(childSlice, child.headerSize);
      keptChildren.push(zeroTimestampsInFullBox(childSlice, child.headerSize));
      continue;
    }

    if (child.type === "mvex") {
      keptChildren.push(new Uint8Array(childSlice));
      continue;
    }

    if (child.type === "trak") {
      const handlerType = getTrackHandlerType(rawMoov, child);
      if (handlerType !== "vide" && handlerType !== "soun") {
        // Strip metadata / timecode / telemetry / subtitle tracks
        continue;
      }
      if (handlerType === "soun") {
        hasAudio = true;
      }

      const trakChildren = listChildBoxes(
        rawMoov,
        child.offset + child.headerSize,
        child.offset + child.size,
      );
      const keptTrakChildren: Uint8Array[] = [];

      for (const tc of trakChildren) {
        if (!ALLOWED_TRAK_CHILDREN.has(tc.type)) continue;
        const tcSlice = rawMoov.subarray(tc.offset, tc.offset + tc.size);

        if (tc.type === "tkhd") {
          if (handlerType === "vide" && (width === 0 || height === 0)) {
            const dims = readTkhdDimensions(tcSlice, tc.headerSize);
            if (dims.width > 0 && dims.height > 0) {
              width = dims.width;
              height = dims.height;
            }
          }
          keptTrakChildren.push(zeroTimestampsInFullBox(tcSlice, tc.headerSize));
          continue;
        }

        if (tc.type === "edts") {
          keptTrakChildren.push(new Uint8Array(tcSlice));
          continue;
        }

        if (tc.type === "mdia") {
          const mdiaChildren = listChildBoxes(
            rawMoov,
            tc.offset + tc.headerSize,
            tc.offset + tc.size,
          );
          const keptMdiaChildren: Uint8Array[] = [];

          for (const mc of mdiaChildren) {
            if (!ALLOWED_MDIA_CHILDREN.has(mc.type)) continue;
            const mcSlice = rawMoov.subarray(mc.offset, mc.offset + mc.size);

            if (mc.type === "mdhd") {
              keptMdiaChildren.push(zeroTimestampsInFullBox(mcSlice, mc.headerSize));
            } else if (mc.type === "hdlr") {
              keptMdiaChildren.push(sanitizeHdlrBox(mcSlice, mc.headerSize, handlerType));
            } else if (mc.type === "minf") {
              const minfChildren = listChildBoxes(
                rawMoov,
                mc.offset + mc.headerSize,
                mc.offset + mc.size,
              );
              const keptMinfChildren: Uint8Array[] = [];

              for (const minfc of minfChildren) {
                if (!ALLOWED_MINF_CHILDREN.has(minfc.type)) continue;
                const minfcSlice = rawMoov.subarray(
                  minfc.offset,
                  minfc.offset + minfc.size,
                );

                if (minfc.type === "stbl") {
                  const stblChildren = listChildBoxes(
                    rawMoov,
                    minfc.offset + minfc.headerSize,
                    minfc.offset + minfc.size,
                  );
                  const keptStblChildren: Uint8Array[] = [];

                  for (const sc of stblChildren) {
                    if (!ALLOWED_STBL_CHILDREN.has(sc.type)) continue;
                    const scSlice = rawMoov.subarray(sc.offset, sc.offset + sc.size);

                    if (sc.type === "stsd") {
                      if (handlerType === "vide" && !videoCodec) {
                        videoCodec = readStsdCodec(scSlice, sc.headerSize);
                      }
                      keptStblChildren.push(new Uint8Array(scSlice));
                    } else if (
                      (sc.type === "stco" || sc.type === "co64") &&
                      mappings !== null
                    ) {
                      const rewritten = rewriteStcoOrCo64(
                        scSlice,
                        sc.headerSize,
                        sc.type,
                        mappings,
                      );
                      if (rewritten.promotedToCo64) promotedToCo64 = true;
                      keptStblChildren.push(rewritten.bytes);
                    } else {
                      keptStblChildren.push(new Uint8Array(scSlice));
                    }
                  }
                  keptMinfChildren.push(wrapContainerBox("stbl", keptStblChildren));
                } else {
                  keptMinfChildren.push(new Uint8Array(minfcSlice));
                }
              }
              keptMdiaChildren.push(wrapContainerBox("minf", keptMinfChildren));
            }
          }
          keptTrakChildren.push(wrapContainerBox("mdia", keptMdiaChildren));
        }
      }
      keptChildren.push(wrapContainerBox("trak", keptTrakChildren));
    }
  }

  if (width <= 0 || height <= 0) {
    throw new Error("Invalid MP4: no valid video track with non-zero dimensions found");
  }

  return {
    moovBytes: wrapContainerBox("moov", keptChildren),
    width,
    height,
    durationSeconds,
    videoCodec,
    hasAudio,
    promotedToCo64,
  };
}

async function scanTopLevelBoxes(reader: Mp4RangeReader): Promise<Mp4BoxInfo[]> {
  const boxes: Mp4BoxInfo[] = [];
  let offset = 0;
  let count = 0;

  while (offset + 8 <= reader.size) {
    if (++count > 4096) {
      throw new Error("Invalid MP4: excessive top-level box count");
    }
    const headerBuf = await reader.read(offset, Math.min(offset + 16, reader.size));
    if (headerBuf.byteLength < 8) break;

    let size = readU32(headerBuf, 0);
    const type = readAscii(headerBuf, 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (headerBuf.byteLength < 16) {
        throw new Error(`Truncated 64-bit MP4 box header for '${type}'`);
      }
      size = readU64(headerBuf, 8);
      headerSize = 16;
    } else if (size === 0) {
      size = reader.size - offset;
    }
    if (size < headerSize || offset + size > reader.size) {
      throw new Error(`Invalid MP4 box size (${size}) for '${type}' at offset ${offset}`);
    }
    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }

  return boxes;
}

function buildOffsetMappings(
  ftypSize: number,
  moovSize: number,
  mdats: Mp4BoxInfo[],
): OffsetMapping[] {
  let cursor = ftypSize + moovSize;
  return mdats.map((m) => {
    const mapping: OffsetMapping = {
      oldStart: m.offset,
      oldEnd: m.offset + m.size,
      delta: cursor - m.offset,
    };
    cursor += m.size;
    return mapping;
  });
}

/**
 * Parses an MP4 via random-access range reads, strips metadata atoms/tracks/timestamps,
 * and computes a faststart layout ([ftyp][moov][mdat...]) without copying mdat bytes.
 */
export async function sanitizeMp4RangeReader(
  reader: Mp4RangeReader,
): Promise<SanitizedMp4Parts> {
  if (reader.size < 24) {
    throw new Error("Invalid MP4: file is too small");
  }

  const topBoxes = await scanTopLevelBoxes(reader);
  if (topBoxes.some((b) => b.type === "moof")) {
    throw new Error("Fragmented MP4 (moof) is not supported");
  }
  const ftypBox = topBoxes[0];
  if (!ftypBox || ftypBox.type !== "ftyp" || ftypBox.size > 4096) {
    throw new Error("Invalid MP4: missing leading ftyp box");
  }

  const moovBox = topBoxes.find((b) => b.type === "moov");
  if (!moovBox) {
    throw new Error("Invalid MP4: missing moov box");
  }
  if (moovBox.size > MAX_MOOV_BYTES) {
    throw new Error("Invalid MP4: moov box exceeds maximum allowed size");
  }

  const mdatBoxes = topBoxes.filter((b) => b.type === "mdat" && b.size > b.headerSize);
  if (mdatBoxes.length === 0) {
    throw new Error("Invalid MP4: missing mdat media data box");
  }

  const [ftypBytes, rawMoovBytes] = await Promise.all([
    reader.read(ftypBox.offset, ftypBox.offset + ftypBox.size),
    reader.read(moovBox.offset, moovBox.offset + moovBox.size),
  ]);
  validateFtyp(ftypBytes);

  // Pass 1: build sanitized moov without offset rewrite to determine exact moov byte size
  const pass1 = buildSanitizedMoov(rawMoovBytes, null);

  // Pass 2: rewrite stco/co64 offsets for [ftyp][moov][mdat...]
  const mappingsPass2 = buildOffsetMappings(
    ftypBytes.byteLength,
    pass1.moovBytes.byteLength,
    mdatBoxes,
  );
  let finalMoov = buildSanitizedMoov(rawMoovBytes, mappingsPass2);

  // Rare Pass 3: if any stco was promoted to co64, moov grew slightly — recompute offsets once more
  if (finalMoov.promotedToCo64) {
    const mappingsPass3 = buildOffsetMappings(
      ftypBytes.byteLength,
      finalMoov.moovBytes.byteLength,
      mdatBoxes,
    );
    finalMoov = buildSanitizedMoov(rawMoovBytes, mappingsPass3);
  }

  const mdatRanges = mdatBoxes.map((m) => ({ start: m.offset, end: m.offset + m.size }));
  const totalMdatBytes = mdatBoxes.reduce((sum, m) => sum + m.size, 0);

  return {
    ftyp: ftypBytes,
    moov: finalMoov.moovBytes,
    mdatRanges,
    totalSize: ftypBytes.byteLength + finalMoov.moovBytes.byteLength + totalMdatBytes,
    width: finalMoov.width,
    height: finalMoov.height,
    durationSeconds: finalMoov.durationSeconds,
    videoCodec: finalMoov.videoCodec,
    hasAudio: finalMoov.hasAudio,
  };
}

/**
 * Validates, strips metadata, and faststart-optimizes an in-memory MP4 buffer.
 */
export async function sanitizeMp4Buffer(input: Uint8Array): Promise<SanitizedMp4Result> {
  const reader: Mp4RangeReader = {
    size: input.byteLength,
    async read(start: number, end: number): Promise<Uint8Array> {
      return input.subarray(start, end);
    },
  };
  const parts = await sanitizeMp4RangeReader(reader);
  const chunks: Uint8Array[] = [parts.ftyp, parts.moov];
  for (const r of parts.mdatRanges) {
    chunks.push(input.subarray(r.start, r.end));
  }
  return {
    data: concatUint8Arrays(chunks),
    width: parts.width,
    height: parts.height,
    durationSeconds: parts.durationSeconds,
    videoCodec: parts.videoCodec,
    hasAudio: parts.hasAudio,
  };
}

function fullBoxHasNonZeroTimestamps(
  bytes: Uint8Array,
  box: Mp4BoxInfo,
): boolean {
  const payloadStart = box.offset + box.headerSize;
  const payloadEnd = box.offset + box.size;
  if (payloadEnd - payloadStart < 4) return false;
  const version = bytes[payloadStart]!;
  const tsStart = payloadStart + 4;
  const tsLen = version === 1 ? 16 : 8; // creation_time + modification_time
  if (tsStart + tsLen > payloadEnd) return false;
  for (let i = 0; i < tsLen; i++) {
    if (bytes[tsStart + i] !== 0) return true;
  }
  return false;
}

function moovContainsMetadataOrUnsanitizedContent(moovBytes: Uint8Array): boolean {
  const moovHeader = parseBoxHeaderFromBytes(moovBytes, 0, moovBytes.byteLength);
  if (!moovHeader || moovHeader.type !== "moov") return true;

  const moovChildren = listChildBoxes(moovBytes, moovHeader.headerSize, moovHeader.size);
  for (const mc of moovChildren) {
    if (METADATA_BOX_TYPES.has(mc.type) || !ALLOWED_MOOV_CHILDREN.has(mc.type)) {
      return true;
    }
    if (mc.type === "mvhd" && fullBoxHasNonZeroTimestamps(moovBytes, mc)) {
      return true;
    }
    if (mc.type === "trak") {
      const trakChildren = listChildBoxes(moovBytes, mc.offset + mc.headerSize, mc.offset + mc.size);
      for (const tc of trakChildren) {
        if (METADATA_BOX_TYPES.has(tc.type) || !ALLOWED_TRAK_CHILDREN.has(tc.type)) {
          return true;
        }
        if (tc.type === "tkhd" && fullBoxHasNonZeroTimestamps(moovBytes, tc)) {
          return true;
        }
        if (tc.type === "mdia") {
          const mdiaChildren = listChildBoxes(
            moovBytes,
            tc.offset + tc.headerSize,
            tc.offset + tc.size,
          );
          for (const mdc of mdiaChildren) {
            if (METADATA_BOX_TYPES.has(mdc.type) || !ALLOWED_MDIA_CHILDREN.has(mdc.type)) {
              return true;
            }
            if (mdc.type === "mdhd" && fullBoxHasNonZeroTimestamps(moovBytes, mdc)) {
              return true;
            }
            if (mdc.type === "hdlr") {
              const pStart = mdc.offset + mdc.headerSize;
              const pEnd = mdc.offset + mdc.size;
              if (pEnd - pStart < 12) return true;
              const handlerType = readAscii(moovBytes, pStart + 8, 4);
              // Reject non-AV tracks (e.g. GPS telemetry 'meta', timecode 'tmcd', subtitles)
              if (handlerType !== "vide" && handlerType !== "soun") {
                return true;
              }
              if (pEnd - pStart > 24) {
                const nameBytes = moovBytes.subarray(pStart + 24, pEnd);
                const nameStr = readAscii(nameBytes, 0, nameBytes.byteLength).replace(/\0+$/, "");
                const expectedName = handlerType === "vide" ? "VideoHandler" : "SoundHandler";
                if (nameStr !== "" && nameStr !== expectedName) {
                  return true;
                }
              }
            }
            if (mdc.type === "minf") {
              const minfChildren = listChildBoxes(
                moovBytes,
                mdc.offset + mdc.headerSize,
                mdc.offset + mdc.size,
              );
              for (const mfc of minfChildren) {
                if (METADATA_BOX_TYPES.has(mfc.type) || !ALLOWED_MINF_CHILDREN.has(mfc.type)) {
                  return true;
                }
                if (mfc.type === "stbl") {
                  const stblChildren = listChildBoxes(
                    moovBytes,
                    mfc.offset + mfc.headerSize,
                    mfc.offset + mfc.size,
                  );
                  for (const sc of stblChildren) {
                    if (METADATA_BOX_TYPES.has(sc.type) || !ALLOWED_STBL_CHILDREN.has(sc.type)) {
                      return true;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  return false;
}

/**
 * Inspects an MP4 buffer or range reader without modifying it.
 * Useful for verifying sanitized/faststart uploads (including partial GCS range reads).
 */
export async function inspectMp4RangeReader(
  reader: Mp4RangeReader,
): Promise<Mp4Inspection> {
  if (reader.size < 24) {
    throw new Error("Invalid MP4: file is too small");
  }
  const topBoxes = await scanTopLevelBoxes(reader);
  if (topBoxes.some((b) => b.type === "moof")) {
    throw new Error("Fragmented MP4 (moof) is not supported");
  }
  const ftypBox = topBoxes[0];
  if (!ftypBox || ftypBox.type !== "ftyp" || ftypBox.size > 4096) {
    throw new Error("Invalid MP4: missing leading ftyp box");
  }
  const moovBox = topBoxes.find((b) => b.type === "moov");
  const mdatBox = topBoxes.find((b) => b.type === "mdat");
  if (!moovBox || !mdatBox) {
    throw new Error("Invalid MP4: missing moov or mdat box");
  }
  if (moovBox.size > MAX_MOOV_BYTES) {
    throw new Error("Invalid MP4: moov box exceeds maximum allowed size");
  }

  const [ftypBytes, rawMoovBytes] = await Promise.all([
    reader.read(ftypBox.offset, ftypBox.offset + ftypBox.size),
    reader.read(moovBox.offset, moovBox.offset + moovBox.size),
  ]);
  validateFtyp(ftypBytes);

  const built = buildSanitizedMoov(rawMoovBytes, null);
  const allowedTopTypes = new Set(["ftyp", "moov", "mdat"]);
  const hasTopMetadata = topBoxes.some(
    (b) => METADATA_BOX_TYPES.has(b.type) || !allowedTopTypes.has(b.type),
  );
  const hasMoovMetadata = moovContainsMetadataOrUnsanitizedContent(rawMoovBytes);

  return {
    width: built.width,
    height: built.height,
    durationSeconds: built.durationSeconds,
    videoCodec: built.videoCodec,
    hasAudio: built.hasAudio,
    isFaststart: moovBox.offset < mdatBox.offset,
    hasMetadata: hasTopMetadata || hasMoovMetadata,
  };
}

export async function inspectMp4Buffer(input: Uint8Array): Promise<Mp4Inspection> {
  return inspectMp4RangeReader({
    size: input.byteLength,
    async read(start: number, end: number): Promise<Uint8Array> {
      return input.subarray(start, end);
    },
  });
}
