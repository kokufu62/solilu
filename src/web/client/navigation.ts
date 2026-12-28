// Shared client-side navigation & history helpers:
// - Keeps transient form pages (/admin/compose, /admin/posts/:id/edit, /admin/login) out of Back history
// - Prevents duplicate history entries on settings saves & post deletes
// - Preserves timeline filter/scroll position on "Back" links when returning to same-origin referrer
import { getClientMessages } from "../../i18n/client.js";
import { setButtonLoading } from "./button-loading.js";

const REFRESH_ON_BACK_KEY = "solilu_refresh_on_back";

interface SoliluNavWindow extends Window {
  __soliluBackRefreshInit?: boolean;
  __soliluSmartBackInit?: boolean;
  __soliluAjaxNavInit?: boolean;
}

function canSafelyGoBack(): boolean {
  if (window.history.length <= 1) return false;
  const nav = (window as unknown as { navigation?: { canGoBack?: boolean } }).navigation;
  if (nav && typeof nav.canGoBack === "boolean") {
    return nav.canGoBack;
  }
  return true;
}

export function getSameOriginReferrerPath(): string | null {
  if (!document.referrer) return null;
  try {
    const ref = new URL(document.referrer);
    if (ref.origin !== window.location.origin) return null;
    return `${ref.pathname}${ref.search}`;
  } catch {
    return null;
  }
}

export function navigateAfterSubmit(
  redirectUrl: string,
  options: { allowBack?: boolean } = {},
): void {
  let target: URL;
  try {
    target = new URL(redirectUrl, window.location.origin);
  } catch {
    window.location.replace("/");
    return;
  }
  if (target.origin !== window.location.origin) {
    window.location.replace("/");
    return;
  }
  const targetPath = `${target.pathname}${target.search}`;
  const currentPath = `${window.location.pathname}${window.location.search}`;

  if (
    options.allowBack &&
    targetPath !== currentPath &&
    canSafelyGoBack() &&
    getSameOriginReferrerPath() === targetPath
  ) {
    try {
      sessionStorage.setItem(REFRESH_ON_BACK_KEY, targetPath);
    } catch {
      // ignore storage errors
    }

    // Fallback in case history.back() is a no-op (e.g. index 0 with forward entries on browsers lacking Navigation API)
    const fallbackTimer = window.setTimeout(() => {
      try {
        sessionStorage.removeItem(REFRESH_ON_BACK_KEY);
      } catch {
        // ignore storage errors
      }
      window.location.replace(target.href);
    }, 180);

    window.addEventListener(
      "pagehide",
      () => {
        window.clearTimeout(fallbackTimer);
      },
      { once: true },
    );

    window.history.back();
    return;
  }
  window.location.replace(target.href);
}

export function initBackRefreshGuard(): void {
  const win = window as SoliluNavWindow;
  if (win.__soliluBackRefreshInit) return;
  win.__soliluBackRefreshInit = true;

  window.addEventListener("pageshow", (event) => {
    try {
      const expected = sessionStorage.getItem(REFRESH_ON_BACK_KEY);
      if (!expected) return;
      const current = `${window.location.pathname}${window.location.search}`;
      sessionStorage.removeItem(REFRESH_ON_BACK_KEY);
      if (expected === current && event.persisted) {
        window.location.reload();
      }
    } catch {
      // ignore storage errors
    }
  });
}

export function stripFlashQueryParam(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("msg")) return;
    url.searchParams.delete("msg");
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, "", next);
  } catch {
    // ignore history errors
  }
}

export function initSmartBackLinks(): void {
  const win = window as SoliluNavWindow;
  if (win.__soliluSmartBackInit) return;
  win.__soliluSmartBackInit = true;

  document.addEventListener("click", (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target as HTMLElement | null;
    const link = target?.closest<HTMLAnchorElement>("a[data-smart-back]");
    if (!link) return;

    const refPath = getSameOriginReferrerPath();
    if (!refPath || !canSafelyGoBack()) return;

    const href = link.getAttribute("href") ?? "/";
    let targetPath: string;
    try {
      const parsed = new URL(href, window.location.origin);
      if (parsed.origin !== window.location.origin) return;
      targetPath = `${parsed.pathname}${parsed.search}`;
    } catch {
      return;
    }

    const mode = link.dataset.smartBack;
    const matchesTimeline =
      mode === "timeline" &&
      (refPath === "/" || refPath.startsWith("/?") || refPath.startsWith("/tags/"));

    if (refPath === targetPath || matchesTimeline) {
      event.preventDefault();
      window.history.back();
    }
  });
}

export async function submitFormAjax(
  form: HTMLFormElement,
  submitter?: HTMLButtonElement | null,
): Promise<{ ok: true; redirectUrl: string } | { ok: false; status: number; error: string }> {
  const fd = new FormData(form);
  if (submitter?.name) {
    fd.append(submitter.name, submitter.value);
  }
  const action =
    (submitter?.getAttribute("formaction") || form.getAttribute("action")) ??
    window.location.pathname;
  const res = await fetch(action, {
    method: "POST",
    headers: { "X-Solilu-Ajax": "1" },
    body: fd,
    credentials: "same-origin",
  });
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    const data = (await res.json().catch(() => ({}))) as {
      ok?: unknown;
      redirectUrl?: unknown;
      error?: unknown;
    };
    if (res.ok && data.ok === true && typeof data.redirectUrl === "string") {
      return { ok: true, redirectUrl: data.redirectUrl };
    }
    return {
      ok: false,
      status: res.status,
      error: typeof data.error === "string" && data.error ? data.error : `HTTP ${res.status}`,
    };
  }
  if (ct.includes("text/plain")) {
    const text = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      error: text.trim() || `HTTP ${res.status}`,
    };
  }
  return {
    ok: false,
    status: res.status,
    error: `HTTP ${res.status}`,
  };
}

export function initAjaxNavForms(): void {
  const win = window as SoliluNavWindow;
  if (win.__soliluAjaxNavInit) return;
  win.__soliluAjaxNavInit = true;

  document.addEventListener("submit", async (event) => {
    if (event.defaultPrevented) return;
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form || form.method.toLowerCase() !== "post") return;

    const mode =
      form.dataset.ajaxNav ??
      form.closest<HTMLElement>("[data-ajax-nav-scope]")?.dataset.ajaxNavScope;
    if (mode !== "back" && mode !== "replace") return;

    event.preventDefault();
    if (form.dataset.soliluSubmitting === "1") return;
    form.dataset.soliluSubmitting = "1";

    const submitter =
      event.submitter instanceof HTMLButtonElement
        ? event.submitter
        : form.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)');

    if (submitter) {
      setButtonLoading(submitter, true, { disableButton: true });
    }

    const errorEl = form.querySelector<HTMLElement>("[data-form-error]");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.classList.add("hidden");
    }

    try {
      const result = await submitFormAjax(form, submitter);
      if (result.ok) {
        navigateAfterSubmit(result.redirectUrl, { allowBack: mode === "back" });
        return;
      }
      if (errorEl) {
        errorEl.textContent = result.error;
        errorEl.classList.remove("hidden");
      } else {
        window.alert(result.error);
      }
    } catch {
      const msg = getClientMessages().networkError;
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove("hidden");
      } else {
        window.alert(msg);
      }
    }

    delete form.dataset.soliluSubmitting;
    if (submitter) {
      setButtonLoading(submitter, false);
    }
  });
}
