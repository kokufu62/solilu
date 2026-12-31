// Public UI interactions: right-side slide-in drawer, handle/URL copy with toast,
// on-demand admin floating compose/edit modal loader, frameless swipe+pinch lightbox,
// collapsible long posts, infinite scroll, SW registration.
import { getClientMessages } from "../../i18n/client.js";
import { initPostFormLoadingSpinners, setButtonLoading } from "./button-loading.js";
import { initLightbox } from "./lightbox.js";
import {
  closeAllPostMenus,
  initAjaxNavForms,
  initBackRefreshGuard,
  initSmartBackLinks,
} from "./navigation.js";
import {
  captureTimelineSnapshotFromDom,
  clearTimelineSnapshot,
  closeMenusInElement,
  computeAlignedScrollY,
  consumeTimelineMutations,
  evaluateTimelineRestore,
  getNavigationType,
  markTimelinePostCreated,
  markTimelinePostMutated,
  syncCsrfTokensInElement,
  type TimelineSnapshot,
} from "./timeline-state.js";
import { showToast } from "./toast.js";

export interface AdminModalsApi {
  openComposeModal: (
    replyTarget?: { id: string; preview: string; visibility: string } | null,
  ) => void;
  openEditModal: (postId: string) => void;
}

interface SoliluPublicWindow extends Window {
  __soliluAdminModals?: AdminModalsApi;
  __soliluInitCollapsible?: (targets?: ParentNode | Element[]) => void;
}

const cm = getClientMessages();
initBackRefreshGuard();
initSmartBackLinks();
initAjaxNavForms();
initPostFormLoadingSpinners();
initLightbox();

function openDrawer() {
  const drawer = document.getElementById("solilu-drawer");
  const backdrop = document.getElementById("solilu-drawer-backdrop");
  const openMenuBtn = document.getElementById("btn-menu-open");
  if (!drawer || !backdrop) return;
  drawer.classList.remove("translate-x-full");
  drawer.classList.add("translate-x-0");
  backdrop.classList.remove("hidden");
  openMenuBtn?.setAttribute("aria-expanded", "true");
  document.body.classList.add("overflow-hidden", "lg:overflow-auto");
}

function closeDrawer() {
  const drawer = document.getElementById("solilu-drawer");
  const backdrop = document.getElementById("solilu-drawer-backdrop");
  const openMenuBtn = document.getElementById("btn-menu-open");
  if (!drawer || !backdrop) return;
  drawer.classList.add("translate-x-full");
  drawer.classList.remove("translate-x-0");
  backdrop.classList.add("hidden");
  openMenuBtn?.setAttribute("aria-expanded", "false");
  document.body.classList.remove("overflow-hidden", "lg:overflow-auto");
}

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target.closest("#btn-menu-open")) {
    openDrawer();
    return;
  }
  if (target.closest("#btn-menu-close") || target.id === "solilu-drawer-backdrop") {
    closeDrawer();
    return;
  }
  const drawerLink = target.closest<HTMLAnchorElement>("#solilu-drawer a[href]");
  if (drawerLink && (!drawerLink.target || drawerLink.target === "_self")) {
    closeDrawer();
  }
});

// Ensure slide-in drawer is closed before bfcache snapshot and on back/forward restore
window.addEventListener("pagehide", closeDrawer);
window.addEventListener("pageshow", closeDrawer);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeDrawer();
    closeAllPostMenus();
  }
});

