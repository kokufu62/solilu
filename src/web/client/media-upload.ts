// Shared media picker, client-side video metadata stripping, poster extraction, and upload pipeline
import { sanitizeMp4RangeReader } from "../../media/video-mp4.js";
import { sanitizeWebmBuffer } from "../../media/video-webm.js";
import { getSoliluCore } from "./core-bridge.js";

export const MAX_MEDIA = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);

export interface NewMediaItem {
  kind: "image" | "video";
  mimeType: string;
  file: File;
  objectUrl: string;
  alt: string;
  posterBlob?: Blob | null;
  posterUrl?: string | null;
  durationSec?: number | null;
}

export function resolveMediaKind(
  file: File,
): { kind: "image" | "video"; mimeType: string } | null {
  const rawType = (file.type || "").toLowerCase();
  if (ALLOWED_IMAGE_TYPES.has(rawType)) {
    return { kind: "image", mimeType: rawType };
  }
  if (ALLOWED_VIDEO_TYPES.has(rawType)) {
    return { kind: "video", mimeType: rawType };
  }
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".mp4") || lowerName.endsWith(".m4v")) {
    return { kind: "video", mimeType: "video/mp4" };
  }
  if (lowerName.endsWith(".webm")) {
    return { kind: "video", mimeType: "video/webm" };
  }
  return null;
}

export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export function formatMediaBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function extractVideoPoster(
  objectUrl: string,
): Promise<{ posterBlob: Blob | null; durationSec: number | null }> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;

    let settled = false;
    const finish = (posterBlob: Blob | null, durationSec: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve({ posterBlob, durationSec });
    };

    const timer = window.setTimeout(() => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      finish(null, dur);
    }, 5000);

    const captureFrame = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) {
        finish(null, dur);
        return;
      }
      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(vw, vh));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vw * scale));
      canvas.height = Math.max(1, Math.round(vh * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        finish(null, dur);
        return;
      }
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => finish(blob, dur), "image/jpeg", 0.85);
      } catch {
        finish(null, dur);
      }
    };

    video.addEventListener("error", () => finish(null, null), { once: true });
    video.addEventListener(
      "loadedmetadata",
      () => {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const target = dur > 0 ? Math.min(0.1, dur / 4) : 0;
        if (target > 0) {
          video.addEventListener("seeked", captureFrame, { once: true });
          try {
            video.currentTime = target;
          } catch {
            video.addEventListener("loadeddata", captureFrame, { once: true });
          }
        } else {
          video.addEventListener("loadeddata", captureFrame, { once: true });
        }
      },
      { once: true },
    );
  });
}

export async function sanitizeVideoInBrowser(
  file: File,
  mimeType: "video/mp4" | "video/webm",
): Promise<Blob> {
  if (mimeType === "video/mp4") {
    const parts = await sanitizeMp4RangeReader({
      size: file.size,
      async read(start: number, end: number): Promise<Uint8Array> {
        const buf = await file.slice(start, end).arrayBuffer();
        return new Uint8Array(buf);
      },
    });
    const blobParts: BlobPart[] = [
      new Uint8Array(parts.ftyp),
      new Uint8Array(parts.moov),
      ...parts.mdatRanges.map((r) => file.slice(r.start, r.end)),
    ];
    return new Blob(blobParts, { type: "video/mp4" });
  }

  const raw = new Uint8Array(await file.arrayBuffer());
  const sanitized = sanitizeWebmBuffer(raw);
  return new Blob([new Uint8Array(sanitized.data)], { type: "video/webm" });
}

export function xhrUploadWithProgress(
  method: "POST" | "PUT",
  url: string,
  body: XMLHttpRequestBodyInit,
  headers: Record<string, string>,
  onProgress: (ratio: number) => void,
): Promise<{ status: number; responseText: string }> {
  const cm = getSoliluCore().getClientMessages();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(1, Math.max(0, e.loaded / e.total)));
      }
    });
    xhr.addEventListener("load", () => {
      resolve({ status: xhr.status, responseText: xhr.responseText });
    });
    xhr.addEventListener("error", () => {
      reject(new Error(cm.videoUploadFailed));
    });
    xhr.addEventListener("abort", () => {
      reject(new Error(cm.videoUploadFailed));
    });
    xhr.send(body);
  });
}

export function bindMediaPickerButton(options: {
  button: HTMLButtonElement;
  input: HTMLInputElement;
  canPick: () => boolean;
  hasExistingNewFiles: () => boolean;
  syncFileInput: () => void;
}): void {
  options.button.addEventListener("click", () => {
    if (!options.canPick()) return;
    const hadPrevFiles = options.hasExistingNewFiles();
    options.input.value = "";
    options.input.click();
    window.addEventListener(
      "focus",
      () => {
        window.setTimeout(() => {
          if (options.input.files?.length === 0 && hadPrevFiles) {
            options.syncFileInput();
          }
        }, 300);
      },
      { once: true },
    );
  });
}

export function validateAndCreatePickedMedia(
  picked: File[],
  currentCount: number,
): {
  added: NewMediaItem[];
  overflowed: boolean;
  skippedUnsupported: boolean;
} {
  let overflowed = false;
  let skippedUnsupported = false;
  const added: NewMediaItem[] = [];

  for (const file of picked) {
    if (currentCount + added.length >= MAX_MEDIA) {
      overflowed = true;
      break;
    }
    const resolved = resolveMediaKind(file);
    if (!resolved) {
      skippedUnsupported = true;
      continue;
    }
    const maxBytes = resolved.kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (file.size === 0 || file.size > maxBytes) {
      skippedUnsupported = true;
      continue;
    }
    added.push({
      kind: resolved.kind,
      mimeType: resolved.mimeType,
      file,
      objectUrl: URL.createObjectURL(file),
      alt: "",
    });
  }

  return { added, overflowed, skippedUnsupported };
}

