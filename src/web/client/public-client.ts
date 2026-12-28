// Public UI interactions: right-side slide-in drawer, handle copy, native <dialog> modals/lightbox, SW registration.
import { getClientMessages } from "../../i18n/client.js";
import { initPostFormLoadingSpinners, setButtonLoading } from "./button-loading.js";

const cm = getClientMessages();
initPostFormLoadingSpinners();

const drawer = document.getElementById("solilu-drawer");
const backdrop = document.getElementById("solilu-drawer-backdrop");
const openMenuBtn = document.getElementById("btn-menu-open");
const closeMenuBtn = document.getElementById("btn-menu-close");

function openDrawer() {
  if (!drawer || !backdrop) return;
  drawer.classList.remove("translate-x-full");
  drawer.classList.add("translate-x-0");
  backdrop.classList.remove("hidden");
  openMenuBtn?.setAttribute("aria-expanded", "true");
  document.body.classList.add("overflow-hidden", "lg:overflow-auto");
}

function closeDrawer() {
  if (!drawer || !backdrop) return;
  drawer.classList.add("translate-x-full");
  drawer.classList.remove("translate-x-0");
  backdrop.classList.add("hidden");
  openMenuBtn?.setAttribute("aria-expanded", "false");
  document.body.classList.remove("overflow-hidden", "lg:overflow-auto");
}

openMenuBtn?.addEventListener("click", openDrawer);
closeMenuBtn?.addEventListener("click", closeDrawer);
backdrop?.addEventListener("click", closeDrawer);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeDrawer();
    document.querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]").forEach((el) => {
      el.open = false;
    });
  }
});

// Close any open post floating action menus when clicking outside or opening another
document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement | null;
  const activeMenu = target?.closest<HTMLDetailsElement>("details[data-post-menu]") ?? null;
  document.querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]").forEach((el) => {
    if (el !== activeMenu) {
      el.open = false;
    }
  });
});

// Keep open post action menus within viewport bounds (flip up/down + clamp horizontally/vertically)
function positionPostMenu(menu: HTMLDetailsElement): void {
  const panel = menu.querySelector<HTMLElement>("[data-post-menu-panel]");
  const summary = menu.querySelector<HTMLElement>("summary");
  if (!panel || !summary) return;

  panel.style.transform = "";
  if (!menu.open) {
    panel.classList.add("bottom-full", "mb-1.5");
    panel.classList.remove("top-full", "mt-1.5");
    return;
  }

  const margin = 8;
  const gap = 6;
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  const headerEl = document.getElementById("solilu-mobile-header");
  const headerRect = headerEl ? headerEl.getBoundingClientRect() : null;
  const headerBottom =
    headerRect && headerRect.height > 0 && headerRect.bottom > 0 ? headerRect.bottom : 0;
  const safeTop = Math.max(margin, headerBottom + 6);
  const safeBottom = Math.max(safeTop + 1, viewportHeight - margin);

  const summaryRect = summary.getBoundingClientRect();
  if (summaryRect.bottom <= 0 || summaryRect.top >= viewportHeight) {
    menu.open = false;
    return;
  }

  const spaceAbove = summaryRect.top - safeTop;
  const spaceBelow = safeBottom - summaryRect.bottom;
  const needed = panel.offsetHeight + gap;
  const openDown = spaceAbove < needed && spaceBelow >= spaceAbove;

  panel.classList.toggle("bottom-full", !openDown);
  panel.classList.toggle("mb-1.5", !openDown);
  panel.classList.toggle("top-full", openDown);
  panel.classList.toggle("mt-1.5", openDown);

  const rect = panel.getBoundingClientRect();
  const maxRight = viewportWidth - margin;
  let dx = 0;
  let dy = 0;

  if (rect.right > maxRight) {
    dx = maxRight - rect.right;
  }
  if (rect.left + dx < margin) {
    dx = margin - rect.left;
  }
  if (rect.bottom > safeBottom) {
    dy = safeBottom - rect.bottom;
  }
  if (rect.top + dy < safeTop) {
    dy = safeTop - rect.top;
  }

  if (dx !== 0 || dy !== 0) {
    panel.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
  }
}

