// Pure TypeScript WebM (EBML/Matroska) validator and in-place metadata stripper.
// Replaces metadata elements (Tags, Title, MuxingApp, WritingApp, DateUTC, Track Name)
// with identically-sized EBML Void (0xEC) padding so SeekHead and Cues byte offsets stay intact.
// Works identically in both Node.js and browser environments.

const EBML_HEADER_ID = 0x1a45dfa3;
const DOCTYPE_ID = 0x4282;
const SEGMENT_ID = 0x18538067;
const INFO_ID = 0x1549a966;
const TRACKS_ID = 0x1654ae6b;
const TRACK_ENTRY_ID = 0xae;
const TRACK_TYPE_ID = 0x83;
const TRACK_NAME_ID = 0x536e;
const VIDEO_ID = 0xe0;
const PIXEL_WIDTH_ID = 0xb0;
const PIXEL_HEIGHT_ID = 0xba;
const TAGS_ID = 0x1254c367;
const ATTACHMENTS_ID = 0x1941a469;
const CHAPTERS_ID = 0x1043a770;
const CLUSTER_ID = 0x1f43b675;

const INFO_METADATA_IDS = new Set([
  0x7ba9, // Title
  0x4d80, // MuxingApp
  0x5741, // WritingApp
  0x4461, // DateUTC
  0x73a4, // SegmentUID
  0x7384, // SegmentFilename
  0x3cb923, // PrevUID
  0x3c83ab, // PrevFilename
  0x3eb923, // NextUID
  0x3e83bb, // NextFilename
]);

const SEGMENT_METADATA_IDS = new Set([TAGS_ID, ATTACHMENTS_ID, CHAPTERS_ID]);

export interface SanitizedWebmResult {
  data: Uint8Array;
  width: number;
  height: number;
  hasMetadataStripped: boolean;
}

interface EbmlVint {
  value: number;
  length: number;
  isUnknown: boolean;
}

function readElementId(bytes: Uint8Array, offset: number, end: number): EbmlVint | null {
  if (offset >= end) return null;
  const first = bytes[offset]!;
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0 && length < 4) {
    mask >>= 1;
    length++;
  }
  if ((first & mask) === 0 || offset + length > end) return null;

  let value = 0;
  for (let i = 0; i < length; i++) {
    value = value * 256 + bytes[offset + i]!;
  }
  return { value, length, isUnknown: false };
}

function readDataSize(bytes: Uint8Array, offset: number, end: number): EbmlVint | null {
  if (offset >= end) return null;
  const first = bytes[offset]!;
  if (first === 0) return null;

  let length = 1;
  let mask = 0x80;
  while ((first & mask) === 0 && length < 8) {
    mask >>= 1;
    length++;
  }
  if ((first & mask) === 0 || offset + length > end) return null;

  const firstBits = first & (mask - 1);
  let value = firstBits;
  let allOnes = firstBits === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = bytes[offset + i]!;
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }

  if (!Number.isSafeInteger(value)) {
    throw new Error("WebM EBML element size exceeds safe JS integer range");
  }
  return { value, length, isUnknown: allOnes };
}

function readUintValue(bytes: Uint8Array, start: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) {
    v = v * 256 + bytes[start + i]!;
  }
  return v;
}

