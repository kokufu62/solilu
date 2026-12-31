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
import { clearTimelineSnapshot, markTimelinePostCreated } from "./timeline-state.js";
import { showToast } from "./toast.js";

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
      clearTimelineSnapshot();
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
      clearTimelineSnapshot();
      window.location.replace("/admin/compose");
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      setButtonLoading(setupBtn, false);
    }
  });
}

// 3. Add Secondary Passkey & Admin Settings interactive controls (re-bindable after AJAX DOM swap)
function bindAdminSettingsControls(): void {
  const addPasskeyBtn = document.getElementById("btn-add-passkey") as HTMLButtonElement | null;
  if (addPasskeyBtn && addPasskeyBtn.dataset.bound !== "1") {
    addPasskeyBtn.dataset.bound = "1";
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

  // Theme color presets + custom picker with live preview
  const themeColorInput = document.getElementById("input-theme-color") as HTMLInputElement | null;
  const customHexLabel = document.getElementById("custom-theme-hex");
  const presetButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-theme-preset]"),
  );

  if (themeColorInput && themeColorInput.dataset.bound !== "1") {
    themeColorInput.dataset.bound = "1";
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
        themeColorInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
  }

  // Color mode (system / light / dark) live preview in Site Settings
  const colorModeSelect = document.getElementById("input-color-mode") as HTMLSelectElement | null;
  if (colorModeSelect && colorModeSelect.dataset.bound !== "1") {
    colorModeSelect.dataset.bound = "1";
    colorModeSelect.addEventListener("change", () => {
      const val = colorModeSelect.value;
      if (val === "dark" || val === "light" || val === "system") {
        document.documentElement.dataset.theme = val;
      }
    });
  }

  // Instant local image preview for profile avatar / header file inputs
  document.querySelectorAll<HTMLInputElement>("input[type='file'][data-preview-img]").forEach((input) => {
    if (input.dataset.bound === "1") return;
    input.dataset.bound = "1";
    const targetId = input.dataset.previewImg;
    const hideId = input.dataset.previewHide;
    const initialImgEl = targetId
      ? (document.getElementById(targetId) as HTMLImageElement | null)
      : null;
    if (initialImgEl && initialImgEl.dataset.origSrc === undefined) {
      initialImgEl.dataset.origSrc = initialImgEl.getAttribute("src") ?? "";
      initialImgEl.dataset.origHidden = initialImgEl.classList.contains("hidden") ? "1" : "0";
    }
    const initialHideEl = hideId ? document.getElementById(hideId) : null;
    if (initialHideEl && initialHideEl.dataset.origHidden === undefined) {
      initialHideEl.dataset.origHidden = initialHideEl.classList.contains("hidden") ? "1" : "0";
    }
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      const imgEl = targetId ? (document.getElementById(targetId) as HTMLImageElement | null) : null;
      if (!imgEl) return;
      const prevUrl = imgEl.dataset.blobUrl;
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      const url = URL.createObjectURL(file);
      imgEl.dataset.blobUrl = url;
      imgEl.src = url;
      imgEl.classList.remove("hidden");
      if (hideId) {
        document.getElementById(hideId)?.classList.add("hidden");
      }
    });
  });
}

// 3b. Floating unsaved-changes save bar for /admin settings forms
interface FieldSnapshot {
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  kind: "file" | "check" | "value";
  checked: boolean;
  value: string;
}

function captureFormSnapshot(form: HTMLFormElement): FieldSnapshot[] {
  const list: FieldSnapshot[] = [];
  for (const el of Array.from(form.elements)) {
    if (
      !(
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
      )
    ) {
      continue;
    }
    if (!el.name || el.disabled) continue;
    if (el instanceof HTMLInputElement) {
      const t = el.type.toLowerCase();
      if (t === "hidden" || t === "submit" || t === "button" || t === "reset" || t === "image") {
        continue;
      }
      if (t === "file") {
        list.push({ el, kind: "file", checked: false, value: "" });
      } else if (t === "checkbox" || t === "radio") {
        list.push({ el, kind: "check", checked: el.checked, value: el.value });
      } else {
        list.push({ el, kind: "value", checked: false, value: el.value });
      }
    } else {
      list.push({ el, kind: "value", checked: false, value: el.value });
    }
  }
  return list;
}

function isSnapshotDirty(snapshot: FieldSnapshot[]): boolean {
  for (const item of snapshot) {
    if (item.kind === "file") {
      if (item.el instanceof HTMLInputElement && (item.el.files?.length ?? 0) > 0) {
        return true;
      }
    } else if (item.kind === "check") {
      if (item.el instanceof HTMLInputElement && item.el.checked !== item.checked) {
        return true;
      }
    } else if (item.el.value !== item.value) {
      return true;
    }
  }
  return false;
}