// Always clear cached timeline snapshot when signing out so followers-only posts never persist in sessionStorage
let isSigningOut = false;
document.addEventListener("submit", (event) => {
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  if (!form) return;
  const action = form.getAttribute("action") ?? "";
  if (action === "/admin/logout") {
    isSigningOut = true;
    clearTimelineSnapshot();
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
  // Immediately close menu when clicking any link inside the menu panel (prevents flash-open on back nav)
  if (activeMenu && target?.closest("[data-post-menu-panel] a")) {
    activeMenu.open = false;
  }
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

// On-demand loader for admin-client.js (already prefetched in <head> for logged-in operators)
let adminScriptLoadPromise: Promise<AdminModalsApi | null> | null = null;

function ensureAdminModalsLoaded(): Promise<AdminModalsApi | null> {
  const win = window as SoliluPublicWindow;
  if (win.__soliluAdminModals) {
    return Promise.resolve(win.__soliluAdminModals);
  }
  const scriptUrl = document.body.dataset.adminScriptUrl;
  if (!scriptUrl) {
    return Promise.resolve(null);
  }
  if (adminScriptLoadPromise) {
    return adminScriptLoadPromise;
  }

  adminScriptLoadPromise = new Promise<AdminModalsApi | null>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${CSS.escape(scriptUrl)}"]`,
    );
    if (existing) {
      if (win.__soliluAdminModals) {
        resolve(win.__soliluAdminModals);
        return;
      }
      existing.addEventListener("load", () => resolve(win.__soliluAdminModals ?? null), {
        once: true,
      });
      existing.addEventListener("error", () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = scriptUrl;
    script.defer = true;
    script.addEventListener("load", () => resolve(win.__soliluAdminModals ?? null), { once: true });
    script.addEventListener("error", () => {
      adminScriptLoadPromise = null;
      resolve(null);
    });
    document.head.appendChild(script);
  });

  return adminScriptLoadPromise;
}

// Quietly warm up prefetched admin-client.js during idle time when logged in on timeline/public pages
if (
  document.body.dataset.adminScriptUrl &&
  !(window as SoliluPublicWindow).__soliluAdminModals &&
  document.getElementById("solilu-compose-modal")
) {
  const warmUp = () => {
    void ensureAdminModalsLoaded();
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warmUp);
  } else {
    globalThis.setTimeout(warmUp, 900);
  }
}

// Handle in-place post deletion events dispatched by navigation.ts on timeline
window.addEventListener("solilu:post-deleted", (event) => {
  const detail = (
    event as CustomEvent<{ postId: string; rootPostId?: string | null; redirectUrl: string }>
  ).detail;
  if (!detail?.postId) return;

  // Remove deleted post card from timeline DOM immediately
  const tlList = document.getElementById("solilu-timeline-list");
  if (tlList) {
    tlList
      .querySelectorAll<HTMLElement>(`article[data-post-id="${CSS.escape(detail.postId)}"]`)
      .forEach((el) => el.remove());
  }

  // Refresh parent/root post card on timeline so its thread reply counter stays accurate
  const remainingMatch = /^\/posts\/([^/?#]+)/.exec(detail.redirectUrl);
  const refreshTargetId =
    detail.rootPostId && detail.rootPostId !== detail.postId
      ? detail.rootPostId
      : remainingMatch?.[1] && remainingMatch[1] !== detail.postId
        ? decodeURIComponent(remainingMatch[1])
        : null;

  if (refreshTargetId && tlList) {
    const remainingCard = tlList.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(refreshTargetId)}"]`,
    );
    if (remainingCard) {
      void fetch(`/api/posts/${encodeURIComponent(refreshTargetId)}/card`, {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { html?: string } | null) => {
          if (!data?.html) return;
          const tpl = document.createElement("template");
          tpl.innerHTML = data.html.trim();
          const nextCard = tpl.content.firstElementChild;
          if (nextCard) {
            if (nextCard instanceof HTMLElement && remainingCard.dataset.tlAppended === "1") {
              nextCard.dataset.tlAppended = "1";
            }
            remainingCard.replaceWith(nextCard);
            initCollapsiblePosts([nextCard]);
          }
        })
        .catch(() => {});
    }
  }

  showToast(cm.toastPostDeleted);
});

// Handle in-place post update events dispatched by floating edit modal
window.addEventListener("solilu:post-updated", async (event) => {
  const detail = (event as CustomEvent<{ postId: string }>).detail;
  if (!detail?.postId) return;

  const tlList = document.getElementById("solilu-timeline-list");
  const existingCard = tlList?.querySelector<HTMLElement>(
    `article[data-post-id="${CSS.escape(detail.postId)}"]`,
  );
  if (existingCard) {
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(detail.postId)}/card`, {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { html?: string };
        if (data.html) {
          const tpl = document.createElement("template");
          tpl.innerHTML = data.html.trim();
          const nextCard = tpl.content.firstElementChild;
          if (nextCard) {
            if (nextCard instanceof HTMLElement && existingCard.dataset.tlAppended === "1") {
              nextCard.dataset.tlAppended = "1";
            }
            existingCard.replaceWith(nextCard);
            initCollapsiblePosts([nextCard]);
          }
        }
      }
    } catch {
      // ignore refresh failure; post is already saved
    }
    return;
  }

  // Record mutation so returning to a cached timeline refreshes this card
  markTimelinePostMutated(detail.postId);

  // If currently on the thread detail page (/posts/:id), reload cleanly to reflect the updated post
  if (document.getElementById("solilu-thread-list")) {
    window.location.reload();
  }
});

// Handle in-place post creation events dispatched by floating compose modal
window.addEventListener("solilu:post-created", async (event) => {
  const detail = (event as CustomEvent<{ replyToId?: string | null }>).detail ?? {};
  const tlList = document.getElementById("solilu-timeline-list");
  const emptyBox = document.getElementById("solilu-timeline-empty");

  // Refresh timeline top if viewing unfiltered home timeline
  if ((tlList || emptyBox) && window.location.pathname === "/" && !window.location.search) {
    try {
      const res = await fetch("/?partial=1", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { html?: string };
        if (data.html) {
          const tpl = document.createElement("template");
          tpl.innerHTML = data.html;
          const fetchedCards = Array.from(tpl.content.children);
          if (tlList) {
            const existingIds = new Set(
              Array.from(tlList.querySelectorAll<HTMLElement>("article[data-post-id]")).map(
                (el) => el.dataset.postId ?? "",
              ),
            );
            const newCards = fetchedCards.filter((el) => {
              const id = el instanceof HTMLElement ? el.dataset.postId : "";
              return Boolean(id && !existingIds.has(id));
            });
            if (newCards.length > 0) {
              tlList.prepend(...newCards);
              initCollapsiblePosts(newCards);
            }
          } else if (emptyBox && fetchedCards.length > 0) {
            const newList = document.createElement("div");
            newList.id = "solilu-timeline-list";
            newList.className =
              "solilu-air-card divide-y divide-green-100/80 border-x-0 border-t-0 bg-white sm:rounded-2xl sm:border";
            newList.append(...fetchedCards);
            emptyBox.replaceWith(newList);
            initCollapsiblePosts(fetchedCards);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // Also refresh parent post card on timeline so its thread reply counter appears/increments immediately
  if (detail.replyToId && tlList) {
    const parentCard = tlList.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(detail.replyToId)}"]`,
    );
    if (parentCard) {
      try {
        const res = await fetch(`/api/posts/${encodeURIComponent(detail.replyToId)}/card`, {
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.ok) {
          const data = (await res.json()) as { html?: string };
          if (data.html) {
            const tpl = document.createElement("template");
            tpl.innerHTML = data.html.trim();
            const nextCard = tpl.content.firstElementChild;
            if (nextCard) {
              if (nextCard instanceof HTMLElement && parentCard.dataset.tlAppended === "1") {
                nextCard.dataset.tlAppended = "1";
              }
              parentCard.replaceWith(nextCard);
              initCollapsiblePosts([nextCard]);
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }

  if (!tlList) {
    markTimelinePostCreated(detail.replyToId);
  }

  // Refresh thread page if replying while viewing /posts/:id
  if (detail.replyToId && window.location.pathname.startsWith("/posts/")) {
    window.location.reload();
  }
});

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

function isPlainLeftClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

document.addEventListener("click", async (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;

  // 0. Header / brand server name link: jump immediately to the top of the current page on any screen
  const brandLink = target.closest<HTMLAnchorElement>("[data-header-brand-link]");
  if (brandLink && isPlainLeftClick(event)) {
    event.preventDefault();
    closeDrawer();
    window.requestAnimationFrame(() => {
      window.scrollTo(0, 0);
    });
    return;
  }

  // 1. Copy handle button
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
        '<svg class="h-3.5 w-3.5 text-green-700" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7"/></svg>';
      showToast(cm.toastHandleCopied);
      state.timer = window.setTimeout(() => {
        copyBtn.innerHTML = state.origHtml;
        state.timer = undefined;
      }, 1500);
    }
    return;
  }

  // 2. Copy post URL button
  const copyUrlBtn = target.closest<HTMLElement>("[data-copy-url]");
  if (copyUrlBtn) {
    const url = copyUrlBtn.dataset.copyUrl;
    if (url && (await copyTextToClipboard(url))) {
      const menu = copyUrlBtn.closest<HTMLDetailsElement>("details[data-post-menu]");
      if (menu) menu.open = false;
      showToast(cm.toastUrlCopied);
    }
    return;
  }

  // 2b. Operator self-like toggle button
  const likeBtn = target.closest<HTMLButtonElement>("[data-toggle-like]");
  if (likeBtn) {
    const postId = likeBtn.dataset.toggleLike;
    const csrfToken = likeBtn.dataset.csrfToken ?? "";
    if (!postId || !csrfToken || likeBtn.dataset.likeBusy === "1") return;
    likeBtn.dataset.likeBusy = "1";
    try {
      const res = await fetch(`/admin/posts/${encodeURIComponent(postId)}/like`, {
        method: "POST",
        headers: {
          "X-CSRF-Token": csrfToken,
          "X-Solilu-Ajax": "1",
          Accept: "application/json",
        },
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { ok?: boolean; liked?: boolean; likeCount?: number };
      if (!data.ok || typeof data.liked !== "boolean" || typeof data.likeCount !== "number") {
        throw new Error("Invalid response");
      }
      const nextLiked = data.liked;
      const nextCount = data.likeCount;
      document
        .querySelectorAll<HTMLButtonElement>(
          `button[data-toggle-like="${CSS.escape(postId)}"]`,
        )
        .forEach((btn) => {
          btn.dataset.liked = nextLiked ? "1" : "0";
          btn.dataset.likeCount = String(nextCount);
          btn.setAttribute("aria-pressed", nextLiked ? "true" : "false");
          btn.setAttribute("aria-label", nextLiked ? cm.unlikePost : cm.likePost);
          btn.title = nextCount > 0 ? cm.likesCount(nextCount) : cm.likePost;
          btn.classList.toggle("text-green-700", nextLiked);
          btn.classList.toggle("text-stone-400", !nextLiked);
          const icon = btn.querySelector<SVGElement>("[data-like-icon]");
          icon?.setAttribute("fill", nextLiked ? "currentColor" : "none");
          const label = btn.querySelector<HTMLElement>("[data-like-count-label]");
          if (label) {
            label.textContent = nextCount > 0 ? String(nextCount) : "";
            label.classList.toggle("hidden", nextCount <= 0);
          }
        });
      if (!document.getElementById("solilu-timeline-list")) {
        markTimelinePostMutated(postId);
      }
    } catch {
      showToast(cm.networkError);
    } finally {
      delete likeBtn.dataset.likeBusy;
    }
    return;
  }

  // 3. Open / close generic <dialog>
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

  // 4. Expand collapsed long post
  const expandPostBtn = target.closest<HTMLButtonElement>("[data-collapsible-expand]");
  if (expandPostBtn) {
    const container = expandPostBtn.closest<HTMLElement>("[data-collapsible-post]");
    if (container) {
      container.dataset.collapsibleExpanded = "1";
      container
        .querySelector<HTMLElement>("[data-collapsible-body]")
        ?.classList.remove("solilu-post-collapsed");
      container.querySelector<HTMLElement>("[data-collapsible-fade]")?.classList.add("hidden");
      expandPostBtn.setAttribute("aria-expanded", "true");
      expandPostBtn.classList.add("hidden");
      expandPostBtn.classList.remove("flex");
    }
    return;
  }

  // 5. Floating Compose Modal trigger (FAB / sidebar compose link)
  const composeTrigger = target.closest<HTMLElement>("[data-open-compose-modal]");
  if (composeTrigger && isPlainLeftClick(event) && document.getElementById("solilu-compose-modal")) {
    event.preventDefault();
    closeDrawer();
    closeAllPostMenus();
    const api = await ensureAdminModalsLoaded();
    if (api) {
      api.openComposeModal(null);
    } else if (composeTrigger instanceof HTMLAnchorElement) {
      window.location.assign(composeTrigger.href);
    }
    return;
  }

  // 6. Floating Compose Reply trigger
  const replyTrigger = target.closest<HTMLElement>("[data-open-compose-reply]");
  if (replyTrigger && isPlainLeftClick(event) && document.getElementById("solilu-compose-modal")) {
    const replyId = replyTrigger.dataset.openComposeReply;
    if (replyId) {
      event.preventDefault();
      closeAllPostMenus();
      const api = await ensureAdminModalsLoaded();
      if (api) {
        api.openComposeModal({
          id: replyId,
          preview: replyTrigger.dataset.replyPreview ?? "",
          visibility: replyTrigger.dataset.replyVisibility ?? "public",
        });
      } else if (replyTrigger instanceof HTMLAnchorElement) {
        window.location.assign(replyTrigger.href);
      }
      return;
    }
  }

  // 7. Floating Edit Modal trigger (reuses unified #solilu-compose-modal)
  const editTrigger = target.closest<HTMLElement>("[data-open-edit-post]");
  if (editTrigger && isPlainLeftClick(event) && document.getElementById("solilu-compose-modal")) {
    const postId = editTrigger.dataset.openEditPost;
    if (postId) {
      event.preventDefault();
      closeAllPostMenus();
      const api = await ensureAdminModalsLoaded();
      if (api) {
        api.openEditModal(postId);
      } else if (editTrigger instanceof HTMLAnchorElement) {
        window.location.assign(editTrigger.href);
      }
      return;
    }
  }
});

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
  const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `solilu_clear_draft=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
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

// Close non-lightbox dialogs when clicking their backdrop
document.addEventListener("click", (event) => {
  if (event.target instanceof HTMLDialogElement && event.target.id !== "solilu-lightbox") {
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
  window.addEventListener("solilu:timeline-restored", () => {
    lastScrollY = Math.max(0, window.scrollY);
    hiddenOffset = 0;
    mobileHeader.style.transform = "";
  });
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

// Long-post auto-collapsing on timelines: when text exceeds ~15 lines (21rem),
// collapse text + media together to ~5 lines (7.5rem) with a fade overlay.
const COLLAPSE_TRIGGER_HEIGHT_REM = 21;

function initCollapsiblePosts(targets: ParentNode | Element[] = document): void {
  const containers: HTMLElement[] = [];
  if (Array.isArray(targets)) {
    for (const el of targets) {
      if (
        el instanceof HTMLElement &&
        el.matches('[data-collapsible-post]:not([data-collapsible-expanded="1"])')
      ) {
        containers.push(el);
      }
      el.querySelectorAll<HTMLElement>(
        '[data-collapsible-post]:not([data-collapsible-expanded="1"])',
      ).forEach((c) => containers.push(c));
    }
  } else {
    targets
      .querySelectorAll<HTMLElement>(
        '[data-collapsible-post]:not([data-collapsible-expanded="1"])',
      )
      .forEach((c) => containers.push(c));
  }
  if (containers.length === 0) return;

  const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const triggerThresholdPx = COLLAPSE_TRIGGER_HEIGHT_REM * remPx;

  // Separate DOM reads and writes to avoid forced synchronous reflow per card
  const updates: Array<{
    bodyEl: HTMLElement;
    fadeEl: HTMLElement;
    expandBtn: HTMLButtonElement;
    shouldCollapse: boolean;
  }> = [];

  for (const container of containers) {
    if (container.closest("details:not([open])")) continue;
    const bodyEl = container.querySelector<HTMLElement>("[data-collapsible-body]");
    const proseEl = container.querySelector<HTMLElement>("[data-collapsible-prose]");
    const fadeEl = container.querySelector<HTMLElement>("[data-collapsible-fade]");
    const expandBtn = container.querySelector<HTMLButtonElement>("[data-collapsible-expand]");
    if (!bodyEl || !proseEl || !fadeEl || !expandBtn) continue;

    updates.push({
      bodyEl,
      fadeEl,
      expandBtn,
      shouldCollapse: proseEl.scrollHeight > triggerThresholdPx,
    });
  }

  for (const { bodyEl, fadeEl, expandBtn, shouldCollapse } of updates) {
    bodyEl.classList.toggle("solilu-post-collapsed", shouldCollapse);
    fadeEl.classList.toggle("hidden", !shouldCollapse);
    expandBtn.classList.toggle("hidden", !shouldCollapse);
    expandBtn.classList.toggle("flex", shouldCollapse);
    expandBtn.setAttribute("aria-expanded", shouldCollapse ? "false" : "true");
  }
}

(window as SoliluPublicWindow).__soliluInitCollapsible = initCollapsiblePosts;

// Cursor-based infinite scroll & back-navigation state restoration for timelines
const timelineList = document.getElementById("solilu-timeline-list");
const loadMoreWrap = document.getElementById("solilu-load-more-wrap");
const loadMoreBtn = document.getElementById("btn-load-more") as HTMLAnchorElement | null;

if (timelineList) {
  const initialServerCount = timelineList.querySelectorAll("article[data-post-id]").length;
  const loadedCursors: string[] = [];
  let isLoadingMore = false;
  let observer: IntersectionObserver | null = null;
  let lastClickedAnchor: { postId: string; topOffset: number; scrollY: number; ts: number } | null =
    null;

  const buildPageUrl = (baseUrl: string, cursor: string, partial: boolean): string => {
    const url = new URL(baseUrl, window.location.origin);
    url.searchParams.set("cursor", cursor);
    if (partial) {
      url.searchParams.set("partial", "1");
    } else {
      url.searchParams.delete("partial");
    }
    return `${url.pathname}${url.search}`;
  };

  const getExistingPostIds = (): Set<string> => {
    const ids = new Set<string>();
    timelineList.querySelectorAll<HTMLElement>("article[data-post-id]").forEach((el) => {
      if (el.dataset.postId) ids.add(el.dataset.postId);
    });
    return ids;
  };

  const appendHtmlCards = (html: string, csrfToken: string): HTMLElement[] => {
    if (!html) return [];
    const existingIds = getExistingPostIds();
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const toAppend: HTMLElement[] = [];
    for (const child of Array.from(tpl.content.children)) {
      if (!(child instanceof HTMLElement)) continue;
      const postId = child.dataset.postId;
      if (postId && existingIds.has(postId)) continue;
      if (postId) existingIds.add(postId);
      child.dataset.tlAppended = "1";
      closeMenusInElement(child);
      if (csrfToken) {
        syncCsrfTokensInElement(child, csrfToken);
      }
      toAppend.push(child);
    }
    if (toAppend.length > 0) {
      timelineList.append(...toAppend);
    }
    return toAppend;
  };

  const applyPostExpansionStates = (snapshot: TimelineSnapshot): void => {
    const expandedSet = new Set(snapshot.expandedPostIds);
    const openCwSet = new Set(snapshot.openCwPostIds);
    const closedCwSet = new Set(snapshot.closedCwPostIds);

    timelineList.querySelectorAll<HTMLElement>("article[data-post-id]").forEach((article) => {
      const postId = article.dataset.postId;
      if (!postId) return;

      const cwDetails = article.querySelector<HTMLDetailsElement>("details:not([data-post-menu])");
      if (cwDetails) {
        if (openCwSet.has(postId)) {
          cwDetails.open = true;
        } else if (closedCwSet.has(postId)) {
          cwDetails.open = false;
        }
      }

      if (expandedSet.has(postId)) {
        const container = article.querySelector<HTMLElement>("[data-collapsible-post]");
        if (container) {
          container.dataset.collapsibleExpanded = "1";
          container
            .querySelector<HTMLElement>("[data-collapsible-body]")
            ?.classList.remove("solilu-post-collapsed");
          container.querySelector<HTMLElement>("[data-collapsible-fade]")?.classList.add("hidden");
          const btn = container.querySelector<HTMLButtonElement>("[data-collapsible-expand]");
          if (btn) {
            btn.setAttribute("aria-expanded", "true");
            btn.classList.add("hidden");
            btn.classList.remove("flex");
          }
        }
      }
    });
  };

  const applyPendingMutations = (): void => {
    const mutations = consumeTimelineMutations();
    if (mutations.deletedIds.length > 0) {
      for (const delId of mutations.deletedIds) {
        timelineList
          .querySelectorAll<HTMLElement>(`article[data-post-id="${CSS.escape(delId)}"]`)
          .forEach((el) => el.remove());
      }
    }

    if (mutations.updatedIds.length > 0) {
      for (const postId of mutations.updatedIds) {
        const card = timelineList.querySelector<HTMLElement>(
          `article[data-post-id="${CSS.escape(postId)}"]`,
        );
        if (!card) continue;
        void fetch(`/api/posts/${encodeURIComponent(postId)}/card`, {
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        })
          .then((res) => (res.ok ? res.json() : null))
          .then((data: { html?: string } | null) => {
            if (!data?.html) return;
            const tpl = document.createElement("template");
            tpl.innerHTML = data.html.trim();
            const nextCard = tpl.content.firstElementChild;
            if (nextCard && card.isConnected) {
              if (nextCard instanceof HTMLElement && card.dataset.tlAppended === "1") {
                nextCard.dataset.tlAppended = "1";
              }
              card.replaceWith(nextCard);
              initCollapsiblePosts([nextCard]);
            }
          })
          .catch(() => {});
      }
    }
  };

  const restoreScrollWithStabilizer = (snapshot: TimelineSnapshot): void => {
    let cancelled = false;
    const alignNow = () => {
      if (cancelled) return;
      if (snapshot.anchorPostId && snapshot.anchorTopOffset !== null) {
        const anchorEl = timelineList.querySelector<HTMLElement>(
          `article[data-post-id="${CSS.escape(snapshot.anchorPostId)}"]`,
        );
        if (anchorEl) {
          const targetY = computeAlignedScrollY(
            window.scrollY,
            anchorEl.getBoundingClientRect().top,
            snapshot.anchorTopOffset,
          );
          window.scrollTo({ top: targetY, behavior: "instant" as ScrollBehavior });
          window.dispatchEvent(new CustomEvent("solilu:timeline-restored"));
          return;
        }
      }
      window.scrollTo({ top: snapshot.scrollY, behavior: "instant" as ScrollBehavior });
      window.dispatchEvent(new CustomEvent("solilu:timeline-restored"));
    };

    const stopStabilizer = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener("wheel", stopStabilizer);
      window.removeEventListener("touchstart", stopStabilizer);
      window.removeEventListener("pointerdown", stopStabilizer);
      window.removeEventListener("keydown", stopStabilizer);
      timelineList.removeEventListener("load", onMediaLoad, true);
      if ("scrollRestoration" in window.history) {
        try {
          window.history.scrollRestoration = "auto";
        } catch {
          // ignore
        }
      }
    };

    const onMediaLoad = (event: Event) => {
      if (cancelled) return;
      if (event.target instanceof HTMLImageElement) {
        alignNow();
      }
    };

    const timeoutId = window.setTimeout(stopStabilizer, 750);
    window.addEventListener("wheel", stopStabilizer, { passive: true, once: true });
    window.addEventListener("touchstart", stopStabilizer, { passive: true, once: true });
    window.addEventListener("pointerdown", stopStabilizer, { passive: true, once: true });
    window.addEventListener("keydown", stopStabilizer, { once: true });
    timelineList.addEventListener("load", onMediaLoad, true);

    alignNow();
    window.requestAnimationFrame(() => {
      alignNow();
      window.requestAnimationFrame(alignNow);
    });
    document.fonts?.ready.then(() => {
      if (!cancelled) {
        initCollapsiblePosts(document);
        alignNow();
      }
    });
  };

  const fetchCursorPage = async (
    cursor: string,
    baseUrl: string,
  ): Promise<{ html: string; nextCursor: string | null } | null> => {
    const res = await fetch(buildPageUrl(baseUrl, cursor, true), {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { html?: string; nextCursor?: string | null };
    return {
      html: typeof data.html === "string" ? data.html : "",
      nextCursor: typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null,
    };
  };

  const updateLoadMoreControls = (nextCursor: string | null, baseUrl: string): void => {
    if (!loadMoreWrap || !loadMoreBtn) return;
    if (nextCursor) {
      loadMoreWrap.dataset.nextCursor = nextCursor;
      loadMoreBtn.href = buildPageUrl(baseUrl, nextCursor, false);
      loadMoreBtn.textContent = cm.loadMore;
      loadMoreBtn.removeAttribute("aria-busy");
      loadMoreBtn.classList.remove("pointer-events-none", "opacity-70");
    } else {
      observer?.disconnect();
      loadMoreWrap.remove();
    }
  };

  const startInfiniteScrollObserver = (): void => {
    if (!loadMoreWrap || !loadMoreBtn || !loadMoreWrap.isConnected) return;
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
  };

  const loadNextPage = async () => {
    if (!loadMoreWrap || !loadMoreBtn || !loadMoreWrap.isConnected) return;
    const cursor = loadMoreWrap.dataset.nextCursor;
    const baseUrl = loadMoreWrap.dataset.baseUrl || window.location.pathname;
    if (!cursor || isLoadingMore) return;

    isLoadingMore = true;
    loadMoreBtn.textContent = cm.loadingMore;
    loadMoreBtn.setAttribute("aria-busy", "true");
    loadMoreBtn.classList.add("pointer-events-none", "opacity-70");

    try {
      const page = await fetchCursorPage(cursor, baseUrl);
      if (!page) throw new Error("Failed to load next page");

      loadedCursors.push(cursor);
      const csrfToken = timelineList.dataset.tlCsrf ?? "";
      const appended = appendHtmlCards(page.html, csrfToken);
      if (appended.length > 0) {
        initCollapsiblePosts(appended);
      }

      updateLoadMoreControls(page.nextCursor, baseUrl);
      if (page.nextCursor && observer && loadMoreWrap.isConnected) {
        observer.unobserve(loadMoreWrap);
        window.requestAnimationFrame(() => {
          if (loadMoreWrap.isConnected) observer?.observe(loadMoreWrap);
        });
      }
    } catch {
      loadMoreBtn.textContent = cm.loadMore;
      loadMoreBtn.removeAttribute("aria-busy");
      loadMoreBtn.classList.remove("pointer-events-none", "opacity-70");
    } finally {
      isLoadingMore = false;
    }
  };

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener("click", (event) => {
      event.preventDefault();
      void loadNextPage();
    });
  }

  // Evaluate and restore saved timeline state BEFORE starting IntersectionObserver
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  const isAdmin = Boolean(document.body.dataset.adminScriptUrl);
  const settingsSig = timelineList.dataset.tlSettings ?? "";
  const navType = getNavigationType();
  const restoreEval = evaluateTimelineRestore({
    currentUrl,
    isAdmin,
    settingsSig,
    navType,
  });

  if (restoreEval.shouldClear) {
    clearTimelineSnapshot();
  }

  if (restoreEval.shouldRestore && restoreEval.snapshot) {
    const snap = restoreEval.snapshot;
    const baseUrl = loadMoreWrap?.dataset.baseUrl || currentUrl;
    const csrfToken = timelineList.dataset.tlCsrf ?? "";

    if ("scrollRestoration" in window.history) {
      try {
        window.history.scrollRestoration = "manual";
      } catch {
        // ignore
      }
    }

    if (snap.extraHtml) {
      loadedCursors.push(...snap.loadedCursors);
      appendHtmlCards(snap.extraHtml, csrfToken);
      updateLoadMoreControls(snap.nextCursor, baseUrl);
      applyPostExpansionStates(snap);
      initCollapsiblePosts(document);
      applyPendingMutations();
      restoreScrollWithStabilizer(snap);
      startInfiniteScrollObserver();
    } else if (snap.loadedCursors.length > 0) {
      // Compact fallback when HTML exceeded sessionStorage quota: replay saved cursors in order
      initCollapsiblePosts(document);
      void (async () => {
        let lastNextCursor: string | null = loadMoreWrap?.dataset.nextCursor ?? null;
        for (const cursor of snap.loadedCursors) {
          try {
            const page = await fetchCursorPage(cursor, baseUrl);
            if (!page) break;
            loadedCursors.push(cursor);
            appendHtmlCards(page.html, csrfToken);
            lastNextCursor = page.nextCursor;
            if (!lastNextCursor) break;
          } catch {
            break;
          }
        }
        updateLoadMoreControls(lastNextCursor, baseUrl);
        applyPostExpansionStates(snap);
        initCollapsiblePosts(document);
        applyPendingMutations();
        restoreScrollWithStabilizer(snap);
        startInfiniteScrollObserver();
      })();
    } else {
      // First-page-only restore (preserves exact anchor/scroll and CW/long-post expansion)
      applyPostExpansionStates(snap);
      initCollapsiblePosts(document);
      applyPendingMutations();
      restoreScrollWithStabilizer(snap);
      startInfiniteScrollObserver();
    }
  } else {
    initCollapsiblePosts(document);
    document.fonts?.ready.then(() => initCollapsiblePosts(document));
    startInfiniteScrollObserver();
  }

  // Save snapshot immediately when clicking a link inside a timeline post card (captures exact clicked post anchor)
  timelineList.addEventListener("click", (event) => {
    if (!isPlainLeftClick(event)) return;
    const target = event.target as HTMLElement | null;
    const link = target?.closest<HTMLAnchorElement>("a[href]");
    if (!link) return;
    if (link.target && link.target !== "_self") return;
    if (
      link.hasAttribute("data-open-compose-modal") ||
      link.hasAttribute("data-open-compose-reply") ||
      link.hasAttribute("data-open-edit-post")
    ) {
      return;
    }
    const article = link.closest<HTMLElement>("article[data-post-id]");
    const postId = article?.dataset.postId;
    if (!article || !postId) return;

    const topOffset = Math.round(article.getBoundingClientRect().top);
    lastClickedAnchor = {
      postId,
      topOffset,
      scrollY: Math.max(0, Math.round(window.scrollY)),
      ts: Date.now(),
    };
    captureTimelineSnapshotFromDom({
      timelineList,
      loadMoreWrap,
      loadedCursors,
      initialServerCount,
      preferredAnchor: { postId, topOffset },
    });
  });

  // Also capture snapshot on pagehide (covers browser navigation, sidebar links, etc.)
  window.addEventListener("pagehide", () => {
    if ("scrollRestoration" in window.history) {
      try {
        window.history.scrollRestoration = "auto";
      } catch {
        // ignore
      }
    }
    if (isSigningOut) {
      clearTimelineSnapshot();
      return;
    }
    const now = Date.now();
    const currentY = Math.max(0, Math.round(window.scrollY));
    const useClickedAnchor =
      lastClickedAnchor &&
      now - lastClickedAnchor.ts < 1500 &&
      Math.abs(currentY - lastClickedAnchor.scrollY) < 20;

    captureTimelineSnapshotFromDom({
      timelineList,
      loadMoreWrap,
      loadedCursors,
      initialServerCount,
      preferredAnchor: useClickedAnchor
        ? { postId: lastClickedAnchor!.postId, topOffset: lastClickedAnchor!.topOffset }
        : null,
    });
  });

  // When restored from browser bfcache, apply any mutations made on /posts/:id (likes, edits, deletes)
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      applyPendingMutations();
      if ("scrollRestoration" in window.history) {
        try {
          window.history.scrollRestoration = "auto";
        } catch {
          // ignore
        }
      }
    }
  });
} else {
  initCollapsiblePosts(document);
  document.fonts?.ready.then(() => initCollapsiblePosts(document));
}

let collapseResizeTimer: number | undefined;
window.addEventListener("resize", () => {
  window.clearTimeout(collapseResizeTimer);
  collapseResizeTimer = window.setTimeout(() => initCollapsiblePosts(document), 150);
});

// Re-measure collapsible posts inside a <details> when reopened (toggle does not bubble, so capture)
document.addEventListener(
  "toggle",
  (event) => {
    const el = event.target;
    if (el instanceof HTMLDetailsElement && el.open) {
      initCollapsiblePosts(el);
    }
  },
  true,
);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