function repositionOpenPostMenus(): void {
  document
    .querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]")
    .forEach(positionPostMenu);
}

document.addEventListener(
  "toggle",
  (event) => {
    const el = event.target;
    if (el instanceof HTMLDetailsElement && el.matches("details[data-post-menu]")) {
      positionPostMenu(el);
    }
  },
  true,
);

window.addEventListener("resize", repositionOpenPostMenus);
window.addEventListener("scroll", repositionOpenPostMenus, { passive: true });

const copyBtnStates = new WeakMap<HTMLElement, { origHtml: string; timer?: number }>();

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to textarea fallback
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

document.addEventListener("click", async (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;

  const copyBtn = target.closest<HTMLElement>("[data-copy-handle]");
  if (copyBtn) {
    const handle = copyBtn.dataset.copyHandle;
    if (handle && (await copyTextToClipboard(handle))) {
      let state = copyBtnStates.get(copyBtn);
      if (!state) {
        state = { origHtml: copyBtn.innerHTML };
        copyBtnStates.set(copyBtn, state);
      }
      if (state.timer !== undefined) {
        window.clearTimeout(state.timer);
      }
      copyBtn.innerHTML =
        '<svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7"/></svg>';
      state.timer = window.setTimeout(() => {
        copyBtn.innerHTML = state.origHtml;
        state.timer = undefined;
      }, 1500);
    }
    return;
  }

  const copyUrlBtn = target.closest<HTMLElement>("[data-copy-url]");
  if (copyUrlBtn) {
    const url = copyUrlBtn.dataset.copyUrl;
    if (url && (await copyTextToClipboard(url))) {
      let state = copyBtnStates.get(copyUrlBtn);
      if (!state) {
        state = { origHtml: copyUrlBtn.innerHTML };
        copyBtnStates.set(copyUrlBtn, state);
      }
      if (state.timer !== undefined) {
        window.clearTimeout(state.timer);
      }
      copyUrlBtn.textContent = "";
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "h-3.5 w-3.5 shrink-0 text-green-700");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "2.5");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("d", "m5 13 4 4L19 7");
      icon.appendChild(path);
      const label = document.createElement("span");
      label.className = "text-green-700";
      label.textContent = cm.copied;
      copyUrlBtn.append(icon, label);

      const menu = copyUrlBtn.closest<HTMLDetailsElement>("details[data-post-menu]");
      state.timer = window.setTimeout(() => {
        if (menu) {
          menu.open = false;
        }
        copyUrlBtn.innerHTML = state.origHtml;
        state.timer = undefined;
      }, 700);
    }
    return;
  }

  const openDialogBtn = target.closest<HTMLElement>("[data-open-dialog]");
  if (openDialogBtn) {
    const id = openDialogBtn.dataset.openDialog;
    closeDrawer();
    const dlg = id ? (document.getElementById(id) as HTMLDialogElement | null) : null;
    dlg?.showModal();
    return;
  }

  const closeDialogBtn = target.closest<HTMLElement>("[data-close-dialog]");
  if (closeDialogBtn) {
    const id = closeDialogBtn.dataset.closeDialog;
    const dlg = id ? (document.getElementById(id) as HTMLDialogElement | null) : null;
    dlg?.close();
    return;
  }

  const lightboxBtn = target.closest<HTMLElement>("[data-lightbox-src]");
  if (lightboxBtn) {
    const src = lightboxBtn.dataset.lightboxSrc ?? "";
    const alt = lightboxBtn.dataset.lightboxAlt ?? "";
    const dlg = document.getElementById("solilu-lightbox") as HTMLDialogElement | null;
    const img = document.getElementById("solilu-lightbox-img") as HTMLImageElement | null;
    if (dlg && img) {
      img.src = src;
      img.alt = alt;
      dlg.showModal();
    }
  }
});

