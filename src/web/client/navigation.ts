// Shared client-side navigation & history helpers:
// - Keeps transient form pages (/admin/compose, /admin/posts/:id/edit, /admin/login) out of Back history
// - Prevents duplicate history entries & scroll jumps on settings saves (AJAX DOM swap + toast)
// - Handles in-place post deletion on timeline and remaining-thread redirects on /posts/:id
// - Closes open post menus on navigation / bfcache restore so menus never flash open on return
import { getClientMessages } from "../../i18n/client.js";
import { setButtonLoading } from "./button-loading.js";
import {
  clearTimelineSnapshot,
  markTimelinePostDeleted,
  markTimelinePostMutated,
  markTimelineRestorePending,
  readTimelineSnapshot,
} from "./timeline-state.js";
import { showToast } from "./toast.js";

const REFRESH_ON_BACK_KEY = "solilu_refresh_on_back";

interface SoliluNavWindow extends Window {
  __soliluBackRefreshInit?: boolean;
  __soliluSmartBackInit?: boolean;
  __soliluAjaxNavInit?: boolean;
}

export function closeAllPostMenus(): void {
  document.querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]").forEach((el) => {
    el.open = false;
  });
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
  closeAllPostMenus();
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

  // Always close post menus before page is cached in bfcache
  window.addEventListener("pagehide", () => {
    closeAllPostMenus();
  });

  window.addEventListener("pageshow", (event) => {
    closeAllPostMenus();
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
    const msg = url.searchParams.get("msg");
    if (!url.searchParams.has("msg")) return;
    url.searchParams.delete("msg");
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, "", next);
    if (msg) {
      showToast(msg);
    }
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
    const refPath = getSameOriginReferrerPath();
    const matchesTimeline =
      mode === "timeline" &&
      Boolean(refPath && (refPath === "/" || refPath.startsWith("/?") || refPath.startsWith("/tags/")));

    if (refPath && canSafelyGoBack() && (refPath === targetPath || matchesTimeline)) {
      if (mode === "timeline") {
        markTimelineRestorePending(refPath);
      }
      event.preventDefault();
      window.history.back();
      return;
    }

    // Fallback normal navigation to timeline (e.g. after reload/nested link when referrer no longer matches):
    // mark restore pending if we hold a fresh snapshot for the target timeline URL.
    if (mode === "timeline") {
      const snap = readTimelineSnapshot();
      if (snap && snap.url === targetPath) {
        markTimelineRestorePending(targetPath);
      }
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

/**
 * Replaces the settings/admin scope in-place after an AJAX POST while preserving
 * exact scroll position and <details> open states, and displays the flash message as a toast.
 */
async function refreshReplaceScopeInPlace(redirectUrl: string): Promise<boolean> {
  let target: URL;
  try {
    target = new URL(redirectUrl, window.location.origin);
  } catch {
    return false;
  }
  if (target.origin !== window.location.origin || target.pathname !== window.location.pathname) {
    return false;
  }

  const currentScope = document.querySelector<HTMLElement>('[data-ajax-nav-scope="replace"]');
  if (!currentScope) return false;

  const savedScrollY = window.scrollY;
  const openDetailsKeys = new Set<string>();
  currentScope.querySelectorAll<HTMLDetailsElement>("details").forEach((d, idx) => {
    if (d.open) {
      openDetailsKeys.add(d.dataset.keepOpenKey || `idx:${idx}`);
    }
  });

  const flashMsg = target.searchParams.get("msg") ?? "";
  // Fetch clean URL (without ?msg= so flash banner doesn't cause layout shift above scrolled viewport)
  const cleanUrl = new URL(target.href);
  cleanUrl.searchParams.delete("msg");

  try {
    const res = await fetch(cleanUrl.href, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "text/html" },
    });
    if (!res.ok) return false;
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const nextScope = doc.querySelector<HTMLElement>('[data-ajax-nav-scope="replace"]');
    if (!nextScope) return false;

    // If locale or federation mode changed, do a clean navigation so sidebar, modals, and i18n refresh cleanly
    const nextHtml = doc.documentElement;
    if (nextHtml.lang && nextHtml.lang !== document.documentElement.lang) {
      return false;
    }
    if (
      nextHtml.dataset.federation &&
      nextHtml.dataset.federation !== document.documentElement.dataset.federation
    ) {
      return false;
    }
    const nextTheme = nextHtml.dataset.theme;
    if (nextTheme) document.documentElement.dataset.theme = nextTheme;
    const nextFontSize = nextHtml.dataset.fontSize;
    if (nextFontSize) document.documentElement.dataset.fontSize = nextFontSize;
    const nextBrand = nextHtml.style.getPropertyValue("--solilu-brand");
    if (nextBrand) document.documentElement.style.setProperty("--solilu-brand", nextBrand);
    if (doc.title) document.title = doc.title;

    // Revoke any preview Blob URLs before replacing DOM to prevent memory leaks
    currentScope.querySelectorAll<HTMLElement>("[data-blob-url]").forEach((el) => {
      const blobUrl = el.dataset.blobUrl;
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        delete el.dataset.blobUrl;
      }
    });

    // Swap main settings scope
    currentScope.innerHTML = nextScope.innerHTML;

    // Restore <details> open states so sections the user was editing stay open
    currentScope.querySelectorAll<HTMLDetailsElement>("details").forEach((d, idx) => {
      const key = d.dataset.keepOpenKey || `idx:${idx}`;
      if (openDetailsKeys.has(key)) {
        d.open = true;
      }
    });

    // Also update sidebar and mobile header so site name, profile, icons, language, and badges stay in sync
    const curSidebar = document.getElementById("solilu-sidebar-content");
    const nextSidebar = doc.getElementById("solilu-sidebar-content");
    if (curSidebar && nextSidebar) {
      curSidebar.innerHTML = nextSidebar.innerHTML;
    }
    const curMobileHeader = document.getElementById("solilu-mobile-header");
    const nextMobileHeader = doc.getElementById("solilu-mobile-header");
    if (curMobileHeader && nextMobileHeader) {
      curMobileHeader.innerHTML = nextMobileHeader.innerHTML;
    }

    // Keep exact scroll position without jumping to top
    window.scrollTo({ top: savedScrollY, behavior: "instant" as ScrollBehavior });

    // Invalidate cached timeline snapshot so changed settings/profile apply when returning to timeline
    clearTimelineSnapshot();

    if (flashMsg) {
      showToast(flashMsg);
    }

    // Notify admin-client.ts to re-bind interactive controls inside replaced DOM
    window.dispatchEvent(new CustomEvent("solilu:admin-dom-updated"));
    return true;
  } catch {
    return false;
  }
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

    // Close post menu immediately so it never flashes open during or after submission
    const parentMenu = form.closest<HTMLDetailsElement>("details[data-post-menu]");
    if (parentMenu) {
      parentMenu.open = false;
    }

    const submitter =
      event.submitter instanceof HTMLButtonElement
        ? event.submitter
        : form.querySelector<HTMLButtonElement>(
            'button[type="submit"]:not([formaction]):not(:disabled)',
          ) ?? form.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)');

    if (submitter) {
      setButtonLoading(submitter, true, { disableButton: true });
    }

    const errorEl = form.querySelector<HTMLElement>("[data-form-error]");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.classList.add("hidden");
    }

    const deletePostId = form.dataset.deletePostId;
    const deleteRootId = form.dataset.deleteRootId || null;

    try {
      const result = await submitFormAjax(form, submitter);
      if (result.ok) {
        // Case 1: Deleting a post directly on timeline -> remove card in place with toast
        if (deletePostId && document.getElementById("solilu-timeline-list")) {
          window.dispatchEvent(
            new CustomEvent("solilu:post-deleted", {
              detail: {
                postId: deletePostId,
                rootPostId: deleteRootId,
                redirectUrl: result.redirectUrl,
              },
            }),
          );
          delete form.dataset.soliluSubmitting;
          if (submitter) setButtonLoading(submitter, false);
          return;
        }

        // Case 2: Settings / Admin form with mode="replace" -> swap DOM in place, keep scroll, show toast
        if (mode === "replace") {
          const swapped = await refreshReplaceScopeInPlace(result.redirectUrl);
          if (swapped) {
            if (submitter) {
              setButtonLoading(submitter, false);
            }
            window.dispatchEvent(
              new CustomEvent("solilu:ajax-form-settled", { detail: { form, ok: true } }),
            );
            return;
          }
          clearTimelineSnapshot();
        }

        // Record post delete/edit mutations when navigating back from non-timeline pages (e.g. /posts/:id)
        if (deletePostId) {
          markTimelinePostDeleted(deletePostId, deleteRootId);
        } else {
          const editMatch = /^\/admin\/posts\/([^/]+)\/edit$/.exec(
            new URL(form.getAttribute("action") ?? "", window.location.origin).pathname,
          );
          if (editMatch?.[1]) {
            markTimelinePostMutated(decodeURIComponent(editMatch[1]));
          }
        }

        navigateAfterSubmit(result.redirectUrl, { allowBack: mode === "back" });
        return;
      }
      if (errorEl) {
        errorEl.textContent = result.error;
        errorEl.classList.remove("hidden");
      } else {
        showToast(result.error, 3200);
      }
    } catch {
      const msg = getClientMessages().networkError;
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.remove("hidden");
      } else {
        showToast(msg, 3200);
      }
    }

    delete form.dataset.soliluSubmitting;
    if (submitter) {
      setButtonLoading(submitter, false);
    }
    window.dispatchEvent(
      new CustomEvent("solilu:ajax-form-settled", { detail: { form, ok: false } }),
    );
  });
}
