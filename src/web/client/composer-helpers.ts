// Shared composer UI helpers: ALT text editor modal, compact media tile, formatting dropdown, live preview
import { getSoliluCore } from "./core-bridge.js";
import { formatDuration } from "./media-upload.js";

let activeAltSaveCallback: ((nextAlt: string) => void) | null = null;
let altModalBound = false;

export function openAltEditorModal(options: {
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

export function createCompactMediaTile(options: {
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
  const cm = getSoliluCore().getClientMessages();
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

export function bindFormatDropdown(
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

export function bindLivePreview(
  editorTextarea: HTMLTextAreaElement,
  previewToggleBtn: HTMLButtonElement,
  previewPanel: HTMLElement,
  previewBody: HTMLElement,
  options: { compactToggleStyle?: boolean } = {},
): { refresh: () => void; syncPref: () => void; clear: () => void; cancelPending: () => void } {
  const cm = getSoliluCore().getClientMessages();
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
