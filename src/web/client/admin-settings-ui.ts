// Admin authentication status banner, WebAuthn registration helper, settings live previews, and floating unsaved-changes save bar
import { startRegistration } from "@simplewebauthn/browser";
import { getSoliluCore } from "./core-bridge.js";

export function setAuthStatus(message: string, isError = false): void {
  const el = document.getElementById("auth-status");
  if (!el) return;
  el.textContent = message;
  el.className = isError
    ? "mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
    : "mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800";
}

export async function runPasskeyRegistration(options: {
  button: HTMLButtonElement;
  label: string;
  waitingMessage: string;
  setupToken?: string;
  csrfToken?: string;
  federationEnabled?: boolean;
  onSuccess: () => void;
}): Promise<void> {
  const core = getSoliluCore();
  const cm = core.getClientMessages();
  core.setButtonLoading(options.button, true, { disableButton: true });

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.csrfToken) {
    headers["X-CSRF-Token"] = options.csrfToken;
  }

  try {
    setAuthStatus(options.waitingMessage);
    const optBody = options.setupToken !== undefined ? { setupToken: options.setupToken } : {};
    const optRes = await fetch("/admin/auth/register/options", {
      method: "POST",
      headers,
      body: JSON.stringify(optBody),
    });
    if (!optRes.ok) {
      const err = (await optRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || cm.failedRegOptions);
    }
    const { challengeId, options: regOptions } = await optRes.json();
    const attestation = await startRegistration({ optionsJSON: regOptions });

    const verifyBody: Record<string, unknown> = {
      challengeId,
      label: options.label,
      response: attestation,
    };
    if (options.setupToken !== undefined) {
      verifyBody.setupToken = options.setupToken;
    }
    if (options.federationEnabled !== undefined) {
      verifyBody.federationEnabled = options.federationEnabled;
    }

    const verifyRes = await fetch("/admin/auth/register/verify", {
      method: "POST",
      headers,
      body: JSON.stringify(verifyBody),
    });
    if (!verifyRes.ok) {
      const err = (await verifyRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || cm.failedPasskeyReg);
    }
    options.onSuccess();
  } catch (err) {
    setAuthStatus(err instanceof Error ? err.message : String(err), true);
    core.setButtonLoading(options.button, false);
  }
}

export function bindAdminSettingsControls(): void {
  const cm = getSoliluCore().getClientMessages();

  const addPasskeyBtn = document.getElementById("btn-add-passkey") as HTMLButtonElement | null;
  if (addPasskeyBtn && addPasskeyBtn.dataset.bound !== "1") {
    addPasskeyBtn.dataset.bound = "1";
    addPasskeyBtn.addEventListener("click", () => {
      const csrfToken = addPasskeyBtn.dataset.csrfToken ?? "";
      const labelInput = document.getElementById("add-passkey-label") as HTMLInputElement | null;
      const label = labelInput?.value?.trim() || "Backup Passkey";
      void runPasskeyRegistration({
        button: addPasskeyBtn,
        label,
        waitingMessage: cm.waitingNewPasskeyCreate,
        csrfToken,
        onSuccess: () => {
          window.location.replace(`/admin?msg=${encodeURIComponent(cm.passkeyAdded)}`);
        },
      });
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

  // Font size (xs / sm / md / lg / xl) live preview in Site Settings
  const fontSizeSelect = document.getElementById("input-font-size") as HTMLSelectElement | null;
  if (fontSizeSelect && fontSizeSelect.dataset.bound !== "1") {
    fontSizeSelect.dataset.bound = "1";
    fontSizeSelect.addEventListener("change", () => {
      const val = fontSizeSelect.value;
      if (val === "xs" || val === "sm" || val === "md" || val === "lg" || val === "xl") {
        document.documentElement.dataset.fontSize = val;
      }
    });
  }

  // Instant local image preview for profile avatar / header / icon file inputs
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

export function initAdminUnsavedBar(): () => void {
  const core = getSoliluCore();
  const cm = core.getClientMessages();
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
  let initialFontSize = document.documentElement.dataset.fontSize || "md";

  const setBarBusy = (busy: boolean) => {
    isBarSaving = busy;
    core.setButtonLoading(saveBtn, busy, { disableButton: true });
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

    const colorModeSelect = document.getElementById("input-color-mode") as HTMLSelectElement | null;
    const restoredMode = colorModeSelect?.value || initialColorMode;
    if (restoredMode === "dark" || restoredMode === "light" || restoredMode === "system") {
      document.documentElement.dataset.theme = restoredMode;
    }

    const fontSizeSelect = document.getElementById("input-font-size") as HTMLSelectElement | null;
    const restoredFontSize = fontSizeSelect?.value || initialFontSize;
    if (
      restoredFontSize === "xs" ||
      restoredFontSize === "sm" ||
      restoredFontSize === "md" ||
      restoredFontSize === "lg" ||
      restoredFontSize === "xl"
    ) {
      document.documentElement.dataset.fontSize = restoredFontSize;
    }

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
    initialFontSize = document.documentElement.dataset.fontSize || "md";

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
      for (let i = 0; i < ordered.length - 1; i++) {
        const form = ordered[i]!;
        const res = await core.submitFormAjax(form);
        if (!res.ok) {
          core.showToast(res.error, 3200);
          setBarBusy(false);
          syncBarUi();
          return;
        }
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

      const finalForm = ordered[ordered.length - 1]!;
      const primarySubmitter =
        finalForm.querySelector<HTMLButtonElement>(
          'button[type="submit"]:not([formaction]):not(:disabled)',
        ) ?? undefined;
      finalForm.requestSubmit(primarySubmitter);
    } catch {
      core.showToast(cm.networkError, 3200);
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
