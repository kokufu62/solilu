import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { getClientMessages } from "../../i18n/client.js";
import { sanitizeMp4RangeReader } from "../../media/video-mp4.js";
import { sanitizeWebmBuffer } from "../../media/video-webm.js";
import { initPostFormLoadingSpinners, setButtonLoading } from "./button-loading.js";
import {
  initAjaxNavForms,
  initBackRefreshGuard,
  initSmartBackLinks,
  navigateAfterSubmit,
  stripFlashQueryParam,
  submitFormAjax,
} from "./navigation.js";

const cm = getClientMessages();
initBackRefreshGuard();
initSmartBackLinks();
initAjaxNavForms();
initPostFormLoadingSpinners();
stripFlashQueryParam();

function setAuthStatus(message: string, isError = false) {
  const el = document.getElementById("auth-status");
  if (!el) return;
  el.textContent = message;
  el.className = isError
    ? "mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
    : "mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800";
}

// 1. Passkey Login
const loginBtn = document.getElementById("btn-passkey-login") as HTMLButtonElement | null;
if (loginBtn) {
  loginBtn.addEventListener("click", async () => {
    setButtonLoading(loginBtn, true, { disableButton: true });
    try {
      setAuthStatus(cm.waitingPasskeyAuth);
      const optRes = await fetch("/admin/auth/login/options", { method: "POST" });
      if (!optRes.ok) {
        const err = await optRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedAuthOptions);
      }
      const { challengeId, options } = await optRes.json();
      const assertion = await startAuthentication({ optionsJSON: options });

      const verifyRes = await fetch("/admin/auth/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId, response: assertion }),
      });
      if (!verifyRes.ok) {
        const err = await verifyRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedPasskeyAuth);
      }
      window.location.replace("/admin/compose");
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      setButtonLoading(loginBtn, false);
    }
  });
}

// 2. Initial Setup Passkey Registration
const setupBtn = document.getElementById("btn-passkey-setup") as HTMLButtonElement | null;
if (setupBtn) {
  setupBtn.addEventListener("click", async () => {
    setButtonLoading(setupBtn, true, { disableButton: true });
    const setupToken = setupBtn.dataset.setupToken ?? "";
    const labelInput = document.getElementById("setup-passkey-label") as HTMLInputElement | null;
    const label = labelInput?.value?.trim() || "Primary Passkey";
    try {
      setAuthStatus(cm.waitingPasskeyCreate);
      const optRes = await fetch("/admin/auth/register/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupToken }),
      });
      if (!optRes.ok) {
        const err = await optRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedRegOptions);
      }
      const { challengeId, options } = await optRes.json();
      const attestation = await startRegistration({ optionsJSON: options });

      const verifyRes = await fetch("/admin/auth/register/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupToken, challengeId, label, response: attestation }),
      });
      if (!verifyRes.ok) {
        const err = await verifyRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedPasskeyReg);
      }
      window.location.replace("/admin/compose");
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      setButtonLoading(setupBtn, false);
    }
  });
}

// 3. Add Secondary Passkey while authenticated
const addPasskeyBtn = document.getElementById("btn-add-passkey") as HTMLButtonElement | null;
if (addPasskeyBtn) {
  addPasskeyBtn.addEventListener("click", async () => {
    setButtonLoading(addPasskeyBtn, true, { disableButton: true });
    const csrfToken = addPasskeyBtn.dataset.csrfToken ?? "";
    const labelInput = document.getElementById("add-passkey-label") as HTMLInputElement | null;
    const label = labelInput?.value?.trim() || "Backup Passkey";
    try {
      setAuthStatus(cm.waitingNewPasskeyCreate);
      const optRes = await fetch("/admin/auth/register/options", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({}),
      });
      if (!optRes.ok) {
        const err = await optRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedRegOptions);
      }
      const { challengeId, options } = await optRes.json();
      const attestation = await startRegistration({ optionsJSON: options });

      const verifyRes = await fetch("/admin/auth/register/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ challengeId, label, response: attestation }),
      });
      if (!verifyRes.ok) {
        const err = await verifyRes.json().catch(() => ({}));
        throw new Error(err.error || cm.failedPasskeyReg);
      }
      window.location.replace(`/admin?msg=${encodeURIComponent(cm.passkeyAdded)}`);
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      setButtonLoading(addPasskeyBtn, false);
    }
  });
}