// Clear lightbox image src on close and close whenever clicking anywhere outside the image
const lightboxDialog = document.getElementById("solilu-lightbox") as HTMLDialogElement | null;
if (lightboxDialog) {
  lightboxDialog.addEventListener("click", (event) => {
    if (event.target === lightboxDialog) {
      lightboxDialog.close();
    }
  });
  lightboxDialog.addEventListener("close", () => {
    const img = document.getElementById("solilu-lightbox-img") as HTMLImageElement | null;
    if (img) {
      img.removeAttribute("src");
      img.alt = "";
    }
  });
}

// Remote Follow modal form: resolve remote subscribe URL via JSON API with inline errors
const followDialog = document.getElementById("solilu-follow-modal") as HTMLDialogElement | null;
const remoteFollowForm = followDialog?.querySelector<HTMLFormElement>("[data-remote-follow-form]");
if (followDialog && remoteFollowForm) {
  const accountInput = remoteFollowForm.querySelector<HTMLInputElement>('input[name="account"]');
  const errorEl = remoteFollowForm.querySelector<HTMLElement>("[data-remote-follow-error]");
  const submitBtn = remoteFollowForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  let isResolvingRemoteFollow = false;

  const showRemoteFollowError = (msg: string) => {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.classList.remove("hidden");
  };

  const clearRemoteFollowError = () => {
    if (!errorEl) return;
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  };

  followDialog.addEventListener("close", () => {
    clearRemoteFollowError();
    if (submitBtn) setButtonLoading(submitBtn, false);
    isResolvingRemoteFollow = false;
  });

  window.addEventListener("pageshow", () => {
    isResolvingRemoteFollow = false;
  });

  remoteFollowForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isResolvingRemoteFollow) return;
    clearRemoteFollowError();

    const account = accountInput?.value.trim() ?? "";
    if (!account) {
      accountInput?.focus();
      return;
    }

    if (!navigator.onLine) {
      showRemoteFollowError(cm.remoteFollowOffline);
      return;
    }

    isResolvingRemoteFollow = true;
    if (submitBtn) setButtonLoading(submitBtn, true, { disableButton: true });

    try {
      const res = await fetch("/follow/remote", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ account }),
      });

      if (res.status === 429) {
        showRemoteFollowError(cm.remoteFollowRateLimited);
        if (submitBtn) setButtonLoading(submitBtn, false);
        isResolvingRemoteFollow = false;
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        redirectUrl?: unknown;
        error?: unknown;
      };
      if (
        res.ok &&
        typeof data.redirectUrl === "string" &&
        data.redirectUrl.startsWith("https://")
      ) {
        window.location.assign(data.redirectUrl);
        return;
      }

      showRemoteFollowError(
        typeof data.error === "string" && data.error ? data.error : cm.remoteFollowErrorGeneric,
      );
      if (submitBtn) setButtonLoading(submitBtn, false);
      isResolvingRemoteFollow = false;
    } catch {
      showRemoteFollowError(cm.remoteFollowErrorGeneric);
      if (submitBtn) setButtonLoading(submitBtn, false);
      isResolvingRemoteFollow = false;
    }
  });
}

// Clear composer local draft after a confirmed server-side publish (signaled via cookie)
const clearDraftMatch = document.cookie.match(/(?:^|;\s*)solilu_clear_draft=([^;]+)/);
if (clearDraftMatch?.[1]) {
  const keyToClear = decodeURIComponent(clearDraftMatch[1]);
  document.cookie = "solilu_clear_draft=; Path=/; Max-Age=0; SameSite=Lax";
  try {
    localStorage.removeItem(`solilu_draft:${keyToClear}`);
  } catch {
    // ignore storage errors
  }
  try {
    const req = indexedDB.open("solilu-drafts", 1);
    req.onsuccess = () => {
      const db = req.result;
      if (db.objectStoreNames.contains("drafts")) {
        const tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").delete(keyToClear);
      }
    };
  } catch {
    // ignore indexedDB errors
  }
}

// Close dialogs when clicking backdrop
document.addEventListener("click", (event) => {
  if (event.target instanceof HTMLDialogElement) {
    const rect = event.target.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) {
      event.target.close();
    }
  }
});

