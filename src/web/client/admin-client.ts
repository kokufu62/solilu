// Admin UI entrypoint: Passkey auth, admin settings controls, dedicated composer, and unified floating modal.
// Shared core helpers (i18n, toast, button spinner, AJAX nav, timeline state) come from window.__soliluCore
// registered by public-client.js to avoid duplicating them in both bundles.
import { startAuthentication } from "@simplewebauthn/browser";
import {
  bindAdminSettingsControls,
  initAdminUnsavedBar,
  runPasskeyRegistration,
  setAuthStatus,
} from "./admin-settings-ui.js";
import {
  bindFormatDropdown,
  bindLivePreview,
  createCompactMediaTile,
} from "./composer-helpers.js";
import { getSoliluCore } from "./core-bridge.js";
import {
  clearDraft,
  deleteClearDraftCookie,
  loadDraft,
  readClearDraftCookie,
  saveDraft,
} from "./draft-store.js";
import {
  appendUploadedVideoInputs,
  bindMediaPickerButton,
  extractVideoPoster,
  formatMediaBytes,
  MAX_MEDIA,
  type NewMediaItem,
  syncNewImageFilesToInput,
  uploadNewVideos,
  validateAndCreatePickedMedia,
} from "./media-upload.js";

const core = getSoliluCore();
const cm = core.getClientMessages();

// 1. Passkey Login
const loginBtn = document.getElementById("btn-passkey-login") as HTMLButtonElement | null;
if (loginBtn) {
  loginBtn.addEventListener("click", async () => {
    core.setButtonLoading(loginBtn, true, { disableButton: true });
    try {
      setAuthStatus(cm.waitingPasskeyAuth);
      const optRes = await fetch("/admin/auth/login/options", { method: "POST" });
      if (!optRes.ok) {
        const err = (await optRes.json().catch(() => ({}))) as { error?: string };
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
        const err = (await verifyRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || cm.failedPasskeyAuth);
      }
      core.clearTimelineSnapshot();
      window.location.replace("/admin/compose");
    } catch (err) {
      setAuthStatus(err instanceof Error ? err.message : String(err), true);
      core.setButtonLoading(loginBtn, false);
    }
  });
}

// 2. Initial Setup Passkey Registration
const setupBtn = document.getElementById("btn-passkey-setup") as HTMLButtonElement | null;
if (setupBtn) {
  setupBtn.addEventListener("click", () => {
    const setupToken = setupBtn.dataset.setupToken ?? "";
    const labelInput = document.getElementById("setup-passkey-label") as HTMLInputElement | null;
    const label = labelInput?.value?.trim() || "Primary Passkey";
    const federationCheckbox = document.getElementById(
      "setup-federation-enabled",
    ) as HTMLInputElement | null;
    const federationEnabled = federationCheckbox ? federationCheckbox.checked : undefined;
    void runPasskeyRegistration({
      button: setupBtn,
      label,
      waitingMessage: cm.waitingPasskeyCreate,
      setupToken,
      federationEnabled,
      onSuccess: () => {
        core.clearTimelineSnapshot();
        window.location.replace("/admin/compose");
      },
    });
  });
}

// 3. Admin Settings Controls + Floating Unsaved-Changes Save Bar
bindAdminSettingsControls();
const rebindAdminUnsavedBar = initAdminUnsavedBar();
window.addEventListener("solilu:admin-dom-updated", () => {
  bindAdminSettingsControls();
  rebindAdminUnsavedBar();
});