function initAdminUnsavedBar(): () => void {
  const bar = document.getElementById("solilu-unsaved-bar");
  const labelEl = bar?.querySelector<HTMLElement>("[data-unsaved-bar-label]") ?? null;
  const saveBtn = bar?.querySelector<HTMLButtonElement>("[data-unsaved-bar-save]") ?? null;
  const discardBtn = bar?.querySelector<HTMLButtonElement>("[data-unsaved-bar-discard]") ?? null;
  if (!bar || !saveBtn || !discardBtn) return () => {};

  let tracked: Array<{ form: HTMLFormElement; snapshot: FieldSnapshot[] }> = [];
  let isBarSaving = false;
  let initialThemeColor =
    document.documentElement.style.getPropertyValue("--solilu-brand").trim() || "#22c55e";
  let initialColorMode = document.documentElement.dataset.theme || "system";

  const setBarBusy = (busy: boolean) => {
    isBarSaving = busy;
    setButtonLoading(saveBtn, busy, { disableButton: true });
    discardBtn.disabled = busy;
  };

  const getDirtyForms = (): HTMLFormElement[] =>
    tracked.filter((entry) => isSnapshotDirty(entry.snapshot)).map((entry) => entry.form);

  const syncBarUi = () => {
    const dirty = getDirtyForms();
    const visible = dirty.length > 0;
    bar.classList.toggle("solilu-unsaved-bar-show", visible);
    bar.setAttribute("aria-hidden", visible ? "false" : "true");
    document.body.classList.toggle("solilu-unsaved-bar-visible", visible);
    if (labelEl) {
      labelEl.textContent =
        dirty.length > 1 ? cm.unsavedChangesCount(dirty.length) : cm.unsavedChangesLabel;
    }
  };

  const restoreLivePreviews = () => {
    // Restore theme color CSS variable + preset highlight + custom hex label
    const themeInput = document.getElementById("input-theme-color") as HTMLInputElement | null;
    const restoredHex = (themeInput?.value || initialThemeColor).toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(restoredHex)) {
      document.documentElement.style.setProperty("--solilu-brand", restoredHex);
      const customHexLabel = document.getElementById("custom-theme-hex");
      if (customHexLabel) customHexLabel.textContent = restoredHex;
      document.querySelectorAll<HTMLButtonElement>("[data-theme-preset]").forEach((btn) => {
        const isMatch = btn.dataset.themePreset?.toLowerCase() === restoredHex;
        btn.classList.toggle("ring-2", isMatch);
        btn.classList.toggle("ring-stone-700", isMatch);
        btn.classList.toggle("ring-offset-2", isMatch);
      });
    }

    // Restore color mode dataset attribute
    const colorModeSelect = document.getElementById("input-color-mode") as HTMLSelectElement | null;
    const restoredMode = colorModeSelect?.value || initialColorMode;
    if (restoredMode === "dark" || restoredMode === "light" || restoredMode === "system") {
      document.documentElement.dataset.theme = restoredMode;
    }

    // Restore profile avatar / header previews
    document
      .querySelectorAll<HTMLInputElement>("input[type='file'][data-preview-img]")
      .forEach((input) => {
        const targetId = input.dataset.previewImg;
        const hideId = input.dataset.previewHide;
        const imgEl = targetId
          ? (document.getElementById(targetId) as HTMLImageElement | null)
          : null;
        if (imgEl) {
          const blobUrl = imgEl.dataset.blobUrl;
          if (blobUrl) {
            URL.revokeObjectURL(blobUrl);
            delete imgEl.dataset.blobUrl;
          }
          const origSrc = imgEl.dataset.origSrc ?? "";
          if (origSrc) {
            imgEl.src = origSrc;
          } else {
            imgEl.removeAttribute("src");
          }
          imgEl.classList.toggle("hidden", imgEl.dataset.origHidden === "1");
        }
        if (hideId) {
          const hideEl = document.getElementById(hideId);
          if (hideEl) {
            hideEl.classList.toggle("hidden", hideEl.dataset.origHidden === "1");
          }
        }
      });
  };

  const rebindForms = () => {
    setBarBusy(false);
    initialThemeColor =
      document.documentElement.style.getPropertyValue("--solilu-brand").trim() || "#22c55e";
    initialColorMode = document.documentElement.dataset.theme || "system";

    const scope = document.querySelector<HTMLElement>('[data-ajax-nav-scope="replace"]') ?? document;
    const forms = Array.from(scope.querySelectorAll<HTMLFormElement>('form[data-dirty-save-form="1"]'));
    tracked = forms.map((form) => {
      if (form.dataset.dirtyTracked !== "1") {
        form.dataset.dirtyTracked = "1";
        form.addEventListener("input", syncBarUi);
        form.addEventListener("change", syncBarUi);
        form.addEventListener("submit", (event) => {
          if (!event.defaultPrevented && !isBarSaving) {
            setBarBusy(true);
          }
        });
      }
      return { form, snapshot: captureFormSnapshot(form) };
    });
    syncBarUi();
  };

  discardBtn.addEventListener("click", () => {
    if (isBarSaving) return;
    for (const entry of tracked) {
      if (isSnapshotDirty(entry.snapshot)) {
        entry.form.reset();
      }
    }
    restoreLivePreviews();
    syncBarUi();
  });

  saveBtn.addEventListener("click", async () => {
    if (isBarSaving) return;
    const dirty = getDirtyForms();
    if (dirty.length === 0) {
      syncBarUi();
      return;
    }

    // Validate all dirty forms before submitting any of them
    for (const form of dirty) {
      if (!form.reportValidity()) {
        return;
      }
    }

    // Order /admin/settings last so any locale change reload happens after other dirty forms are saved
    const ordered = [...dirty].sort((a, b) => {
      const aIsSettings = (a.getAttribute("action") ?? "") === "/admin/settings" ? 1 : 0;
      const bIsSettings = (b.getAttribute("action") ?? "") === "/admin/settings" ? 1 : 0;
      return aIsSettings - bIsSettings;
    });

    setBarBusy(true);

    try {
      // Save preceding dirty forms sequentially via AJAX
      for (let i = 0; i < ordered.length - 1; i++) {
        const form = ordered[i]!;
        const res = await submitFormAjax(form);
        if (!res.ok) {
          showToast(res.error, 3200);
          setBarBusy(false);
          syncBarUi();
          return;
        }
        // Session expired during multi-form save: redirect to login immediately instead of marking forms saved
        try {
          const dest = new URL(res.redirectUrl, window.location.origin);
          if (dest.origin === window.location.origin && dest.pathname === "/admin/login") {
            window.location.replace(dest.href);
            return;
          }
        } catch {
          // ignore malformed redirect URL
        }
        const entry = tracked.find((t) => t.form === form);
        if (entry) {
          form.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((fi) => {
            fi.value = "";
          });
          entry.snapshot = captureFormSnapshot(form);
        }
      }

      // Submit the final form through the standard AJAX handler (swaps DOM in place, preserves scroll, shows toast)
      const finalForm = ordered[ordered.length - 1]!;
      const primarySubmitter =
        finalForm.querySelector<HTMLButtonElement>(
          'button[type="submit"]:not([formaction]):not(:disabled)',
        ) ?? undefined;
      finalForm.requestSubmit(primarySubmitter);
    } catch {
      showToast(cm.networkError, 3200);
      setBarBusy(false);
      syncBarUi();
    }
  });

  window.addEventListener("solilu:ajax-form-settled", (event) => {
    const detail = (event as CustomEvent<{ form?: HTMLFormElement; ok?: boolean }>).detail;
    if (detail?.ok === false) {
      setBarBusy(false);
      syncBarUi();
    }
  });

  rebindForms();
  return rebindForms;
}

bindAdminSettingsControls();
const rebindAdminUnsavedBar = initAdminUnsavedBar();
window.addEventListener("solilu:admin-dom-updated", () => {
  bindAdminSettingsControls();
  rebindAdminUnsavedBar();
});

// 4. Offline Draft Storage (IndexedDB) + Online/Offline Awareness for PWA Composer
const DRAFT_DB_NAME = "solilu-drafts";
const DRAFT_STORE = "drafts";

interface ComposerDraft {
  content: string;
  cw: string;
  updatedAt: number;
}

let draftDbPromise: Promise<IDBDatabase> | null = null;

function openDraftDb(): Promise<IDBDatabase> {
  if (draftDbPromise) {
    return draftDbPromise;
  }
  draftDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DRAFT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DRAFT_STORE)) {
        req.result.createObjectStore(DRAFT_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        draftDbPromise = null;
      };
      db.onclose = () => {
        draftDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      draftDbPromise = null;
      reject(req.error);
    };
  });
  return draftDbPromise;
}

const draftKeyEpoch = new Map<string, number>();
const draftKeyQueue = new Map<string, Promise<void>>();

function enqueueDraftOp(key: string, op: () => Promise<void>): Promise<void> {
  const prev = draftKeyQueue.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(op);
  draftKeyQueue.set(key, next);
  void next.finally(() => {
    if (draftKeyQueue.get(key) === next) {
      draftKeyQueue.delete(key);
    }
  });
  return next;
}