// Scroll-linked mobile header: follows scroll down to hide, follows scroll up to reveal
const mobileHeader = document.getElementById("solilu-mobile-header");
if (mobileHeader) {
  let lastScrollY = Math.max(0, window.scrollY);
  let hiddenOffset = 0;

  const updateHeaderPosition = () => {
    const headerHeight = mobileHeader.offsetHeight;
    if (headerHeight === 0) return;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const currentY = Math.min(maxScroll, Math.max(0, window.scrollY));
    const delta = currentY - lastScrollY;
    lastScrollY = currentY;

    if (currentY <= 0) {
      hiddenOffset = 0;
    } else if (delta !== 0) {
      hiddenOffset = Math.min(headerHeight, Math.max(0, hiddenOffset + delta));
    }
    mobileHeader.style.transform = hiddenOffset > 0 ? `translateY(${-hiddenOffset}px)` : "";
  };

  window.addEventListener("scroll", updateHeaderPosition, { passive: true });
  window.addEventListener("resize", () => {
    const headerHeight = mobileHeader.offsetHeight;
    if (headerHeight === 0) {
      hiddenOffset = 0;
      mobileHeader.style.transform = "";
    } else if (hiddenOffset > headerHeight) {
      hiddenOffset = headerHeight;
      mobileHeader.style.transform = `translateY(${-hiddenOffset}px)`;
    }
  });
}

// Cursor-based infinite scroll for timeline (with click fallback on #btn-load-more)
const timelineList = document.getElementById("solilu-timeline-list");
const loadMoreWrap = document.getElementById("solilu-load-more-wrap");
const loadMoreBtn = document.getElementById("btn-load-more") as HTMLAnchorElement | null;

if (timelineList && loadMoreWrap && loadMoreBtn) {
  let isLoadingMore = false;
  let observer: IntersectionObserver | null = null;

  const buildUrl = (baseUrl: string, cursor: string, partial: boolean): string => {
    const url = new URL(baseUrl, window.location.origin);
    url.searchParams.set("cursor", cursor);
    if (partial) {
      url.searchParams.set("partial", "1");
    } else {
      url.searchParams.delete("partial");
    }
    return `${url.pathname}${url.search}`;
  };

  const loadNextPage = async () => {
    const cursor = loadMoreWrap.dataset.nextCursor;
    const baseUrl = loadMoreWrap.dataset.baseUrl || window.location.pathname;
    if (!cursor || isLoadingMore) return;

    isLoadingMore = true;
    loadMoreBtn.textContent = cm.loadingMore;
    loadMoreBtn.setAttribute("aria-busy", "true");
    loadMoreBtn.classList.add("pointer-events-none", "opacity-70");

    try {
      const res = await fetch(buildUrl(baseUrl, cursor, true), {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { html?: string; nextCursor?: string | null };

      if (data.html) {
        const tpl = document.createElement("template");
        tpl.innerHTML = data.html;
        timelineList.append(tpl.content);
      }

      if (data.nextCursor) {
        loadMoreWrap.dataset.nextCursor = data.nextCursor;
        loadMoreBtn.href = buildUrl(baseUrl, data.nextCursor, false);
        loadMoreBtn.textContent = cm.loadMore;
        loadMoreBtn.removeAttribute("aria-busy");
        loadMoreBtn.classList.remove("pointer-events-none", "opacity-70");
        // Re-check intersection on tall viewports where sentinel stays visible after append
        if (observer) {
          observer.unobserve(loadMoreWrap);
          window.requestAnimationFrame(() => observer?.observe(loadMoreWrap));
        }
      } else {
        observer?.disconnect();
        loadMoreWrap.remove();
      }
    } catch {
      loadMoreBtn.textContent = cm.loadMore;
      loadMoreBtn.removeAttribute("aria-busy");
      loadMoreBtn.classList.remove("pointer-events-none", "opacity-70");
    } finally {
      isLoadingMore = false;
    }
  };

  loadMoreBtn.addEventListener("click", (event) => {
    event.preventDefault();
    void loadNextPage();
  });

  if ("IntersectionObserver" in window) {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadNextPage();
        }
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(loadMoreWrap);
  }
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