// 4. Dedicated Composer (/admin/compose) & Edit Page (/admin/posts/:id/edit)
function initDedicatedComposerPage(): void {
  const composerForm = document.getElementById("solilu-composer-form") as HTMLFormElement | null;
  const contentEl = document.getElementById("composer-content") as HTMLTextAreaElement | null;
  const cwEl = document.getElementById("composer-cw") as HTMLInputElement | null;
  const draftStatusEl = document.getElementById("draft-save-status");
  const offlineBannerEl = document.getElementById("offline-draft-banner");
  const publishBtn = document.getElementById("btn-publish-post") as HTMLButtonElement | null;
  const lengthWarningEl = document.getElementById("composer-length-warning");
  const formatSelect = document.getElementById("composer-format-select") as HTMLSelectElement | null;
  const previewToggleBtn = document.getElementById("btn-toggle-preview") as HTMLButtonElement | null;
  const previewPanel = document.getElementById("composer-preview-panel");
  const previewBody = document.getElementById("composer-preview-body");

  if (contentEl && formatSelect) {
    bindFormatDropdown(contentEl, formatSelect);
  }
  if (contentEl && previewToggleBtn && previewPanel && previewBody) {
    bindLivePreview(contentEl, previewToggleBtn, previewPanel, previewBody);
  }

  const maxContentLength = Number(contentEl?.dataset.maxLength) || 30_000;
  const lengthCounterThreshold = Math.max(0, maxContentLength - 2_000);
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
      } else if (len >= lengthCounterThreshold) {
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

  const imageInput = document.getElementById("composer-images") as HTMLInputElement | null;
  const addImagesBtn = document.getElementById("btn-add-images") as HTMLButtonElement | null;
  const previewList = document.getElementById("image-preview-list") as HTMLDivElement | null;
  const imageCountLabel = document.getElementById("image-count-label");
  const imageWarning = document.getElementById("image-picker-warning");
  const progressBox = document.getElementById("video-upload-progress");
  const progressStatus = document.getElementById("video-upload-status");
  const progressBar = document.getElementById("video-upload-bar") as HTMLDivElement | null;

  if (!imageInput || !addImagesBtn || !previewList) return;

  const selectedItems: NewMediaItem[] = [];

  const syncFileInput = (imagesOnly = false) => {
    syncNewImageFilesToInput(imageInput, composerForm, selectedItems, imagesOnly);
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

  bindMediaPickerButton({
    button: addImagesBtn,
    input: imageInput,
    canPick: () => selectedItems.length < MAX_MEDIA && !isUploadingVideos,
    hasExistingNewFiles: () => selectedItems.length > 0,
    syncFileInput: () => syncFileInput(),
  });

  imageInput.addEventListener("change", () => {
    const picked = Array.from(imageInput.files ?? []);
    if (picked.length === 0) {
      syncFileInput();
      return;
    }

    const { added, overflowed, skippedUnsupported } = validateAndCreatePickedMedia(
      picked,
      selectedItems.length,
    );
    selectedItems.push(...added);

    if (overflowed) {
      showWarning(cm.maxImagesWarning(MAX_MEDIA));
    } else if (skippedUnsupported) {
      showWarning(cm.unsupportedMediaWarning);
    } else {
      hideWarning();
    }

    syncFileInput();
    renderPreviews();

    for (const item of added) {
      if (item.kind !== "video") continue;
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

  if (!composerForm) return;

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
    if (publishBtn) core.setButtonLoading(publishBtn, true, { disableButton: true });
    addImagesBtn.disabled = true;
    addImagesBtn.classList.add("opacity-50");

    const videoItems = selectedItems.filter((item) => item.kind === "video");
    const csrfToken =
      composerForm.querySelector<HTMLInputElement>('input[name="csrf_token"]')?.value ?? "";
    const replyInput = composerForm.querySelector<HTMLInputElement>(
      'input[name="in_reply_to_post_id"]',
    );
    const draftKey = replyInput?.value ? `reply:${replyInput.value}` : "current";

    composerForm
      .querySelectorAll('input[data-uploaded-video-field="1"]')
      .forEach((el) => el.remove());

    try {
      const uploadedTokens = await uploadNewVideos({
        videoItems,
        csrfToken,
        onProgress: (text, pct) => setProgress(text, pct),
      });

      syncFileInput(true);
      if (videoItems.length > 0) {
        appendUploadedVideoInputs(composerForm, uploadedTokens);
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

      const result = await core.submitFormAjax(composerForm, publishBtn);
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

      const clearCookie = readClearDraftCookie();
      if (
        !clearCookie.confirmed ||
        targetUrl.pathname === "/admin/compose" ||
        targetUrl.pathname === "/admin/login"
      ) {
        window.location.replace(targetUrl.href);
        return;
      }

      cancelPendingDraftSave();
      await clearDraft(draftKey);
      deleteClearDraftCookie();
      core.markTimelinePostCreated(replyInput?.value || null);
      core.navigateAfterSubmit(targetUrl.href, { allowBack: true });
    } catch (err) {
      isUploadingVideos = false;
      isDraftSaveLocked = false;
      if (contentEl) contentEl.readOnly = false;
      if (cwEl) cwEl.readOnly = false;
      syncFileInput(false);
      setProgress(null);
      showWarning(err instanceof Error ? err.message : cm.videoUploadFailed, true);
      if (publishBtn) {
        core.setButtonLoading(publishBtn, false);
        syncContentSubmitDisabled();
      }
      addImagesBtn.disabled = selectedItems.length >= MAX_MEDIA;
      addImagesBtn.classList.toggle("opacity-50", addImagesBtn.disabled);
    }
  });
}

initDedicatedComposerPage();

// 5. Unified Floating Composer Modal (Create / Reply / Edit in one shared dialog)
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
  | ({ source: "new" } & NewMediaItem)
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
  const isFederationActive = form.dataset.federationActive !== "0";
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
      const restrictedLabel = isFederationActive
        ? cm.visibilityFollowersLabel
        : cm.visibilityPrivateLabel;
      visLabelEl.textContent =
        v === "followers" ? `🔒 ${restrictedLabel}` : `🌐 ${cm.visibilityPublicLabel}`;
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
    const newOnly = mediaItems.filter(
      (item): item is Extract<ModalMediaItem, { source: "new" }> => item.source === "new",
    );
    syncNewImageFilesToInput(fileInput, form, newOnly, imagesOnly);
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

  if (addMediaBtn && fileInput) {
    bindMediaPickerButton({
      button: addMediaBtn,
      input: fileInput,
      canPick: () => mediaItems.length < MAX_MEDIA && !isSubmitting,
      hasExistingNewFiles: () => mediaItems.some((it) => it.source === "new"),
      syncFileInput: () => syncFileInput(),
    });
  }

  fileInput?.addEventListener("change", () => {
    const picked = Array.from(fileInput.files ?? []);
    if (picked.length === 0) {
      syncFileInput();
      return;
    }
    const { added, overflowed, skippedUnsupported } = validateAndCreatePickedMedia(
      picked,
      mediaItems.length,
    );
    const taggedAdded = added.map((item) => ({ source: "new" as const, ...item }));
    mediaItems.push(...taggedAdded);

    if (overflowed) {
      showMediaWarn(cm.maxImagesWarning(MAX_MEDIA));
    } else if (skippedUnsupported) {
      showMediaWarn(cm.unsupportedMediaWarning);
    } else {
      hideMediaWarn();
    }
    syncFileInput();
    renderMediaPreviews();

    for (const item of taggedAdded) {
      if (item.kind !== "video") continue;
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
    if (submitBtn) core.setButtonLoading(submitBtn, true, { disableButton: true });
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
      const uploadedTokens = await uploadNewVideos({
        videoItems,
        csrfToken,
        onProgress: (text, pct) => setProg(text, pct),
      });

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
        appendUploadedVideoInputs(form, uploadedTokens);
        setProg(cm.publishingPost, 100);
      }

      const result = await core.submitFormAjax(form, submitBtn);
      if (!result.ok) {
        throw new Error(result.error);
      }

      if (activeMode === "create") {
        const clearCookie = readClearDraftCookie();
        if (!clearCookie.confirmed) {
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
        await clearDraft(activeDraftKey);
        if (clearCookie.draftKey && clearCookie.draftKey !== activeDraftKey) {
          await clearDraft(clearCookie.draftKey);
        }
        deleteClearDraftCookie();
      }

      if (dialog.open) dialog.close();
      isSubmitting = false;
      contentTa.readOnly = false;
      if (cwInput) cwInput.readOnly = false;
      if (submitBtn) core.setButtonLoading(submitBtn, false);
      editingPostId = null;
      mode = "create";
      resetFormState();

      if (activeMode === "edit" && activeEditId) {
        core.showToast(cm.toastPostUpdated);
        window.dispatchEvent(
          new CustomEvent("solilu:post-updated", { detail: { postId: activeEditId } }),
        );
      } else {
        core.showToast(cm.toastPostPublished);
        window.dispatchEvent(new CustomEvent("solilu:post-created", { detail: { replyToId } }));
      }
    } catch (err) {
      isSubmitting = false;
      contentTa.readOnly = false;
      if (cwInput) cwInput.readOnly = false;
      syncFileInput(false);
      setProg(null);
      showMediaWarn(err instanceof Error ? err.message : cm.videoUploadFailed, true);
      if (submitBtn) core.setButtonLoading(submitBtn, false);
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
      core.showToast(cm.toastLoadFailed);
    }
  };

  return { openComposeModal, openEditModal };
}

const { openComposeModal, openEditModal } = initUnifiedFloatingComposer();

(window as SoliluAdminModalsWindow).__soliluAdminModals = {
  openComposeModal,
  openEditModal,
};