function readAsciiString(bytes: Uint8Array, start: number, size: number): string {
  let out = "";
  for (let i = 0; i < size; i++) {
    const code = bytes[start + i]!;
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Overwrites bytes[start..start+totalLength) with a valid EBML Void (0xEC) element
 * of exact byte length `totalLength`, zeroing all previous metadata bytes.
 */
function overwriteWithEbmlVoid(bytes: Uint8Array, start: number, totalLength: number): void {
  if (totalLength < 2) {
    throw new Error(`Cannot replace ${totalLength}-byte element with EBML Void`);
  }

  bytes.fill(0, start, start + totalLength);
  bytes[start] = 0xec; // Void element ID (1 byte)

  // Choose smallest VINT width `lenBytes` such that payloadSize = totalLength - 1 - lenBytes fits
  let lenBytes = 1;
  let maxPayload = (1 << 7) - 2; // 126 (all-1s is reserved for unknown)
  while (lenBytes < 8 && totalLength - 1 - lenBytes > maxPayload) {
    lenBytes++;
    maxPayload = Math.pow(2, 7 * lenBytes) - 2;
  }

  const payloadSize = totalLength - 1 - lenBytes;
  if (payloadSize < 0) {
    throw new Error("Invalid EBML Void payload size");
  }

  // Write big-endian VINT size with leading marker bit
  let rem = payloadSize;
  for (let i = lenBytes - 1; i >= 0; i--) {
    bytes[start + 1 + i] = rem & 0xff;
    rem = Math.floor(rem / 256);
  }
  bytes[start + 1]! |= 1 << (8 - lenBytes);
}

interface ElementSlice {
  id: number;
  start: number;
  dataStart: number;
  end: number;
  isUnknownSize: boolean;
}

function parseElement(bytes: Uint8Array, offset: number, limit: number): ElementSlice | null {
  const idInfo = readElementId(bytes, offset, limit);
  if (!idInfo) return null;
  const sizeInfo = readDataSize(bytes, offset + idInfo.length, limit);
  if (!sizeInfo) return null;
  const dataStart = offset + idInfo.length + sizeInfo.length;
  const end = sizeInfo.isUnknown ? limit : Math.min(dataStart + sizeInfo.value, limit);
  if (!sizeInfo.isUnknown && dataStart + sizeInfo.value > limit) {
    throw new Error(`Truncated WebM EBML element 0x${idInfo.value.toString(16)}`);
  }
  return {
    id: idInfo.value,
    start: offset,
    dataStart,
    end,
    isUnknownSize: sizeInfo.isUnknown,
  };
}

/**
 * Validates that `input` is a valid WebM container with a video track and strips
 * metadata elements in-place (on a copy) without altering byte offsets.
 */
export function sanitizeWebmBuffer(input: Uint8Array): SanitizedWebmResult {
  if (input.byteLength < 16) {
    throw new Error("Invalid WebM: file is too small");
  }

  const out = new Uint8Array(input);
  const header = parseElement(out, 0, out.byteLength);
  if (!header || header.id !== EBML_HEADER_ID) {
    throw new Error("Invalid WebM: missing EBML header");
  }

  // Verify DocType === "webm"
  let docType = "";
  let pos = header.dataStart;
  while (pos < header.end) {
    const child = parseElement(out, pos, header.end);
    if (!child) break;
    if (child.id === DOCTYPE_ID) {
      docType = readAsciiString(out, child.dataStart, child.end - child.dataStart);
    }
    pos = child.end;
  }
  if (docType.toLowerCase() !== "webm") {
    throw new Error(`Unsupported EBML DocType: ${docType || "unknown"} (expected webm)`);
  }

  // Locate Segment
  const segment = parseElement(out, header.end, out.byteLength);
  if (!segment || segment.id !== SEGMENT_ID) {
    throw new Error("Invalid WebM: missing Segment element");
  }

  let width = 0;
  let height = 0;
  let hasMetadataStripped = false;
  let segPos = segment.dataStart;
  let elementCount = 0;

  while (segPos < segment.end) {
    if (++elementCount > 100_000) break;
    const elem = parseElement(out, segPos, segment.end);
    if (!elem) break;

    if (elem.id === INFO_ID) {
      let infoPos = elem.dataStart;
      while (infoPos < elem.end) {
        const sub = parseElement(out, infoPos, elem.end);
        if (!sub) break;
        if (INFO_METADATA_IDS.has(sub.id)) {
          overwriteWithEbmlVoid(out, sub.start, sub.end - sub.start);
          hasMetadataStripped = true;
        }
        infoPos = sub.end;
      }
    } else if (elem.id === TRACKS_ID) {
      let trPos = elem.dataStart;
      while (trPos < elem.end) {
        const entry = parseElement(out, trPos, elem.end);
        if (!entry) break;
        if (entry.id === TRACK_ENTRY_ID) {
          let trackType = 0;
          let trackW = 0;
          let trackH = 0;
          let ePos = entry.dataStart;
          while (ePos < entry.end) {
            const field = parseElement(out, ePos, entry.end);
            if (!field) break;
            if (field.id === TRACK_TYPE_ID) {
              trackType = readUintValue(out, field.dataStart, field.end - field.dataStart);
            } else if (field.id === TRACK_NAME_ID) {
              overwriteWithEbmlVoid(out, field.start, field.end - field.start);
              hasMetadataStripped = true;
            } else if (field.id === VIDEO_ID) {
              let vPos = field.dataStart;
              while (vPos < field.end) {
                const vf = parseElement(out, vPos, field.end);
                if (!vf) break;
                if (vf.id === PIXEL_WIDTH_ID) {
                  trackW = readUintValue(out, vf.dataStart, vf.end - vf.dataStart);
                } else if (vf.id === PIXEL_HEIGHT_ID) {
                  trackH = readUintValue(out, vf.dataStart, vf.end - vf.dataStart);
                }
                vPos = vf.end;
              }
            }
            ePos = field.end;
          }
          if (trackType === 1 && trackW > 0 && trackH > 0 && (width === 0 || height === 0)) {
            width = trackW;
            height = trackH;
          }
        }
        trPos = entry.end;
      }
    } else if (SEGMENT_METADATA_IDS.has(elem.id)) {
      if (elem.isUnknownSize) {
        // Never overwrite an unknown-size element to EOF, as that would corrupt subsequent Clusters
        throw new Error("Unsupported WebM: metadata element with unknown size");
      }
      overwriteWithEbmlVoid(out, elem.start, elem.end - elem.start);
      hasMetadataStripped = true;
    } else if (elem.id === CLUSTER_ID && elem.isUnknownSize) {
      // Unknown-size Cluster runs until EOF; stop scanning
      break;
    }

    if (elem.end <= segPos) break;
    segPos = elem.end;
  }

  if (width <= 0 || height <= 0) {
    throw new Error("Invalid WebM: no valid video track with non-zero dimensions found");
  }

  return {
    data: out,
    width,
    height,
    hasMetadataStripped,
  };
}

/**
 * Validates WebM header + Tracks + absence of metadata from a leading byte prefix
 * (for verifying direct GCS uploads).
 */
export function inspectWebmPrefix(prefix: Uint8Array): {
  width: number;
  height: number;
  hasMetadata: boolean;
} {
  if (prefix.byteLength < 16) {
    throw new Error("Invalid WebM: file is too small");
  }
  const header = parseElement(prefix, 0, prefix.byteLength);
  if (!header || header.id !== EBML_HEADER_ID) {
    throw new Error("Invalid WebM: missing EBML header");
  }
  let docType = "";
  let pos = header.dataStart;
  while (pos < header.end) {
    const child = parseElement(prefix, pos, header.end);
    if (!child) break;
    if (child.id === DOCTYPE_ID) {
      docType = readAsciiString(prefix, child.dataStart, child.end - child.dataStart);
    }
    pos = child.end;
  }
  if (docType.toLowerCase() !== "webm") {
    throw new Error(`Unsupported EBML DocType: ${docType || "unknown"}`);
  }

  const segmentId = readElementId(prefix, header.end, prefix.byteLength);
  if (!segmentId || segmentId.value !== SEGMENT_ID) {
    throw new Error("Invalid WebM: missing Segment element");
  }
  const segmentSize = readDataSize(prefix, header.end + segmentId.length, prefix.byteLength);
  if (!segmentSize) {
    throw new Error("Invalid WebM: malformed Segment size");
  }

  let segPos = header.end + segmentId.length + segmentSize.length;
  let width = 0;
  let height = 0;
  let hasMetadata = false;

  while (segPos < prefix.byteLength) {
    let elem: ElementSlice | null;
    try {
      elem = parseElement(prefix, segPos, prefix.byteLength);
    } catch {
      // Reached truncated element at end of prefix (typically Cluster)
      break;
    }
    if (!elem) break;
    if (elem.id === CLUSTER_ID) break;
    if (SEGMENT_METADATA_IDS.has(elem.id)) {
      hasMetadata = true;
    } else if (elem.id === INFO_ID) {
      let infoPos = elem.dataStart;
      while (infoPos < elem.end) {
        const sub = parseElement(prefix, infoPos, elem.end);
        if (!sub) break;
        if (INFO_METADATA_IDS.has(sub.id)) {
          hasMetadata = true;
        }
        infoPos = sub.end;
      }
    } else if (elem.id === TRACKS_ID) {
      let trPos = elem.dataStart;
      while (trPos < elem.end) {
        const entry = parseElement(prefix, trPos, elem.end);
        if (!entry) break;
        if (entry.id === TRACK_ENTRY_ID) {
          let trackType = 0;
          let trackW = 0;
          let trackH = 0;
          let ePos = entry.dataStart;
          while (ePos < entry.end) {
            const field = parseElement(prefix, ePos, entry.end);
            if (!field) break;
            if (field.id === TRACK_TYPE_ID) {
              trackType = readUintValue(prefix, field.dataStart, field.end - field.dataStart);
            } else if (field.id === TRACK_NAME_ID) {
              hasMetadata = true;
            } else if (field.id === VIDEO_ID) {
              let vPos = field.dataStart;
              while (vPos < field.end) {
                const vf = parseElement(prefix, vPos, field.end);
                if (!vf) break;
                if (vf.id === PIXEL_WIDTH_ID) {
                  trackW = readUintValue(prefix, vf.dataStart, vf.end - vf.dataStart);
                } else if (vf.id === PIXEL_HEIGHT_ID) {
                  trackH = readUintValue(prefix, vf.dataStart, vf.end - vf.dataStart);
                }
                vPos = vf.end;
              }
            }
            ePos = field.end;
          }
          if (trackType === 1 && trackW > 0 && trackH > 0 && (width === 0 || height === 0)) {
            width = trackW;
            height = trackH;
          }
        }
        trPos = entry.end;
      }
    }
    if (elem.end <= segPos) break;
    segPos = elem.end;
  }

  if (width <= 0 || height <= 0) {
    throw new Error("Invalid WebM: no valid video track found in prefix");
  }
  return { width, height, hasMetadata };
}
