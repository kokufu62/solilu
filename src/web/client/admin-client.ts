import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { getClientMessages } from "../../i18n/client.js";

const cm = getClientMessages();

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
    loginBtn.disabled = true;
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
      window.location.href = "/admin/compose";
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      loginBtn.disabled = false;
    }
  });
}

// 2. Initial Setup Passkey Registration
const setupBtn = document.getElementById("btn-passkey-setup") as HTMLButtonElement | null;
if (setupBtn) {
  setupBtn.addEventListener("click", async () => {
    setupBtn.disabled = true;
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
      window.location.href = "/admin/compose";
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      setupBtn.disabled = false;
    }
  });
}

// 3. Add Secondary Passkey while authenticated
const addPasskeyBtn = document.getElementById("btn-add-passkey") as HTMLButtonElement | null;
if (addPasskeyBtn) {
  addPasskeyBtn.addEventListener("click", async () => {
    addPasskeyBtn.disabled = true;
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
      window.location.href = `/admin?msg=${encodeURIComponent(cm.passkeyAdded)}`;
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      addPasskeyBtn.disabled = false;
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

const composerForm = document.getElementById("solilu-composer-form") as HTMLFormElement | null;
const contentEl = document.getElementById("composer-content") as HTMLTextAreaElement | null;
const cwEl = document.getElementById("composer-cw") as HTMLInputElement | null;
const draftStatusEl = document.getElementById("draft-save-status");
const offlineBannerEl = document.getElementById("offline-draft-banner");
const publishBtn = document.getElementById("btn-publish-post") as HTMLButtonElement | null;

if (composerForm && contentEl && cwEl) {
  const replyInput = composerForm.querySelector<HTMLInputElement>(
    'input[name="in_reply_to_post_id"]',
  );
  const draftKey = replyInput?.value ? `reply:${replyInput.value}` : "current";

  const updateOnlineUi = () => {
    const offline = !navigator.onLine;
    if (publishBtn) publishBtn.disabled = offline;
    if (offlineBannerEl) {
      if (offline) {
        offlineBannerEl.textContent = cm.offlineBanner;
        offlineBannerEl.classList.remove("hidden");
      } else {
        offlineBannerEl.classList.add("hidden");
      }
    }
  };

  updateOnlineUi();
  void loadDraft(draftKey).then((draft) => {
    if (draft && !contentEl.value && !cwEl.value) {
      contentEl.value = draft.content;
      cwEl.value = draft.cw;
      if (draftStatusEl && (draft.content || draft.cw)) {
        draftStatusEl.textContent = cm.draftRestored;
      }
    }
  });

  let debounceTimer: number | undefined;
  const persist = () => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(async () => {
      await saveDraft(draftKey, {
        content: contentEl.value,
        cw: cwEl.value,
        updatedAt: Date.now(),
      });
      if (draftStatusEl) {
        draftStatusEl.textContent = contentEl.value || cwEl.value ? cm.draftSaved : "";
      }
    }, 300);
  };

  contentEl.addEventListener("input", persist);
  cwEl.addEventListener("input", persist);
  window.addEventListener("online", updateOnlineUi);
  window.addEventListener("offline", updateOnlineUi);
}

// 5. Multi-image attachment picker with live thumbnail previews and per-image ALT text (max 4)
const MAX_IMAGES = 4;
const imageInput = document.getElementById("composer-images") as HTMLInputElement | null;
const addImagesBtn = document.getElementById("btn-add-images") as HTMLButtonElement | null;
const previewList = document.getElementById("image-preview-list") as HTMLDivElement | null;
const imageCountLabel = document.getElementById("image-count-label");
const imageWarning = document.getElementById("image-picker-warning");

interface SelectedImageItem {
  file: File;
  objectUrl: string;
  alt: string;
}

if (imageInput && addImagesBtn && previewList) {
  const selectedItems: SelectedImageItem[] = [];

  const syncFileInput = () => {
    const dt = new DataTransfer();
    for (const item of selectedItems) {
      dt.items.add(item.file);
    }
    imageInput.files = dt.files;
  };

  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const renderPreviews = () => {
    if (imageCountLabel) {
      imageCountLabel.textContent = `${selectedItems.length}/${MAX_IMAGES}`;
    }
    addImagesBtn.disabled = selectedItems.length >= MAX_IMAGES;
    addImagesBtn.classList.toggle("opacity-50", selectedItems.length >= MAX_IMAGES);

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

      const imgWrap = document.createElement("div");
      imgWrap.className = "relative bg-stone-100";

      const img = document.createElement("img");
      img.src = item.objectUrl;
      img.alt = item.alt || item.file.name;
      img.className = "h-32 w-full object-cover";

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.setAttribute("aria-label", cm.removeImage);
      removeBtn.title = cm.removeImage;
      removeBtn.textContent = "×";
      removeBtn.className =
        "absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-stone-900/75 text-xs font-bold text-white hover:bg-[#dc2626]";
      removeBtn.addEventListener("click", () => {
        URL.revokeObjectURL(item.objectUrl);
        selectedItems.splice(index, 1);
        syncFileInput();
        if (imageWarning) imageWarning.classList.add("hidden");
        renderPreviews();
      });

      const altWrap = document.createElement("div");
      altWrap.className = "p-2";
      const altInput = document.createElement("input");
      altInput.type = "text";
      altInput.name = "image_alts";
      altInput.maxLength = 1000;
      altInput.value = item.alt;
      altInput.placeholder = `ALT (${formatBytes(item.file.size)})`;
      altInput.className =
        "w-full rounded-lg border border-green-200 px-2 py-1 text-xs focus:border-green-500 focus:outline-none";
      altInput.addEventListener("input", () => {
        item.alt = altInput.value;
        img.alt = item.alt || item.file.name;
      });
      altWrap.append(altInput);

      imgWrap.append(img, removeBtn);
      card.append(imgWrap, altWrap);
      previewList.append(card);
    });
  };

  addImagesBtn.addEventListener("click", () => {
    if (selectedItems.length >= MAX_IMAGES) return;
    // Reset input value temporarily so picking the same file again still triggers `change`
    const prevFiles = selectedItems.map((i) => i.file);
    imageInput.value = "";
    imageInput.click();
    // Restore previous files if user cancels the picker (checked on focus)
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

    const allowedTypes = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/avif",
      "image/gif",
    ]);
    let overflowed = false;
    for (const file of picked) {
      if (selectedItems.length >= MAX_IMAGES) {
        overflowed = true;
        break;
      }
      if (!allowedTypes.has(file.type.toLowerCase())) continue;
      selectedItems.push({
        file,
        objectUrl: URL.createObjectURL(file),
        alt: "",
      });
    }

    if (imageWarning) {
      if (overflowed) {
        imageWarning.textContent = cm.maxImagesWarning(MAX_IMAGES);
        imageWarning.classList.remove("hidden");
      } else {
        imageWarning.classList.add("hidden");
      }
    }

    syncFileInput();
    renderPreviews();
  });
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