function saveDraft(key: string, draft: ComposerDraft): Promise<void> {
  const epoch = (draftKeyEpoch.get(key) ?? 0) + 1;
  draftKeyEpoch.set(key, epoch);
  return enqueueDraftOp(key, async () => {
    if (draftKeyEpoch.get(key) !== epoch) return;
    try {
      const db = await openDraftDb();
      if (draftKeyEpoch.get(key) !== epoch) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, "readwrite");
        tx.objectStore(DRAFT_STORE).put(draft, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      if (draftKeyEpoch.get(key) !== epoch) return;
      try {
        localStorage.setItem(`solilu_draft:${key}`, JSON.stringify(draft));
      } catch {
        // ignore restricted storage
      }
    }
  });
}

async function loadDraft(key: string): Promise<ComposerDraft | null> {
  const pending = draftKeyQueue.get(key);
  if (pending) {
    await pending.catch(() => {});
  }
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

function clearDraft(key: string): Promise<void> {
  const epoch = (draftKeyEpoch.get(key) ?? 0) + 1;
  draftKeyEpoch.set(key, epoch);
  try {
    localStorage.removeItem(`solilu_draft:${key}`);
  } catch {
    // ignore storage errors
  }
  return enqueueDraftOp(key, async () => {
    if (draftKeyEpoch.get(key) !== epoch) return;
    try {
      const db = await openDraftDb();
      if (draftKeyEpoch.get(key) !== epoch) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, "readwrite");
        tx.objectStore(DRAFT_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore indexedDB errors
    }
  });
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
      if (!contentEl.value && !cwEl.value) {
        await clearDraft(draftKey);
      } else {
        await saveDraft(draftKey, {
          content: contentEl.value,
          cw: cwEl.value,
          updatedAt: Date.now(),
        });
      }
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

function formatMediaBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Shared ALT text modal editor (#solilu-alt-modal) used by both /admin/compose and floating modal
let activeAltSaveCallback: ((nextAlt: string) => void) | null = null;
let altModalBound = false;

function openAltEditorModal(options: {
  kind: "image" | "video";
  srcUrl: string;
  posterUrl?: string | null;
  alt: string;
  meta?: string;
  onSave: (nextAlt: string) => void;
}): void {
  const dlg = document.getElementById("solilu-alt-modal") as HTMLDialogElement | null;
  const previewWrap = document.getElementById("solilu-alt-preview-wrap");
  const input = document.getElementById("solilu-alt-input") as HTMLTextAreaElement | null;
  const metaEl = document.getElementById("solilu-alt-meta");
  const countEl = document.getElementById("solilu-alt-count");
  const saveBtn = document.getElementById("solilu-alt-save") as HTMLButtonElement | null;

  if (!dlg || !previewWrap || !input || !saveBtn) return;

  const updateCount = () => {
    if (countEl) countEl.textContent = `${input.value.length} / 1000`;
  };

  if (!altModalBound) {
    altModalBound = true;
    input.addEventListener("input", updateCount);
    input.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        saveBtn.click();
      }
    });
    saveBtn.addEventListener("click", () => {
      const cb = activeAltSaveCallback;
      activeAltSaveCallback = null;
      const val = input.value.slice(0, 1000);
      dlg.close();
      cb?.(val);
    });
    dlg.addEventListener("close", () => {
      activeAltSaveCallback = null;
      previewWrap.innerHTML = "";
    });
  }

  activeAltSaveCallback = options.onSave;
  previewWrap.innerHTML = "";
  if (options.kind === "video") {
    const vid = document.createElement("video");
    vid.src = options.posterUrl ? options.srcUrl : `${options.srcUrl}#t=0.001`;
    if (options.posterUrl) vid.poster = options.posterUrl;
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "metadata";
    vid.className = "max-h-40 w-full bg-stone-950 object-contain";
    previewWrap.append(vid);
  } else {
    const img = document.createElement("img");
    img.src = options.srcUrl;
    img.alt = options.alt;
    img.className = "max-h-44 w-full object-contain bg-stone-100";
    previewWrap.append(img);
  }

  input.value = options.alt;
  if (metaEl) metaEl.textContent = options.meta ?? "";
  updateCount();

  if (!dlg.open) {
    dlg.showModal();
  }
  window.setTimeout(() => {
    input.focus({ preventScroll: true });
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // ignore
    }
  }, 40);
}