// 4. Offline Draft Storage (IndexedDB) + Online/Offline Awareness for PWA Composer
const DRAFT_DB_NAME = "solilu-drafts";
const DRAFT_STORE = "drafts";

interface ComposerDraft {
  content: string;
  cw: string;
  updatedAt: number;
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DRAFT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DRAFT_STORE)) {
        req.result.createObjectStore(DRAFT_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDraft(key: string, draft: ComposerDraft): Promise<void> {
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFT_STORE, "readwrite");
      tx.objectStore(DRAFT_STORE).put(draft, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      localStorage.setItem(`solilu_draft:${key}`, JSON.stringify(draft));
    } catch {
      // ignore restricted storage
    }
  }
}

async function loadDraft(key: string): Promise<ComposerDraft | null> {
  try {
    const db = await openDraftDb();
    return await new Promise<ComposerDraft | null>((resolve, reject) => {
      const tx = db.transaction(DRAFT_STORE, "readonly");
      const req = tx.objectStore(DRAFT_STORE).get(key);
      req.onsuccess = () => resolve((req.result as ComposerDraft | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(`solilu_draft:${key}`);
      return raw ? (JSON.parse(raw) as ComposerDraft) : null;
    } catch {
      return null;
    }
  }
}

async function clearDraft(key: string): Promise<void> {
  try {
    localStorage.removeItem(`solilu_draft:${key}`);
  } catch {
    // ignore storage errors
  }
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFT_STORE, "readwrite");
      tx.objectStore(DRAFT_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore indexedDB errors
  }
}

const composerForm = document.getElementById("solilu-composer-form") as HTMLFormElement | null;
const contentEl = document.getElementById("composer-content") as HTMLTextAreaElement | null;
const cwEl = document.getElementById("composer-cw") as HTMLInputElement | null;
const draftStatusEl = document.getElementById("draft-save-status");
const offlineBannerEl = document.getElementById("offline-draft-banner");
const publishBtn = document.getElementById("btn-publish-post") as HTMLButtonElement | null;
const lengthWarningEl = document.getElementById("composer-length-warning");

const maxContentLength = Number(contentEl?.dataset.maxLength) || 30_000;
const LENGTH_COUNTER_THRESHOLD = Math.max(0, maxContentLength - 2_000);
const isContentOverLimit = (): boolean =>
  Boolean(contentEl && contentEl.value.length > maxContentLength);
let isUploadingVideos = false;
let isDraftSaveLocked = false;
let draftDebounceTimer: number | undefined;

const cancelPendingDraftSave = () => {
  if (draftDebounceTimer !== undefined) {
    window.clearTimeout(draftDebounceTimer);
    draftDebounceTimer = undefined;
  }
};

const contentForm = contentEl?.closest("form") as HTMLFormElement | null;
const contentSubmitBtn =
  publishBtn ?? contentForm?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;

const syncContentSubmitDisabled = () => {
  if (!contentSubmitBtn) return;
  const offlineBlocked = Boolean(composerForm) && !navigator.onLine;
  contentSubmitBtn.disabled = offlineBlocked || isContentOverLimit() || isUploadingVideos;
};

const updateContentLengthUi = () => {
  if (!contentEl) return;
  const len = contentEl.value.length;
  const over = len - maxContentLength;
  const isOver = over > 0;

  contentEl.setAttribute("aria-invalid", isOver ? "true" : "false");
  contentEl.classList.toggle("border-red-400", isOver);
  contentEl.classList.toggle("focus:border-red-500", isOver);
  contentEl.classList.toggle("focus:ring-red-200", isOver);
  contentEl.classList.toggle("border-green-200", !isOver);
  contentEl.classList.toggle("focus:border-green-500", !isOver);
  contentEl.classList.toggle("focus:ring-green-200", !isOver);

  if (lengthWarningEl) {
    if (isOver) {
      lengthWarningEl.textContent = cm.postLengthExceeded(len, maxContentLength, over);
      lengthWarningEl.classList.remove("hidden", "text-stone-400");
      lengthWarningEl.classList.add("text-red-600");
    } else if (len >= LENGTH_COUNTER_THRESHOLD) {
      lengthWarningEl.textContent = cm.postLengthCounter(len, maxContentLength);
      lengthWarningEl.classList.remove("hidden", "text-red-600");
      lengthWarningEl.classList.add("text-stone-400");
    } else {
      lengthWarningEl.textContent = "";
      lengthWarningEl.classList.add("hidden");
      lengthWarningEl.classList.remove("text-red-600", "text-stone-400");
    }
  }

  syncContentSubmitDisabled();
};

if (contentEl) {
  updateContentLengthUi();
  contentEl.addEventListener("input", updateContentLengthUi);
  window.addEventListener("pageshow", () => {
    isUploadingVideos = false;
    isDraftSaveLocked = false;
    contentEl.readOnly = false;
    if (cwEl) cwEl.readOnly = false;
    updateContentLengthUi();
  });
  contentForm?.addEventListener("submit", (event) => {
    if (isContentOverLimit()) {
      event.preventDefault();
      updateContentLengthUi();
      contentEl.focus();
    }
  });
}

if (composerForm && contentEl && cwEl) {
  const replyInput = composerForm.querySelector<HTMLInputElement>(
    'input[name="in_reply_to_post_id"]',
  );
  const draftKey = replyInput?.value ? `reply:${replyInput.value}` : "current";

  const updateOnlineUi = () => {
    const offline = !navigator.onLine;
    syncContentSubmitDisabled();
    if (offlineBannerEl) {
      if (offline) {
        offlineBannerEl.textContent = cm.offlineBanner;
        offlineBannerEl.classList.remove("hidden");
      } else {
        offlineBannerEl.classList.add("hidden");
      }
    }
  };

  const focusComposerBody = (moveCaretToEnd: boolean) => {
    if (contentEl.readOnly || contentEl.disabled) return;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      active !== contentEl
    ) {
      return;
    }
    contentEl.focus({ preventScroll: true });
    if (moveCaretToEnd) {
      const end = contentEl.value.length;
      try {
        contentEl.setSelectionRange(end, end);
      } catch {
        // ignore selection errors
      }
    }
  };

  updateOnlineUi();
  focusComposerBody(true);
  void loadDraft(draftKey).then((draft) => {
    if (draft && !contentEl.value && !cwEl.value) {
      contentEl.value = draft.content;
      cwEl.value = draft.cw;
      if (draftStatusEl && (draft.content || draft.cw)) {
        draftStatusEl.textContent = cm.draftRestored;
      }
      if (draft.content) {
        contentEl.dispatchEvent(new Event("input", { bubbles: true }));
        focusComposerBody(true);
      }
    }
  });

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      focusComposerBody(false);
    }
  });

  const persist = () => {
    if (isDraftSaveLocked) return;
    cancelPendingDraftSave();
    draftDebounceTimer = window.setTimeout(async () => {
      draftDebounceTimer = undefined;
      if (isDraftSaveLocked) return;
      await saveDraft(draftKey, {
        content: contentEl.value,
        cw: cwEl.value,
        updatedAt: Date.now(),
      });
      if (draftStatusEl && !isDraftSaveLocked) {
        draftStatusEl.textContent = contentEl.value || cwEl.value ? cm.draftSaved : "";
      }
    }, 300);
  };

  contentEl.addEventListener("input", persist);
  cwEl.addEventListener("input", persist);
  window.addEventListener("online", updateOnlineUi);
  window.addEventListener("offline", updateOnlineUi);
}