export function syncNewImageFilesToInput(
  fileInput: HTMLInputElement,
  form: HTMLFormElement | null,
  newItems: NewMediaItem[],
  imagesOnly = false,
): void {
  const dt = new DataTransfer();
  for (const item of newItems) {
    if (imagesOnly && item.kind !== "image") continue;
    dt.items.add(item.file);
  }
  fileInput.files = dt.files;

  if (form) {
    form.querySelectorAll('input[data-image-alt-field="1"]').forEach((el) => el.remove());
    for (const item of newItems) {
      if (item.kind !== "image") continue;
      const hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = "image_alts";
      hidden.value = item.alt;
      hidden.dataset.imageAltField = "1";
      form.append(hidden);
    }
  }
}

export async function uploadNewVideos(options: {
  videoItems: NewMediaItem[];
  csrfToken: string;
  onProgress: (statusText: string, percent: number) => void;
}): Promise<Array<{ token: string; alt: string }>> {
  const cm = getSoliluCore().getClientMessages();
  const { videoItems, csrfToken, onProgress } = options;
  const uploadedTokens: Array<{ token: string; alt: string }> = [];

  for (let i = 0; i < videoItems.length; i++) {
    const item = videoItems[i]!;
    const basePct = (i / videoItems.length) * 100;
    const spanPct = 100 / videoItems.length;

    onProgress(cm.preparingVideo, basePct + spanPct * 0.05);
    const sanitizedBlob = await sanitizeVideoInBrowser(
      item.file,
      item.mimeType as "video/mp4" | "video/webm",
    );

    if (item.posterBlob === undefined) {
      const extracted = await extractVideoPoster(item.objectUrl);
      item.posterBlob = extracted.posterBlob;
      item.durationSec = extracted.durationSec;
    }

    const initRes = await fetch("/admin/media/video/init", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        contentType: item.mimeType,
        size: sanitizedBlob.size,
      }),
    });
    if (!initRes.ok) {
      const errJson = (await initRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || cm.videoUploadFailed);
    }

    const initData = (await initRes.json()) as
      | { mode: "direct-gcs"; uploadUrl: string; uploadTicket: string; storagePath?: string }
      | { mode: "server"; uploadUrl: string };

    let token: string;
    if (initData.mode === "direct-gcs") {
      const putRes = await xhrUploadWithProgress(
        "PUT",
        initData.uploadUrl,
        sanitizedBlob,
        { "Content-Type": item.mimeType },
        (ratio) => {
          onProgress(
            cm.uploadingVideo(Math.round(ratio * 100)),
            basePct + spanPct * (0.1 + ratio * 0.8),
          );
        },
      );
      if (putRes.status < 200 || putRes.status >= 300) {
        throw new Error(cm.videoUploadFailed);
      }

      const compFd = new FormData();
      compFd.append("csrf_token", csrfToken);
      compFd.append("upload_ticket", initData.uploadTicket);
      if (item.posterBlob) {
        compFd.append("poster", item.posterBlob, "poster.jpg");
      }
      const compRes = await fetch("/admin/media/video/complete", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: compFd,
      });
      if (!compRes.ok) {
        const errJson = (await compRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || cm.videoUploadFailed);
      }
      token = ((await compRes.json()) as { token: string }).token;
    } else {
      const upFd = new FormData();
      upFd.append("csrf_token", csrfToken);
      const ext = item.mimeType === "video/webm" ? "webm" : "mp4";
      upFd.append("video", sanitizedBlob, `video.${ext}`);
      if (item.posterBlob) {
        upFd.append("poster", item.posterBlob, "poster.jpg");
      }

      const upRes = await xhrUploadWithProgress(
        "POST",
        initData.uploadUrl,
        upFd,
        { "X-CSRF-Token": csrfToken },
        (ratio) => {
          onProgress(
            cm.uploadingVideo(Math.round(ratio * 100)),
            basePct + spanPct * (0.1 + ratio * 0.85),
          );
        },
      );
      if (upRes.status < 200 || upRes.status >= 300) {
        let msg = cm.videoUploadFailed;
        try {
          const parsed = JSON.parse(upRes.responseText) as { error?: string };
          if (parsed.error) msg = parsed.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      token = (JSON.parse(upRes.responseText) as { token: string }).token;
    }

    uploadedTokens.push({ token, alt: item.alt });
  }

  return uploadedTokens;
}

export function appendUploadedVideoInputs(
  form: HTMLFormElement,
  uploadedTokens: Array<{ token: string; alt: string }>,
): void {
  for (const uploaded of uploadedTokens) {
    const tokenInput = document.createElement("input");
    tokenInput.type = "hidden";
    tokenInput.name = "uploaded_media_tokens";
    tokenInput.value = uploaded.token;
    tokenInput.dataset.uploadedVideoField = "1";

    const altHidden = document.createElement("input");
    altHidden.type = "hidden";
    altHidden.name = "uploaded_media_alts";
    altHidden.value = uploaded.alt;
    altHidden.dataset.uploadedVideoField = "1";

    form.append(tokenInput, altHidden);
  }
}