function createCompactMediaTile(options: {
  kind: "image" | "video";
  srcUrl: string;
  posterUrl?: string | null;
  alt: string;
  meta?: string;
  durationSec?: number | null;
  disabled: () => boolean;
  onRemove: () => void;
  onAltChange: (nextAlt: string) => void;
}): HTMLDivElement {
  const tile = document.createElement("div");
  tile.className =
    "relative overflow-hidden rounded-xl border border-green-200/80 bg-stone-100 shadow-xs";

  if (options.kind === "video") {
    const vid = document.createElement("video");
    vid.src = options.posterUrl ? options.srcUrl : `${options.srcUrl}#t=0.001`;
    if (options.posterUrl) vid.poster = options.posterUrl;
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "metadata";
    vid.className = "h-20 w-full bg-stone-950 object-contain";
    tile.append(vid);

    const badge = document.createElement("span");
    badge.className =
      "pointer-events-none absolute left-1 top-1 z-10 rounded bg-stone-950/75 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold leading-none text-white";
    badge.textContent =
      options.durationSec && options.durationSec > 0
        ? `▶ ${formatDuration(options.durationSec)}`
        : "▶ VIDEO";
    tile.append(badge);
  } else {
    const img = document.createElement("img");
    img.src = options.srcUrl;
    img.alt = options.alt;
    img.loading = "lazy";
    img.className = "h-20 w-full object-cover";
    tile.append(img);
  }

  // Bottom-left ALT modal button
  const hasAlt = options.alt.trim().length > 0;
  const altBtn = document.createElement("button");
  altBtn.type = "button";
  altBtn.setAttribute("aria-label", cm.editAlt);
  altBtn.title = hasAlt ? `${cm.editAlt}: ${options.alt}` : cm.editAlt;
  altBtn.textContent = hasAlt ? "✓ ALT" : "ALT";
  altBtn.className = hasAlt
    ? "absolute bottom-1 left-1 z-10 cursor-pointer rounded-md bg-green-600/90 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white shadow-xs transition hover:bg-green-500"
    : "absolute bottom-1 left-1 z-10 cursor-pointer rounded-md bg-stone-950/65 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white/90 shadow-xs transition hover:bg-stone-900/85";
  altBtn.addEventListener("click", () => {
    if (options.disabled()) return;
    openAltEditorModal({
      kind: options.kind,
      srcUrl: options.srcUrl,
      posterUrl: options.posterUrl,
      alt: options.alt,
      meta: options.meta,
      onSave: options.onAltChange,
    });
  });

  // Top-right remove button
  const rmBtn = document.createElement("button");
  rmBtn.type = "button";
  rmBtn.setAttribute("aria-label", cm.removeImage);
  rmBtn.title = cm.removeImage;
  rmBtn.textContent = "×";
  rmBtn.className =
    "absolute right-1 top-1 z-10 inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-stone-900/75 text-xs font-bold leading-none text-white transition hover:bg-[#dc2626]";
  rmBtn.addEventListener("click", () => {
    if (options.disabled()) return;
    options.onRemove();
  });

  tile.append(altBtn, rmBtn);
  return tile;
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

    // Keep hidden image_alts inputs in sync with currently selected image files
    if (composerForm) {
      composerForm.querySelectorAll('input[data-image-alt-field="1"]').forEach((el) => el.remove());
      for (const item of selectedItems) {
        if (item.kind !== "image") continue;
        const hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = "image_alts";
        hidden.value = item.alt;
        hidden.dataset.imageAltField = "1";
        composerForm.append(hidden);
      }
    }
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
      const tile = createCompactMediaTile({
        kind: item.kind,
        srcUrl: item.objectUrl,
        posterUrl: item.posterUrl,
        alt: item.alt,
        meta: formatMediaBytes(item.file.size),
        durationSec: item.durationSec,
        disabled: () => isUploadingVideos,
        onRemove: () => {
          URL.revokeObjectURL(item.objectUrl);
          if (item.posterUrl) URL.revokeObjectURL(item.posterUrl);
          selectedItems.splice(index, 1);
          syncFileInput();
          hideWarning();
          renderPreviews();
        },
        onAltChange: (nextAlt) => {
          item.alt = nextAlt;
          syncFileInput();
          renderPreviews();
        },
      });
      previewList.append(tile);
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

        // Always synchronize <input type="file"> (omitting already-uploaded videos) before form submit
        syncFileInput(true);
        if (videoItems.length > 0) {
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
        markTimelinePostCreated(replyInput?.value || null);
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

// 6. Reusable formatting snippet dropdown & striped live preview helpers
function bindFormatDropdown(
  editorTextarea: HTMLTextAreaElement,
  formatSelect: HTMLSelectElement,
): void {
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
        const lead =
          before.length === 0
            ? ""
            : before.endsWith("\n\n")
              ? ""
              : before.endsWith("\n")
                ? "\n"
                : "\n\n";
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

function bindLivePreview(
  editorTextarea: HTMLTextAreaElement,
  previewToggleBtn: HTMLButtonElement,
  previewPanel: HTMLElement,
  previewBody: HTMLElement,
  options: { compactToggleStyle?: boolean } = {},
): { refresh: () => void; syncPref: () => void; clear: () => void; cancelPending: () => void } {
  const PREVIEW_PREF_KEY = "solilu_composer_preview_open";
  let previewOpen = false;
  let previewTimer: number | undefined;
  let previewController: AbortController | null = null;

  const formEl = editorTextarea.closest("form");
  const getCsrfToken = () =>
    formEl?.querySelector<HTMLInputElement>('input[name="csrf_token"]')?.value ?? "";

  const setPlaceholder = (message: string) => {
    previewBody.innerHTML = "";
    const p = document.createElement("p");
    p.className = "text-xs text-stone-400";
    p.textContent = message;
    previewBody.append(p);
  };

  const cancelPending = () => {
    if (previewTimer !== undefined) {
      window.clearTimeout(previewTimer);
      previewTimer = undefined;
    }
    if (previewController) {
      previewController.abort();
      previewController = null;
    }
  };

  const clear = () => {
    cancelPending();
    if (previewOpen) {
      setPlaceholder(cm.previewEmpty);
    } else {
      previewBody.innerHTML = "";
    }
  };

  const refreshPreview = async () => {
    cancelPending();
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

    const controller = new AbortController();
    previewController = controller;

    try {
      const res = await fetch("/admin/preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": getCsrfToken(),
        },
        body: JSON.stringify({ contentMarkdown: raw }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { html?: string };
      if (previewController !== controller || !previewOpen) return;
      if (data.html) {
        previewBody.innerHTML = data.html;
      } else {
        setPlaceholder(cm.previewEmpty);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (previewController !== controller || !previewOpen) return;
      setPlaceholder(cm.previewError);
    }
  };

  const schedulePreview = () => {
    if (!previewOpen) return;
    if (previewTimer !== undefined) window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => {
      previewTimer = undefined;
      void refreshPreview();
    }, 220);
  };

  const applyPreviewState = (open: boolean, persistPref: boolean) => {
    previewOpen = open;
    previewToggleBtn.setAttribute("aria-pressed", previewOpen ? "true" : "false");
    if (options.compactToggleStyle) {
      previewToggleBtn.classList.toggle("bg-green-100/80", previewOpen);
      previewToggleBtn.classList.toggle("text-green-800", previewOpen);
      previewToggleBtn.classList.toggle("text-stone-600", !previewOpen);
    } else {
      previewToggleBtn.classList.toggle("bg-white", !previewOpen);
      previewToggleBtn.classList.toggle("border-green-200", !previewOpen);
      previewToggleBtn.classList.toggle("text-stone-600", !previewOpen);
      previewToggleBtn.classList.toggle("border-green-400", previewOpen);
      previewToggleBtn.classList.toggle("bg-green-50", previewOpen);
      previewToggleBtn.classList.toggle("text-green-900", previewOpen);
    }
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
      cancelPending();
      previewBody.innerHTML = "";
    }
  };

  previewToggleBtn.addEventListener("click", () => {
    applyPreviewState(!previewOpen, true);
  });

  editorTextarea.addEventListener("input", schedulePreview);

  const syncPref = () => {
    let desired = previewOpen;
    try {
      desired = localStorage.getItem(PREVIEW_PREF_KEY) === "1";
    } catch {
      // ignore storage errors
    }
    applyPreviewState(desired, false);
  };

  syncPref();
  return { refresh: () => void refreshPreview(), syncPref, clear, cancelPending };
}

// Bind dedicated page (/admin/compose & /admin/posts/:id/edit) format + preview
const formatSelect = document.getElementById("composer-format-select") as HTMLSelectElement | null;
const previewToggleBtn = document.getElementById("btn-toggle-preview") as HTMLButtonElement | null;
const previewPanel = document.getElementById("composer-preview-panel");
const previewBody = document.getElementById("composer-preview-body");
const editorTextarea = document.getElementById("composer-content") as HTMLTextAreaElement | null;

if (editorTextarea && formatSelect) {
  bindFormatDropdown(editorTextarea, formatSelect);
}
if (editorTextarea && previewToggleBtn && previewPanel && previewBody) {
  bindLivePreview(editorTextarea, previewToggleBtn, previewPanel, previewBody);
}

// 7. Unified Floating Composer Modal (Create / Reply / Edit in one shared dialog)
interface FloatingReplyTarget {
  id: string;
  preview: string;
  visibility: string;
}

interface SoliluAdminModalsWindow extends Window {
  __soliluAdminModals?: {
    openComposeModal: (replyTarget?: FloatingReplyTarget | null) => void;
    openEditModal: (postId: string) => void;
  };
}

type ModalMediaItem =
  | {
      source: "new";
      kind: "image" | "video";
      mimeType: string;
      file: File;
      objectUrl: string;
      alt: string;
      posterBlob?: Blob | null;
      posterUrl?: string | null;
      durationSec?: number | null;
    }
  | {
      source: "existing";
      id: string;
      kind: "image" | "video";
      publicUrl: string;
      posterUrl: string | null;
      alt: string;
    };

function initUnifiedFloatingComposer(): {
  openComposeModal: (replyTarget?: FloatingReplyTarget | null) => void;
  openEditModal: (postId: string) => void;
} {
  const dialog = document.getElementById("solilu-compose-modal") as HTMLDialogElement | null;
  const form = document.getElementById("modal-composer-form") as HTMLFormElement | null;
  if (!dialog || !form) {
    return {
      openComposeModal: (replyTarget) => {
        const url = replyTarget
          ? `/admin/compose?replyTo=${encodeURIComponent(replyTarget.id)}`
          : "/admin/compose";
        window.location.assign(url);
      },
      openEditModal: (postId) => {
        window.location.assign(`/admin/posts/${encodeURIComponent(postId)}/edit`);
      },
    };
  }

  const contentTa = form.querySelector<HTMLTextAreaElement>("[data-composer-content]");
  const cwInput = form.querySelector<HTMLInputElement>("[data-composer-cw]");
  const cwWrap = form.querySelector<HTMLElement>("[data-modal-cw-wrap]");
  const cwToggleBtn = form.querySelector<HTMLButtonElement>("[data-modal-cw-toggle]");
  const visInput = form.querySelector<HTMLInputElement>("[data-modal-vis-input]");
  const visToggleBtn = form.querySelector<HTMLButtonElement>("[data-modal-vis-toggle]");
  const visLabelEl = form.querySelector<HTMLElement>("[data-modal-vis-label]");
  const replyInput = form.querySelector<HTMLInputElement>("[data-modal-reply-input]");
  const replyBanner = form.querySelector<HTMLElement>("[data-modal-reply-banner]");
  const replyTextEl = form.querySelector<HTMLElement>("[data-modal-reply-text]");
  const replyClearBtn = form.querySelector<HTMLButtonElement>("[data-modal-reply-clear]");
  const editAttFlag = form.querySelector<HTMLInputElement>("[data-edit-attachments-flag]");
  const submitBtn = form.querySelector<HTMLButtonElement>("[data-composer-submit]");
  const charCountEl = form.querySelector<HTMLElement>("[data-char-count]");
  const lengthWarnEl = form.querySelector<HTMLElement>("[data-composer-length-warning]");
  const draftStatusEl = form.querySelector<HTMLElement>("[data-draft-status]");
  const offlineBannerEl = form.querySelector<HTMLElement>("[data-offline-banner]");
  const fmtSelect = form.querySelector<HTMLSelectElement>("[data-composer-format-select]");
  const prevBtn = form.querySelector<HTMLButtonElement>("[data-composer-preview-toggle]");
  const prevPanel = form.querySelector<HTMLElement>("[data-composer-preview-panel]");
  const prevBody = form.querySelector<HTMLElement>("[data-composer-preview-body]");
  const fileInput = form.querySelector<HTMLInputElement>("[data-composer-files]");
  const addMediaBtn = form.querySelector<HTMLButtonElement>("[data-btn-add-media]");
  const mediaCountEl = form.querySelector<HTMLElement>("[data-media-count]");
  const mediaWarnEl = form.querySelector<HTMLElement>("[data-media-warning]");
  const mediaListEl = form.querySelector<HTMLElement>("[data-media-preview-list]");
  const progBox = form.querySelector<HTMLElement>("[data-video-progress]");
  const progStatus = form.querySelector<HTMLElement>("[data-video-status]");
  const progBar = form.querySelector<HTMLDivElement>("[data-video-bar]");
  const sensitiveCheck = form.querySelector<HTMLInputElement>('input[name="is_sensitive"]');

  const defaultVis = form.dataset.defaultVisibility === "followers" ? "followers" : "public";
  const publishLabel = submitBtn?.dataset.labelPublish || submitBtn?.textContent?.trim() || "Post";
  const updateLabel = submitBtn?.dataset.labelUpdate || "Update";
  const maxLen = Number(contentTa?.dataset.maxLength) || 30_000;
  const counterThreshold = Math.max(0, maxLen - 2_000);

  const mediaItems: ModalMediaItem[] = [];
  let mode: "create" | "edit" = "create";
  let editingPostId: string | null = null;
  let editLoadSeq = 0;
  let composeLoadSeq = 0;
  let isSubmitting = false;
  let draftTimer: number | undefined;
  let currentDraftKey = "current";

  const cancelDraftTimer = () => {
    if (draftTimer !== undefined) {
      window.clearTimeout(draftTimer);
      draftTimer = undefined;
    }
  };

  if (contentTa && fmtSelect) {
    bindFormatDropdown(contentTa, fmtSelect);
  }
  const previewCtrl =
    contentTa && prevBtn && prevPanel && prevBody
      ? bindLivePreview(contentTa, prevBtn, prevPanel, prevBody, { compactToggleStyle: true })
      : null;

  const setVis = (v: "public" | "followers") => {
    if (visInput) visInput.value = v;
    if (visLabelEl) {
      visLabelEl.textContent =
        v === "followers" ? `🔒 ${cm.visibilityFollowersLabel}` : `🌐 ${cm.visibilityPublicLabel}`;
    }
  };

  const setVisReadOnly = (readOnly: boolean) => {
    if (!visToggleBtn) return;
    visToggleBtn.disabled = readOnly;
    visToggleBtn.classList.toggle("cursor-not-allowed", readOnly);
    visToggleBtn.classList.toggle("opacity-75", readOnly);
    visToggleBtn.classList.toggle("bg-stone-100", readOnly);
    visToggleBtn.classList.toggle("text-stone-500", readOnly);
    visToggleBtn.classList.toggle("cursor-pointer", !readOnly);
    visToggleBtn.classList.toggle("bg-green-100/80", !readOnly);
    visToggleBtn.classList.toggle("text-green-800", !readOnly);
    visToggleBtn.classList.toggle("hover:bg-green-200/70", !readOnly);
  };

  const setCwOpen = (open: boolean) => {
    if (cwWrap) cwWrap.classList.toggle("hidden", !open);
    if (cwToggleBtn) {
      cwToggleBtn.setAttribute("aria-pressed", open ? "true" : "false");
      cwToggleBtn.classList.toggle("bg-green-100/90", open);
      cwToggleBtn.classList.toggle("text-green-800", open);
      cwToggleBtn.classList.toggle("bg-green-50", !open);
      cwToggleBtn.classList.toggle("text-stone-600", !open);
    }
  };

  const showMediaWarn = (msg: string, isError = false) => {
    if (!mediaWarnEl) return;
    mediaWarnEl.textContent = msg;
    mediaWarnEl.className = isError
      ? "px-3.5 pb-2 text-xs font-medium text-red-700"
      : "px-3.5 pb-2 text-xs font-medium text-amber-800";
    mediaWarnEl.classList.remove("hidden");
  };

  const hideMediaWarn = () => {
    mediaWarnEl?.classList.add("hidden");
  };

  const setProg = (statusText: string | null, pct = 0) => {
    if (!progBox || !progStatus || !progBar) return;
    if (!statusText) {
      progBox.classList.add("hidden");
      progBar.style.width = "0%";
      progStatus.textContent = "";
      return;
    }
    progBox.classList.remove("hidden");
    progStatus.textContent = statusText;
    progBar.style.width = `${Math.min(100, Math.max(0, Math.round(pct)))}%`;
  };

  const syncFileInput = (imagesOnly = false) => {
    if (!fileInput) return;
    const dt = new DataTransfer();
    for (const item of mediaItems) {
      if (item.source !== "new") continue;
      if (imagesOnly && item.kind !== "image") continue;
      dt.items.add(item.file);
    }
    fileInput.files = dt.files;

    // Keep hidden image_alts inputs in sync with currently selected new image files
    form.querySelectorAll('input[data-image-alt-field="1"]').forEach((el) => el.remove());
    for (const item of mediaItems) {
      if (item.source !== "new" || item.kind !== "image") continue;
      const hidden = document.createElement("input");
      hidden.type = "hidden";
      hidden.name = "image_alts";
      hidden.value = item.alt;
      hidden.dataset.imageAltField = "1";
      form.append(hidden);
    }
  };

  const syncSubmitState = () => {
    if (!submitBtn || !contentTa) return;
    const len = contentTa.value.length;
    const isOver = len > maxLen;
    const hasContent = contentTa.value.trim().length > 0 || mediaItems.length > 0;
    const offline = !navigator.onLine;

    if (charCountEl) {
      charCountEl.textContent = String(len);
      charCountEl.classList.toggle("text-red-600", isOver);
      charCountEl.classList.toggle("text-stone-400", !isOver);
    }
    if (lengthWarnEl) {
      if (isOver) {
        lengthWarnEl.textContent = cm.postLengthExceeded(len, maxLen, len - maxLen);
        lengthWarnEl.classList.remove("hidden", "text-stone-400");
        lengthWarnEl.classList.add("text-red-600");
      } else if (len >= counterThreshold) {
        lengthWarnEl.textContent = cm.postLengthCounter(len, maxLen);
        lengthWarnEl.classList.remove("hidden", "text-red-600");
        lengthWarnEl.classList.add("text-stone-400");
      } else {
        lengthWarnEl.textContent = "";
        lengthWarnEl.classList.add("hidden");
      }
    }
    if (offlineBannerEl) {
      if (offline) {
        offlineBannerEl.textContent = cm.offlineBanner;
        offlineBannerEl.classList.remove("hidden");
      } else {
        offlineBannerEl.classList.add("hidden");
      }
    }
    submitBtn.disabled = offline || isOver || isSubmitting || contentTa.disabled || !hasContent;
  };

  const clearMediaItems = () => {
    for (const item of mediaItems.splice(0)) {
      if (item.source === "new") {
        URL.revokeObjectURL(item.objectUrl);
        if (item.posterUrl) URL.revokeObjectURL(item.posterUrl);
      }
    }
    syncFileInput();
  };

  const renderMediaPreviews = () => {
    if (mediaCountEl) mediaCountEl.textContent = `${mediaItems.length}/${MAX_MEDIA}`;
    if (addMediaBtn) {
      addMediaBtn.disabled = mediaItems.length >= MAX_MEDIA || isSubmitting;
      addMediaBtn.classList.toggle("opacity-50", addMediaBtn.disabled);
      addMediaBtn.classList.toggle("text-green-700", mediaItems.length > 0);
    }
    if (!mediaListEl) return;
    mediaListEl.innerHTML = "";
    if (mediaItems.length === 0) {
      mediaListEl.classList.add("hidden");
      mediaListEl.classList.remove("grid");
      syncSubmitState();
      return;
    }

    mediaListEl.classList.remove("hidden");
    mediaListEl.classList.add("grid");

    mediaItems.forEach((item, index) => {
      const tile = createCompactMediaTile({
        kind: item.kind,
        srcUrl: item.source === "new" ? item.objectUrl : item.publicUrl,
        posterUrl: item.posterUrl ?? null,
        alt: item.alt,
        meta: item.source === "new" ? formatMediaBytes(item.file.size) : "",
        durationSec: item.source === "new" ? item.durationSec : null,
        disabled: () => isSubmitting,
        onRemove: () => {
          if (item.source === "new") {
            URL.revokeObjectURL(item.objectUrl);
            if (item.posterUrl) URL.revokeObjectURL(item.posterUrl);
          }
          mediaItems.splice(index, 1);
          syncFileInput();
          hideMediaWarn();
          renderMediaPreviews();
        },
        onAltChange: (nextAlt) => {
          item.alt = nextAlt;
          syncFileInput();
          renderMediaPreviews();
        },
      });
      mediaListEl.append(tile);
    });
    syncSubmitState();
  };

  const resetFormState = () => {
    cancelDraftTimer();
    clearMediaItems();
    renderMediaPreviews();
    if (contentTa) {
      contentTa.disabled = false;
      contentTa.readOnly = false;
      contentTa.value = "";
    }
    if (cwInput) {
      cwInput.readOnly = false;
      cwInput.value = "";
    }
    setCwOpen(false);
    if (sensitiveCheck) sensitiveCheck.checked = false;
    if (draftStatusEl) draftStatusEl.textContent = "";
    if (fmtSelect) fmtSelect.value = "";
    if (replyInput) replyInput.value = "";
    replyBanner?.classList.add("hidden");
    replyBanner?.classList.remove("flex");
    if (replyTextEl) replyTextEl.textContent = "";
    hideMediaWarn();
    setProg(null);
    form
      .querySelectorAll('input[data-uploaded-video-field="1"], input[data-keep-att-field="1"]')
      .forEach((el) => el.remove());
    previewCtrl?.clear();
    syncSubmitState();
  };

  dialog.addEventListener("close", () => {
    cancelDraftTimer();
    previewCtrl?.cancelPending();
    editLoadSeq++;
    composeLoadSeq++;
    if (mode === "edit" && !isSubmitting) {
      editingPostId = null;
      resetFormState();
      mode = "create";
    }
  });

  visToggleBtn?.addEventListener("click", () => {
    if (mode === "edit") return;
    const next = visInput?.value === "followers" ? "public" : "followers";
    setVis(next);
  });

  cwToggleBtn?.addEventListener("click", () => {
    const willOpen = cwWrap?.classList.contains("hidden") ?? true;
    setCwOpen(willOpen);
    if (willOpen) {
      cwInput?.focus();
    } else if (cwInput) {
      cwInput.value = "";
      scheduleDraftSave();
    }
  });

  replyClearBtn?.addEventListener("click", () => {
    cancelDraftTimer();
    if (replyInput) replyInput.value = "";
    replyBanner?.classList.add("hidden");
    replyBanner?.classList.remove("flex");
    if (replyTextEl) replyTextEl.textContent = "";
    currentDraftKey = "current";
    setVis(defaultVis);
    scheduleDraftSave();
  });

  window.addEventListener("online", syncSubmitState);
  window.addEventListener("offline", syncSubmitState);

  const scheduleDraftSave = () => {
    if (mode !== "create" || isSubmitting || !contentTa || !cwInput) return;
    cancelDraftTimer();
    const targetKey = currentDraftKey;
    draftTimer = window.setTimeout(async () => {
      draftTimer = undefined;
      if (mode !== "create" || isSubmitting || currentDraftKey !== targetKey) return;
      if (!contentTa.value && !cwInput.value) {
        await clearDraft(targetKey);
      } else {
        await saveDraft(targetKey, {
          content: contentTa.value,
          cw: cwInput.value,
          updatedAt: Date.now(),
        });
      }
      if (draftStatusEl && !isSubmitting && mode === "create" && currentDraftKey === targetKey) {
        draftStatusEl.textContent = contentTa.value || cwInput.value ? cm.draftSaved : "";
      }
    }, 350);
  };

  contentTa?.addEventListener("input", () => {
    syncSubmitState();
    scheduleDraftSave();
  });
  cwInput?.addEventListener("input", scheduleDraftSave);

  addMediaBtn?.addEventListener("click", () => {
    if (!fileInput || mediaItems.length >= MAX_MEDIA || isSubmitting) return;
    const prevNewCount = mediaItems.filter((it) => it.source === "new").length;
    fileInput.value = "";
    fileInput.click();
    window.addEventListener(
      "focus",
      () => {
        window.setTimeout(() => {
          if (fileInput.files?.length === 0 && prevNewCount > 0) {
            syncFileInput();
          }
        }, 300);
      },
      { once: true },
    );
  });

  fileInput?.addEventListener("change", () => {
    const picked = Array.from(fileInput.files ?? []);
    if (picked.length === 0) {
      syncFileInput();
      return;
    }
    let overflowed = false;
    let skipped = false;
    const newVideos: Array<Extract<ModalMediaItem, { source: "new" }>> = [];

    for (const file of picked) {
      if (mediaItems.length >= MAX_MEDIA) {
        overflowed = true;
        break;
      }
      const resolved = resolveMediaKind(file);
      if (!resolved) {
        skipped = true;
        continue;
      }
      const maxBytes = resolved.kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
      if (file.size === 0 || file.size > maxBytes) {
        skipped = true;
        continue;
      }
      const item: Extract<ModalMediaItem, { source: "new" }> = {
        source: "new",
        kind: resolved.kind,
        mimeType: resolved.mimeType,
        file,
        objectUrl: URL.createObjectURL(file),
        alt: "",
      };
      mediaItems.push(item);
      if (item.kind === "video") newVideos.push(item);
    }

    if (overflowed) {
      showMediaWarn(cm.maxImagesWarning(MAX_MEDIA));
    } else if (skipped) {
      showMediaWarn(cm.unsupportedMediaWarning);
    } else {
      hideMediaWarn();
    }
    syncFileInput();
    renderMediaPreviews();

    for (const item of newVideos) {
      void extractVideoPoster(item.objectUrl).then(({ posterBlob, durationSec }) => {
        if (!mediaItems.includes(item)) return;
        item.posterBlob = posterBlob;
        item.durationSec = durationSec;
        if (posterBlob) item.posterUrl = URL.createObjectURL(posterBlob);
        renderMediaPreviews();
      });
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSubmitting || !contentTa) return;
    if (contentTa.value.length > maxLen) {
      syncSubmitState();
      contentTa.focus();
      return;
    }

    const activeMode = mode;
    const activeEditId = editingPostId;
    const activeDraftKey = currentDraftKey;
    if (activeMode === "edit" && !activeEditId) return;

    isSubmitting = true;
    cancelDraftTimer();
    previewCtrl?.cancelPending();
    hideMediaWarn();
    contentTa.readOnly = true;
    if (cwInput) cwInput.readOnly = true;
    if (submitBtn) setButtonLoading(submitBtn, true, { disableButton: true });
    if (addMediaBtn) addMediaBtn.disabled = true;

    const csrfToken =
      form.querySelector<HTMLInputElement>('input[name="csrf_token"]')?.value ?? "";
    const videoItems = mediaItems.filter(
      (it): it is Extract<ModalMediaItem, { source: "new" }> =>
        it.source === "new" && it.kind === "video",
    );
    const existingItems = mediaItems.filter(
      (it): it is Extract<ModalMediaItem, { source: "existing" }> => it.source === "existing",
    );
    const replyToId = activeMode === "create" ? replyInput?.value.trim() || null : null;

    form
      .querySelectorAll('input[data-uploaded-video-field="1"], input[data-keep-att-field="1"]')
      .forEach((el) => el.remove());

    try {
      const uploadedTokens: Array<{ token: string; alt: string }> = [];
      for (let i = 0; i < videoItems.length; i++) {
        const item = videoItems[i]!;
        const basePct = (i / videoItems.length) * 100;
        const spanPct = 100 / videoItems.length;

        setProg(cm.preparingVideo, basePct + spanPct * 0.05);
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
          | { mode: "direct-gcs"; uploadUrl: string; uploadTicket: string }
          | { mode: "server"; uploadUrl: string };

        let token: string;
        if (initData.mode === "direct-gcs") {
          const putRes = await xhrUploadWithProgress(
            "PUT",
            initData.uploadUrl,
            sanitizedBlob,
            { "Content-Type": item.mimeType },
            (ratio) => {
              setProg(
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
          if (item.posterBlob) compFd.append("poster", item.posterBlob, "poster.jpg");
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
          if (item.posterBlob) upFd.append("poster", item.posterBlob, "poster.jpg");
          const upRes = await xhrUploadWithProgress(
            "POST",
            initData.uploadUrl,
            upFd,
            { "X-CSRF-Token": csrfToken },
            (ratio) => {
              setProg(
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

      if (activeMode === "edit") {
        for (const kept of existingItems) {
          const idIn = document.createElement("input");
          idIn.type = "hidden";
          idIn.name = "keep_attachment_ids";
          idIn.value = kept.id;
          idIn.dataset.keepAttField = "1";
          const altIn = document.createElement("input");
          altIn.type = "hidden";
          altIn.name = "keep_attachment_alts";
          altIn.value = kept.alt;
          altIn.dataset.keepAttField = "1";
          form.append(idIn, altIn);
        }
      }

      syncFileInput(true);
      if (videoItems.length > 0) {
        for (const u of uploadedTokens) {
          const tIn = document.createElement("input");
          tIn.type = "hidden";
          tIn.name = "uploaded_media_tokens";
          tIn.value = u.token;
          tIn.dataset.uploadedVideoField = "1";
          const aIn = document.createElement("input");
          aIn.type = "hidden";
          aIn.name = "uploaded_media_alts";
          aIn.value = u.alt;
          aIn.dataset.uploadedVideoField = "1";
          form.append(tIn, aIn);
        }
        setProg(cm.publishingPost, 100);
      }

      const result = await submitFormAjax(form, submitBtn);
      if (!result.ok) {
        throw new Error(result.error);
      }

      if (activeMode === "create") {
        const clearMatch = document.cookie.match(/(?:^|;\s*)solilu_clear_draft=([^;]+)/);
        const publishConfirmed = Boolean(clearMatch);
        if (!publishConfirmed) {
          let target: URL;
          try {
            target = new URL(result.redirectUrl, window.location.origin);
          } catch {
            target = new URL("/", window.location.origin);
          }
          if (target.origin !== window.location.origin) {
            window.location.replace("/");
            return;
          }
          const msg = target.searchParams.get("msg");
          if (msg) throw new Error(msg);
          window.location.replace(target.href);
          return;
        }
        const cookieDraftKey = clearMatch?.[1] ? decodeURIComponent(clearMatch[1]) : null;
        await clearDraft(activeDraftKey);
        if (cookieDraftKey && cookieDraftKey !== activeDraftKey) {
          await clearDraft(cookieDraftKey);
        }
        const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `solilu_clear_draft=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
      }

      if (dialog.open) dialog.close();
      isSubmitting = false;
      contentTa.readOnly = false;
      if (cwInput) cwInput.readOnly = false;
      if (submitBtn) setButtonLoading(submitBtn, false);
      editingPostId = null;
      mode = "create";
      resetFormState();

      if (activeMode === "edit" && activeEditId) {
        showToast(cm.toastPostUpdated);
        window.dispatchEvent(
          new CustomEvent("solilu:post-updated", { detail: { postId: activeEditId } }),
        );
      } else {
        showToast(cm.toastPostPublished);
        window.dispatchEvent(new CustomEvent("solilu:post-created", { detail: { replyToId } }));
      }
    } catch (err) {
      isSubmitting = false;
      contentTa.readOnly = false;
      if (cwInput) cwInput.readOnly = false;
      syncFileInput(false);
      setProg(null);
      showMediaWarn(err instanceof Error ? err.message : cm.videoUploadFailed, true);
      if (submitBtn) setButtonLoading(submitBtn, false);
      if (addMediaBtn) addMediaBtn.disabled = mediaItems.length >= MAX_MEDIA;
      syncSubmitState();
    }
  });

  const openComposeModal = (replyTarget?: FloatingReplyTarget | null) => {
    if (isSubmitting) return;
    const seq = ++composeLoadSeq;
    const prevMode = mode;
    const nextReplyId = replyTarget?.id ?? "";
    const prevReplyId = replyInput?.value ?? "";
    mode = "create";
    editingPostId = null;
    editLoadSeq++;
    cancelDraftTimer();
    form.action = "/admin/posts";
    if (editAttFlag) editAttFlag.value = "0";
    if (submitBtn) submitBtn.textContent = publishLabel;
    setVisReadOnly(false);

    if (prevMode === "edit" || nextReplyId !== prevReplyId) {
      resetFormState();
    }

    if (replyInput) replyInput.value = nextReplyId;
    currentDraftKey = nextReplyId ? `reply:${nextReplyId}` : "current";

    if (replyTarget) {
      if (replyTextEl) {
        replyTextEl.textContent = `${cm.replyBannerPrefix}${replyTarget.preview}`;
      }
      replyBanner?.classList.remove("hidden");
      replyBanner?.classList.add("flex");
      setVis(replyTarget.visibility === "followers" ? "followers" : defaultVis);
    } else {
      replyBanner?.classList.add("hidden");
      replyBanner?.classList.remove("flex");
      setVis(defaultVis);
    }

    previewCtrl?.syncPref();
    syncSubmitState();
    if (!dialog.open) {
      dialog.showModal();
    }

    const targetDraftKey = currentDraftKey;
    if (contentTa && cwInput && !contentTa.value && !cwInput.value) {
      void loadDraft(targetDraftKey).then((draft) => {
        if (
          seq !== composeLoadSeq ||
          !dialog.open ||
          mode !== "create" ||
          currentDraftKey !== targetDraftKey
        ) {
          return;
        }
        if (draft && (draft.content || draft.cw) && !contentTa.value && !cwInput.value) {
          contentTa.value = draft.content;
          cwInput.value = draft.cw;
          if (draft.cw) setCwOpen(true);
          if (draftStatusEl) {
            draftStatusEl.textContent = cm.draftRestored;
          }
          syncSubmitState();
          previewCtrl?.refresh();
        }
      });
    }

    window.setTimeout(() => {
      if (seq !== composeLoadSeq || !dialog.open || mode !== "create") return;
      contentTa?.focus({ preventScroll: true });
      if (contentTa) {
        const end = contentTa.value.length;
        try {
          contentTa.setSelectionRange(end, end);
        } catch {
          // ignore
        }
      }
    }, 60);
  };

  const openEditModal = async (postId: string) => {
    if (isSubmitting) return;
    const seq = ++editLoadSeq;
    composeLoadSeq++;
    cancelDraftTimer();
    mode = "edit";
    editingPostId = postId;
    form.action = `/admin/posts/${encodeURIComponent(postId)}/edit`;
    if (editAttFlag) editAttFlag.value = "1";
    if (submitBtn) submitBtn.textContent = updateLabel;
    setVisReadOnly(true);
    if (visLabelEl) visLabelEl.textContent = "…";

    resetFormState();
    previewCtrl?.syncPref();
    if (contentTa) contentTa.disabled = true;
    if (submitBtn) submitBtn.disabled = true;
    if (!dialog.open) dialog.showModal();

    try {
      const res = await fetch(`/admin/posts/${encodeURIComponent(postId)}/data`, {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        contentMarkdown: string;
        cwSummary: string;
        isSensitive: boolean;
        visibility: string;
        attachments?: Array<{
          id: string;
          publicUrl: string;
          posterUrl: string | null;
          mediaType: string;
          altText: string;
        }>;
      };
      if (seq !== editLoadSeq || mode !== "edit" || !dialog.open) return;

      setVis(data.visibility === "followers" ? "followers" : "public");
      clearMediaItems();
      for (const att of data.attachments ?? []) {
        mediaItems.push({
          source: "existing",
          id: att.id,
          kind: att.mediaType.toLowerCase().startsWith("video/") ? "video" : "image",
          publicUrl: att.publicUrl,
          posterUrl: att.posterUrl ?? null,
          alt: att.altText ?? "",
        });
      }
      renderMediaPreviews();

      if (contentTa) {
        contentTa.disabled = false;
        contentTa.value = data.contentMarkdown ?? "";
      }
      if (cwInput) cwInput.value = data.cwSummary ?? "";
      setCwOpen(Boolean(data.cwSummary));
      if (sensitiveCheck) sensitiveCheck.checked = Boolean(data.isSensitive);
      previewCtrl?.syncPref();
      syncSubmitState();

      window.setTimeout(() => {
        if (seq !== editLoadSeq || mode !== "edit" || !dialog.open) return;
        contentTa?.focus({ preventScroll: true });
      }, 40);
    } catch {
      if (seq !== editLoadSeq) return;
      dialog.close();
      showToast(cm.toastLoadFailed);
    }
  };

  return { openComposeModal, openEditModal };
}

const { openComposeModal, openEditModal } = initUnifiedFloatingComposer();

(window as SoliluAdminModalsWindow).__soliluAdminModals = {
  openComposeModal,
  openEditModal,
};