// 5. Multi-media attachment picker (images & MP4/WebM videos, max 4) with live previews,
//    per-item ALT text, client-side metadata stripping / faststart, poster extraction, and upload progress
const MAX_MEDIA = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);

const imageInput = document.getElementById("composer-images") as HTMLInputElement | null;
const addImagesBtn = document.getElementById("btn-add-images") as HTMLButtonElement | null;
const previewList = document.getElementById("image-preview-list") as HTMLDivElement | null;
const imageCountLabel = document.getElementById("image-count-label");
const imageWarning = document.getElementById("image-picker-warning");
const progressBox = document.getElementById("video-upload-progress");
const progressStatus = document.getElementById("video-upload-status");
const progressBar = document.getElementById("video-upload-bar") as HTMLDivElement | null;

interface SelectedMediaItem {
  kind: "image" | "video";
  mimeType: string;
  file: File;
  objectUrl: string;
  alt: string;
  posterBlob?: Blob | null;
  posterUrl?: string | null;
  durationSec?: number | null;
}

function resolveMediaKind(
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

function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

async function extractVideoPoster(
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
        canvas.toBlob(
          (blob) => finish(blob, dur),
          "image/jpeg",
          0.85,
        );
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

async function sanitizeVideoInBrowser(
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

function xhrUploadWithProgress(
  method: "POST" | "PUT",
  url: string,
  body: XMLHttpRequestBodyInit,
  headers: Record<string, string>,
  onProgress: (ratio: number) => void,
): Promise<{ status: number; responseText: string }> {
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

if (imageInput && addImagesBtn && previewList) {
  const selectedItems: SelectedMediaItem[] = [];

  const syncFileInput = (imagesOnly = false) => {
    const dt = new DataTransfer();
    for (const item of selectedItems) {
      if (imagesOnly && item.kind !== "image") continue;
      dt.items.add(item.file);
    }
    imageInput.files = dt.files;
  };

  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const showWarning = (text: string, isError = false) => {
    if (!imageWarning) return;
    imageWarning.textContent = text;
    imageWarning.className = isError
      ? "text-xs font-medium text-red-700"
      : "text-xs font-medium text-amber-800";
    imageWarning.classList.remove("hidden");
  };

  const hideWarning = () => {
    imageWarning?.classList.add("hidden");
  };

  const setProgress = (statusText: string | null, percent = 0) => {
    if (!progressBox || !progressStatus || !progressBar) return;
    if (!statusText) {
      progressBox.classList.add("hidden");
      progressBar.style.width = "0%";
      progressStatus.textContent = "";
      return;
    }
    progressBox.classList.remove("hidden");
    progressStatus.textContent = statusText;
    progressBar.style.width = `${Math.min(100, Math.max(0, Math.round(percent)))}%`;
  };

  const renderPreviews = () => {
    if (imageCountLabel) {
      imageCountLabel.textContent = `${selectedItems.length}/${MAX_MEDIA}`;
    }
    addImagesBtn.disabled = selectedItems.length >= MAX_MEDIA || isUploadingVideos;
    addImagesBtn.classList.toggle("opacity-50", addImagesBtn.disabled);

    previewList.innerHTML = "";
    if (selectedItems.length === 0) {
      previewList.classList.add("hidden");
      previewList.classList.remove("grid");
      return;
    }

    previewList.classList.remove("hidden");
    previewList.classList.add("grid");

    selectedItems.forEach((item, index) => {
      const card = document.createElement("div");
      card.className =
        "overflow-hidden rounded-xl border border-green-200 bg-white shadow-xs flex flex-col";

      const mediaWrap = document.createElement("div");
      mediaWrap.className = "relative bg-stone-100";

      let previewEl: HTMLElement;
      let videoBadge: HTMLSpanElement | null = null;
      if (item.kind === "video") {
        const videoEl = document.createElement("video");
        videoEl.src = item.posterUrl ? item.objectUrl : `${item.objectUrl}#t=0.001`;
        if (item.posterUrl) videoEl.poster = item.posterUrl;
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.preload = "metadata";
        videoEl.className = "h-32 w-full bg-stone-950 object-contain";
        previewEl = videoEl;

        videoBadge = document.createElement("span");
        videoBadge.className =
          "pointer-events-none absolute left-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded bg-stone-950/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white";
        videoBadge.textContent =
          item.durationSec && item.durationSec > 0
            ? `▶ ${formatDuration(item.durationSec)}`
            : "▶ VIDEO";
      } else {
        const img = document.createElement("img");
        img.src = item.objectUrl;
        img.alt = item.alt || item.file.name;
        img.className = "h-32 w-full object-cover";
        previewEl = img;
      }

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.setAttribute("aria-label", cm.removeImage);
      removeBtn.title = cm.removeImage;
      removeBtn.textContent = "×";
      removeBtn.className =
        "absolute right-1.5 top-1.5 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-stone-900/75 text-xs font-bold text-white hover:bg-[#dc2626]";
      removeBtn.addEventListener("click", () => {
        if (isUploadingVideos) return;
        URL.revokeObjectURL(item.objectUrl);
        if (item.posterUrl) URL.revokeObjectURL(item.posterUrl);
        selectedItems.splice(index, 1);
        syncFileInput();
        hideWarning();
        renderPreviews();
      });

      const altWrap = document.createElement("div");
      altWrap.className = "p-2";
      const altInput = document.createElement("input");
      altInput.type = "text";
      altInput.name = item.kind === "image" ? "image_alts" : "";
      altInput.dataset.mediaAltKind = item.kind;
      altInput.maxLength = 1000;
      altInput.value = item.alt;
      altInput.placeholder = `ALT (${formatBytes(item.file.size)})`;
      altInput.className =
        "w-full rounded-lg border border-green-200 px-2 py-1 text-xs focus:border-green-500 focus:outline-none";
      altInput.addEventListener("input", () => {
        item.alt = altInput.value;
        if (previewEl instanceof HTMLImageElement) {
          previewEl.alt = item.alt || item.file.name;
        }
      });
      altWrap.append(altInput);

      mediaWrap.append(previewEl);
      if (videoBadge) mediaWrap.append(videoBadge);
      mediaWrap.append(removeBtn);
      card.append(mediaWrap, altWrap);
      previewList.append(card);
    });
  };

  addImagesBtn.addEventListener("click", () => {
    if (selectedItems.length >= MAX_MEDIA || isUploadingVideos) return;
    const prevFiles = selectedItems.map((i) => i.file);
    imageInput.value = "";
    imageInput.click();
    window.addEventListener(
      "focus",
      () => {
        setTimeout(() => {
          if (imageInput.files?.length === 0 && prevFiles.length > 0) {
            syncFileInput();
          }
        }, 300);
      },
      { once: true },
    );
  });

  imageInput.addEventListener("change", () => {
    const picked = Array.from(imageInput.files ?? []);
    if (picked.length === 0) {
      syncFileInput();
      return;
    }

    let overflowed = false;
    let skippedUnsupported = false;
    const newVideos: SelectedMediaItem[] = [];

    for (const file of picked) {
      if (selectedItems.length >= MAX_MEDIA) {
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

      const item: SelectedMediaItem = {
        kind: resolved.kind,
        mimeType: resolved.mimeType,
        file,
        objectUrl: URL.createObjectURL(file),
        alt: "",
      };
      selectedItems.push(item);
      if (item.kind === "video") {
        newVideos.push(item);
      }
    }

    if (overflowed) {
      showWarning(cm.maxImagesWarning(MAX_MEDIA));
    } else if (skippedUnsupported) {
      showWarning(cm.unsupportedMediaWarning);
    } else {
      hideWarning();
    }

    syncFileInput();
    renderPreviews();

    // Extract 1st-frame poster & duration asynchronously for each newly added video
    for (const item of newVideos) {
      void extractVideoPoster(item.objectUrl).then(({ posterBlob, durationSec }) => {
        if (!selectedItems.includes(item)) return;
        item.posterBlob = posterBlob;
        item.durationSec = durationSec;
        if (posterBlob) {
          item.posterUrl = URL.createObjectURL(posterBlob);
        }
        renderPreviews();
      });
    }
  });

  // Intercept composer submission to handle video uploads (when present), submit via AJAX,
  // clear local draft on confirmed publish, and navigate cleanly without leaving /admin/compose in Back history
  if (composerForm) {
    composerForm.addEventListener("submit", async (event) => {
      if (event.defaultPrevented || isContentOverLimit()) {
        event.preventDefault();
        return;
      }

      event.preventDefault();
      if (isUploadingVideos) return;
      isUploadingVideos = true;
      isDraftSaveLocked = true;
      cancelPendingDraftSave();
      hideWarning();
      if (contentEl) contentEl.readOnly = true;
      if (cwEl) cwEl.readOnly = true;
      if (publishBtn) setButtonLoading(publishBtn, true, { disableButton: true });
      addImagesBtn.disabled = true;
      addImagesBtn.classList.add("opacity-50");

      const videoItems = selectedItems.filter((item) => item.kind === "video");
      const csrfInput = composerForm.querySelector<HTMLInputElement>(
        'input[name="csrf_token"]',
      );
      const csrfToken = csrfInput?.value ?? "";
      const replyInput = composerForm.querySelector<HTMLInputElement>(
        'input[name="in_reply_to_post_id"]',
      );
      const draftKey = replyInput?.value ? `reply:${replyInput.value}` : "current";

      // Remove any stale hidden token inputs from a previously failed attempt
      composerForm
        .querySelectorAll('input[data-uploaded-video-field="1"]')
        .forEach((el) => el.remove());

      try {
        const uploadedTokens: Array<{ token: string; alt: string }> = [];

        for (let i = 0; i < videoItems.length; i++) {
          const item = videoItems[i]!;
          const basePct = (i / videoItems.length) * 100;
          const spanPct = 100 / videoItems.length;

          setProgress(cm.preparingVideo, basePct + spanPct * 0.05);
          const sanitizedBlob = await sanitizeVideoInBrowser(
            item.file,
            item.mimeType as "video/mp4" | "video/webm",
          );

          // Ensure poster extraction had a chance if user clicked Post immediately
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
            | { mode: "direct-gcs"; uploadUrl: string; uploadTicket: string; storagePath: string }
            | { mode: "server"; uploadUrl: string };

          let token: string;
          if (initData.mode === "direct-gcs") {
            const putRes = await xhrUploadWithProgress(
              "PUT",
              initData.uploadUrl,
              sanitizedBlob,
              { "Content-Type": item.mimeType },
              (ratio) => {
                const pct = Math.round(ratio * 100);
                setProgress(
                  cm.uploadingVideo(pct),
                  basePct + spanPct * (0.1 + ratio * 0.8),
                );
              },
            );
            if (putRes.status < 200 || putRes.status >= 300) {
              throw new Error(cm.videoUploadFailed);
            }

            const completeFd = new FormData();
            completeFd.append("csrf_token", csrfToken);
            completeFd.append("upload_ticket", initData.uploadTicket);
            if (item.posterBlob) {
              completeFd.append("poster", item.posterBlob, "poster.jpg");
            }
            const compRes = await fetch("/admin/media/video/complete", {
              method: "POST",
              headers: { "X-CSRF-Token": csrfToken },
              body: completeFd,
            });
            if (!compRes.ok) {
              const errJson = (await compRes.json().catch(() => ({}))) as { error?: string };
              throw new Error(errJson.error || cm.videoUploadFailed);
            }
            const compJson = (await compRes.json()) as { token: string };
            token = compJson.token;
          } else {
            const uploadFd = new FormData();
            uploadFd.append("csrf_token", csrfToken);
            const ext = item.mimeType === "video/webm" ? "webm" : "mp4";
            uploadFd.append("video", sanitizedBlob, `video.${ext}`);
            if (item.posterBlob) {
              uploadFd.append("poster", item.posterBlob, "poster.jpg");
            }

            const upRes = await xhrUploadWithProgress(
              "POST",
              initData.uploadUrl,
              uploadFd,
              { "X-CSRF-Token": csrfToken },
              (ratio) => {
                const pct = Math.round(ratio * 100);
                setProgress(
                  cm.uploadingVideo(pct),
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
            const upJson = JSON.parse(upRes.responseText) as { token: string };
            token = upJson.token;
          }

          uploadedTokens.push({ token, alt: item.alt });
        }

        // Attach encrypted video tokens and strip raw video files from <input type="file">
        if (videoItems.length > 0) {
          syncFileInput(true);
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

            composerForm.append(tokenInput, altHidden);
          }
        }

        if (isContentOverLimit()) {
          throw new Error(
            cm.postLengthExceeded(
              contentEl?.value.length ?? 0,
              maxContentLength,
              (contentEl?.value.length ?? 0) - maxContentLength,
            ),
          );
        }

        if (videoItems.length > 0) {
          setProgress(cm.publishingPost, 100);
        }

        const result = await submitFormAjax(composerForm, publishBtn);
        if (!result.ok) {
          throw new Error(result.error);
        }

        let targetUrl: URL;
        try {
          targetUrl = new URL(result.redirectUrl, window.location.origin);
        } catch {
          targetUrl = new URL("/", window.location.origin);
        }
        if (targetUrl.origin !== window.location.origin) {
          window.location.replace("/");
          return;
        }

        // Only clear local draft when the server explicitly confirmed publish via solilu_clear_draft cookie
        const publishConfirmed = /(?:^|;\s*)solilu_clear_draft=/.test(document.cookie);
        if (
          !publishConfirmed ||
          targetUrl.pathname === "/admin/compose" ||
          targetUrl.pathname === "/admin/login"
        ) {
          window.location.replace(targetUrl.href);
          return;
        }

        cancelPendingDraftSave();
        await clearDraft(draftKey);
        const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `solilu_clear_draft=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
        navigateAfterSubmit(targetUrl.href, { allowBack: true });
      } catch (err) {
        isUploadingVideos = false;
        isDraftSaveLocked = false;
        if (contentEl) contentEl.readOnly = false;
        if (cwEl) cwEl.readOnly = false;
        syncFileInput(false);
        setProgress(null);
        showWarning(
          err instanceof Error ? err.message : cm.videoUploadFailed,
          true,
        );
        if (publishBtn) {
          setButtonLoading(publishBtn, false);
          syncContentSubmitDisabled();
        }
        addImagesBtn.disabled = selectedItems.length >= MAX_MEDIA;
        addImagesBtn.classList.toggle("opacity-50", addImagesBtn.disabled);
      }
    });
  }
}

// 6. Theme color presets + custom picker with live preview
const themeColorInput = document.getElementById("input-theme-color") as HTMLInputElement | null;
const customHexLabel = document.getElementById("custom-theme-hex");
const presetButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-theme-preset]"),
);

if (themeColorInput) {
  const applyPreview = (hex: string) => {
    const normalized = hex.toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return;
    document.documentElement.style.setProperty("--solilu-brand", normalized);
    if (customHexLabel) customHexLabel.textContent = normalized;
    for (const btn of presetButtons) {
      const isMatch = btn.dataset.themePreset?.toLowerCase() === normalized;
      btn.classList.toggle("ring-2", isMatch);
      btn.classList.toggle("ring-stone-700", isMatch);
      btn.classList.toggle("ring-offset-2", isMatch);
    }
  };

  themeColorInput.addEventListener("input", () => {
    applyPreview(themeColorInput.value);
  });

  for (const btn of presetButtons) {
    btn.addEventListener("click", () => {
      const hex = btn.dataset.themePreset;
      if (!hex) return;
      themeColorInput.value = hex;
      applyPreview(hex);
    });
  }
}

// 7. Color mode (system / light / dark) live preview in Site Settings
const colorModeSelect = document.getElementById("input-color-mode") as HTMLSelectElement | null;
if (colorModeSelect) {
  colorModeSelect.addEventListener("change", () => {
    const val = colorModeSelect.value;
    if (val === "dark" || val === "light" || val === "system") {
      document.documentElement.dataset.theme = val;
    }
  });
}

// 8. Formatting snippet dropdown (inserts at cursor / wraps selection) & live preview toggle
const formatSelect = document.getElementById("composer-format-select") as HTMLSelectElement | null;
const previewToggleBtn = document.getElementById("btn-toggle-preview") as HTMLButtonElement | null;
const previewPanel = document.getElementById("composer-preview-panel");
const previewBody = document.getElementById("composer-preview-body");
const editorTextarea = document.getElementById("composer-content") as HTMLTextAreaElement | null;

if (editorTextarea && formatSelect) {
  const replaceSelection = (
    inserted: string,
    selectOffsetStart: number,
    selectOffsetEnd: number,
  ) => {
    const start = editorTextarea.selectionStart ?? editorTextarea.value.length;
    const end = editorTextarea.selectionEnd ?? start;
    const before = editorTextarea.value.slice(0, start);
    const after = editorTextarea.value.slice(end);
    editorTextarea.value = `${before}${inserted}${after}`;
    editorTextarea.focus();
    editorTextarea.setSelectionRange(start + selectOffsetStart, start + selectOffsetEnd);
    editorTextarea.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const insertWrap = (open: string, close: string) => {
    const start = editorTextarea.selectionStart ?? editorTextarea.value.length;
    const end = editorTextarea.selectionEnd ?? start;
    const selected = editorTextarea.value.slice(start, end);
    if (selected) {
      const text = `${open}${selected}${close}`;
      replaceSelection(text, text.length, text.length);
    } else {
      const text = `${open}${close}`;
      replaceSelection(text, open.length, open.length);
    }
  };

  formatSelect.addEventListener("change", () => {
    const kind = formatSelect.value;
    if (!kind) return;
    formatSelect.value = "";

    const start = editorTextarea.selectionStart ?? editorTextarea.value.length;
    const end = editorTextarea.selectionEnd ?? start;
    const selected = editorTextarea.value.slice(start, end);

    switch (kind) {
      case "bold":
        insertWrap("**", "**");
        break;
      case "italic":
        insertWrap("*", "*");
        break;
      case "strike":
        insertWrap("~~", "~~");
        break;
      case "underline":
        insertWrap("<u>", "</u>");
        break;
      case "ruby":
        if (selected) {
          const open = `<ruby>${selected}<rt>`;
          const text = `${open}</rt></ruby>`;
          replaceSelection(text, open.length, open.length);
        } else {
          const open = "<ruby>";
          const text = `${open}<rt></rt></ruby>`;
          replaceSelection(text, open.length, open.length);
        }
        break;
      case "small":
        insertWrap("<small>", "</small>");
        break;
      case "sup":
        insertWrap("<sup>", "</sup>");
        break;
      case "sub":
        insertWrap("<sub>", "</sub>");
        break;
      case "code":
        insertWrap("`", "`");
        break;
      case "quote": {
        const needsLeadingNewline = start > 0 && editorTextarea.value[start - 1] !== "\n";
        const prefix = needsLeadingNewline ? "\n" : "";
        if (selected) {
          const quoted = selected
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n");
          const text = `${prefix}${quoted}`;
          replaceSelection(text, text.length, text.length);
        } else {
          const text = `${prefix}> `;
          replaceSelection(text, text.length, text.length);
        }
        break;
      }
      case "hr": {
        const before = editorTextarea.value.slice(0, start);
        const after = editorTextarea.value.slice(end);
        const lead = before.length === 0 ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
        const trail = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
        const text = `${lead}---${trail}`;
        replaceSelection(text, text.length, text.length);
        break;
      }
      default:
        break;
    }
  });
}

if (editorTextarea && previewToggleBtn && previewPanel && previewBody) {
  const PREVIEW_PREF_KEY = "solilu_composer_preview_open";
  let previewOpen = false;
  let previewTimer: number | undefined;
  let previewController: AbortController | null = null;

  const formEl = editorTextarea.closest("form");
  const csrfToken =
    formEl?.querySelector<HTMLInputElement>('input[name="csrf_token"]')?.value ?? "";

  const setPlaceholder = (message: string) => {
    previewBody.innerHTML = "";
    const p = document.createElement("p");
    p.className = "text-xs text-stone-400";
    p.textContent = message;
    previewBody.append(p);
  };

  const refreshPreview = async () => {
    if (!previewOpen) return;
    const raw = editorTextarea.value;
    if (!raw.trim()) {
      setPlaceholder(cm.previewEmpty);
      return;
    }
    if (!navigator.onLine) {
      setPlaceholder(cm.previewOffline);
      return;
    }

    previewController?.abort();
    previewController = new AbortController();

    try {
      const res = await fetch("/admin/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ contentMarkdown: raw }),
        signal: previewController.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { html?: string };
      if (!previewOpen) return;
      if (data.html) {
        previewBody.innerHTML = data.html;
      } else {
        setPlaceholder(cm.previewEmpty);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setPlaceholder(cm.previewError);
    }
  };

  const schedulePreview = () => {
    if (!previewOpen) return;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => {
      void refreshPreview();
    }, 220);
  };

  const applyPreviewState = (open: boolean, persistPref: boolean) => {
    previewOpen = open;
    previewToggleBtn.setAttribute("aria-pressed", previewOpen ? "true" : "false");
    previewToggleBtn.classList.toggle("bg-white", !previewOpen);
    previewToggleBtn.classList.toggle("border-green-200", !previewOpen);
    previewToggleBtn.classList.toggle("text-stone-600", !previewOpen);
    previewToggleBtn.classList.toggle("border-green-400", previewOpen);
    previewToggleBtn.classList.toggle("bg-green-50", previewOpen);
    previewToggleBtn.classList.toggle("text-green-900", previewOpen);
    previewPanel.classList.toggle("hidden", !previewOpen);

    if (persistPref) {
      try {
        localStorage.setItem(PREVIEW_PREF_KEY, previewOpen ? "1" : "0");
      } catch {
        // ignore storage errors
      }
    }

    if (previewOpen) {
      void refreshPreview();
    } else {
      previewController?.abort();
    }
  };

  previewToggleBtn.addEventListener("click", () => {
    applyPreviewState(!previewOpen, true);
  });

  editorTextarea.addEventListener("input", schedulePreview);

  try {
    if (localStorage.getItem(PREVIEW_PREF_KEY) === "1") {
      applyPreviewState(true, false);
    }
  } catch {
    // ignore storage errors
  }
}
