// Timeline state snapshot & scroll/anchor restoration across back navigation.
// Preserves infinitely-loaded timeline cards, nextCursor, CW/long-post expansion,
// and exact viewport anchor position even when bfcache is bypassed (e.g. logged-in
// pages with Cache-Control: private, no-store, or mobile memory eviction).

export const TIMELINE_SNAPSHOT_KEY = "solilu_timeline_snapshot_v1";
export const TIMELINE_RESTORE_PENDING_KEY = "solilu_timeline_restore_pending_v1";
export const TIMELINE_MUTATIONS_KEY = "solilu_timeline_mutations_v1";

export const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
export const RESTORE_PENDING_TTL_MS = 15 * 1000;
export const MAX_EXTRA_HTML_CHARS = 1_500_000;
export const MAX_FALLBACK_CURSORS = 25;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TimelineSnapshot {
  v: 1;
  url: string;
  isAdmin: boolean;
  settingsSig: string;
  scrollY: number;
  anchorPostId: string | null;
  anchorTopOffset: number | null;
  extraHtml: string;
  loadedCursors: string[];
  nextCursor: string | null;
  expandedPostIds: string[];
  openCwPostIds: string[];
  closedCwPostIds: string[];
  savedAt: number;
}

export interface TimelineMutations {
  updatedIds: string[];
  deletedIds: string[];
  created?: boolean;
}

interface RestorePendingPayload {
  url: string;
  ts: number;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function clearTimelineSnapshot(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(TIMELINE_SNAPSHOT_KEY);
    storage.removeItem(TIMELINE_RESTORE_PENDING_KEY);
    storage.removeItem(TIMELINE_MUTATIONS_KEY);
  } catch {
    // ignore storage errors
  }
}

export function readTimelineSnapshot(
  storage: StorageLike | null = getDefaultStorage(),
  now = Date.now(),
): TimelineSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(TIMELINE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TimelineSnapshot> | null;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.url !== "string" ||
      typeof parsed.isAdmin !== "boolean" ||
      typeof parsed.settingsSig !== "string" ||
      typeof parsed.scrollY !== "number" ||
      typeof parsed.extraHtml !== "string" ||
      !Array.isArray(parsed.loadedCursors) ||
      typeof parsed.savedAt !== "number"
    ) {
      return null;
    }
    if (now - parsed.savedAt > SNAPSHOT_TTL_MS || now < parsed.savedAt - 60_000) {
      storage.removeItem(TIMELINE_SNAPSHOT_KEY);
      return null;
    }
    return {
      v: 1,
      url: parsed.url,
      isAdmin: parsed.isAdmin,
      settingsSig: parsed.settingsSig,
      scrollY: Math.max(0, parsed.scrollY),
      anchorPostId: typeof parsed.anchorPostId === "string" ? parsed.anchorPostId : null,
      anchorTopOffset:
        typeof parsed.anchorTopOffset === "number" && Number.isFinite(parsed.anchorTopOffset)
          ? parsed.anchorTopOffset
          : null,
      extraHtml: parsed.extraHtml,
      loadedCursors: parsed.loadedCursors
        .filter((c): c is string => typeof c === "string" && c.length > 0)
        .slice(0, MAX_FALLBACK_CURSORS),
      nextCursor: typeof parsed.nextCursor === "string" && parsed.nextCursor ? parsed.nextCursor : null,
      expandedPostIds: Array.isArray(parsed.expandedPostIds)
        ? parsed.expandedPostIds.filter((id): id is string => typeof id === "string")
        : [],
      openCwPostIds: Array.isArray(parsed.openCwPostIds)
        ? parsed.openCwPostIds.filter((id): id is string => typeof id === "string")
        : [],
      closedCwPostIds: Array.isArray(parsed.closedCwPostIds)
        ? parsed.closedCwPostIds.filter((id): id is string => typeof id === "string")
        : [],
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function writeTimelineSnapshot(
  snapshot: TimelineSnapshot,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  const trimmedCursors = snapshot.loadedCursors.slice(0, MAX_FALLBACK_CURSORS);
  const candidate: TimelineSnapshot =
    snapshot.extraHtml.length <= MAX_EXTRA_HTML_CHARS
      ? { ...snapshot, loadedCursors: trimmedCursors }
      : { ...snapshot, extraHtml: "", loadedCursors: trimmedCursors };

  try {
    storage.setItem(TIMELINE_SNAPSHOT_KEY, JSON.stringify(candidate));
    return true;
  } catch {
    // QuotaExceededError fallback: drop HTML payload and keep compact cursors + scroll anchor
    try {
      const compact: TimelineSnapshot = {
        ...candidate,
        extraHtml: "",
      };
      storage.setItem(TIMELINE_SNAPSHOT_KEY, JSON.stringify(compact));
      return true;
    } catch {
      return false;
    }
  }
}

export function markTimelineRestorePending(
  url: string,
  storage: StorageLike | null = getDefaultStorage(),
  now = Date.now(),
): void {
  if (!storage || !url) return;
  try {
    const payload: RestorePendingPayload = { url, ts: now };
    storage.setItem(TIMELINE_RESTORE_PENDING_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function consumeTimelineRestorePending(
  currentUrl: string,
  storage: StorageLike | null = getDefaultStorage(),
  now = Date.now(),
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(TIMELINE_RESTORE_PENDING_KEY);
    if (!raw) return false;
    storage.removeItem(TIMELINE_RESTORE_PENDING_KEY);
    const parsed = JSON.parse(raw) as Partial<RestorePendingPayload> | null;
    if (!parsed || typeof parsed.url !== "string" || typeof parsed.ts !== "number") {
      return false;
    }
    if (now - parsed.ts > RESTORE_PENDING_TTL_MS || now < parsed.ts - 5_000) {
      return false;
    }
    return parsed.url === currentUrl;
  } catch {
    return false;
  }
}

export function markTimelinePostMutated(
  postId: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage || !postId) return;
  try {
    const current = readTimelineMutations(storage);
    if (!current.updatedIds.includes(postId)) {
      current.updatedIds.push(postId);
    }
    storage.setItem(TIMELINE_MUTATIONS_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

export function markTimelinePostDeleted(
  postId: string,
  rootPostId?: string | null,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage || !postId) return;
  try {
    const current = readTimelineMutations(storage);
    if (!current.deletedIds.includes(postId)) {
      current.deletedIds.push(postId);
    }
    current.updatedIds = current.updatedIds.filter((id) => id !== postId);
    if (rootPostId && rootPostId !== postId && !current.updatedIds.includes(rootPostId)) {
      current.updatedIds.push(rootPostId);
    }
    storage.setItem(TIMELINE_MUTATIONS_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

export function markTimelinePostCreated(
  replyToId?: string | null,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    const current = readTimelineMutations(storage);
    current.created = true;
    if (replyToId && !current.updatedIds.includes(replyToId)) {
      current.updatedIds.push(replyToId);
    }
    storage.setItem(TIMELINE_MUTATIONS_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

export function readTimelineMutations(
  storage: StorageLike | null = getDefaultStorage(),
): TimelineMutations {
  if (!storage) return { updatedIds: [], deletedIds: [] };
  try {
    const raw = storage.getItem(TIMELINE_MUTATIONS_KEY);
    if (!raw) return { updatedIds: [], deletedIds: [] };
    const parsed = JSON.parse(raw) as Partial<TimelineMutations> | null;
    return {
      updatedIds: Array.isArray(parsed?.updatedIds)
        ? parsed.updatedIds.filter((id): id is string => typeof id === "string")
        : [],
      deletedIds: Array.isArray(parsed?.deletedIds)
        ? parsed.deletedIds.filter((id): id is string => typeof id === "string")
        : [],
      created: parsed?.created === true,
    };
  } catch {
    return { updatedIds: [], deletedIds: [] };
  }
}

export function consumeTimelineMutations(
  storage: StorageLike | null = getDefaultStorage(),
): TimelineMutations {
  const mutations = readTimelineMutations(storage);
  if (storage) {
    try {
      storage.removeItem(TIMELINE_MUTATIONS_KEY);
    } catch {
      // ignore storage errors
    }
  }
  return mutations;
}

export type NavigationTypeLike = "navigate" | "reload" | "back_forward" | "prerender" | "unknown";

export function evaluateTimelineRestore(params: {
  currentUrl: string;
  isAdmin: boolean;
  settingsSig: string;
  navType: NavigationTypeLike;
  storage?: StorageLike | null;
  now?: number;
}): { shouldRestore: boolean; snapshot: TimelineSnapshot | null; shouldClear: boolean } {
  const storage = params.storage === undefined ? getDefaultStorage() : params.storage;
  const now = params.now ?? Date.now();
  const pendingMatches = consumeTimelineRestorePending(params.currentUrl, storage, now);
  const snapshot = readTimelineSnapshot(storage, now);

  if (!snapshot) {
    return { shouldRestore: false, snapshot: null, shouldClear: false };
  }

  // Always discard cached timeline if auth state or display settings changed
  if (snapshot.isAdmin !== params.isAdmin || snapshot.settingsSig !== params.settingsSig) {
    return { shouldRestore: false, snapshot: null, shouldClear: true };
  }

  // Explicit reload should always show a fresh first page from the top
  if (params.navType === "reload") {
    return { shouldRestore: false, snapshot: null, shouldClear: true };
  }

  // Only restore on matching URL via back/forward or explicit smart-back return
  if (snapshot.url !== params.currentUrl) {
    return { shouldRestore: false, snapshot: null, shouldClear: false };
  }

  if (params.navType === "back_forward" || pendingMatches) {
    return { shouldRestore: true, snapshot, shouldClear: false };
  }

  // Direct navigation (e.g. clicking "Timeline" in nav menu) resets to top cleanly
  return { shouldRestore: false, snapshot: null, shouldClear: true };
}

export function getNavigationType(): NavigationTypeLike {
  try {
    const entries = performance.getEntriesByType?.("navigation");
    const nav = entries?.[0] as PerformanceNavigationTiming | undefined;
    if (
      nav?.type === "navigate" ||
      nav?.type === "reload" ||
      nav?.type === "back_forward" ||
      nav?.type === "prerender"
    ) {
      return nav.type;
    }
  } catch {
    // ignore
  }
  return "unknown";
}

export function computeAlignedScrollY(
  currentScrollY: number,
  anchorRectTop: number,
  savedAnchorTopOffset: number,
): number {
  return Math.max(0, Math.round(currentScrollY + anchorRectTop - savedAnchorTopOffset));
}

export function syncCsrfTokensInElement(root: ParentNode, csrfToken: string): void {
  if (!csrfToken) return;
  root.querySelectorAll<HTMLInputElement>('input[name="csrf_token"]').forEach((input) => {
    input.value = csrfToken;
  });
  root.querySelectorAll<HTMLElement>("[data-csrf-token]").forEach((el) => {
    el.dataset.csrfToken = csrfToken;
  });
}

export function closeMenusInElement(root: ParentNode): void {
  root.querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]").forEach((el) => {
    el.open = false;
  });
}

export function getFirstVisiblePostAnchor(
  timelineList: HTMLElement,
): { postId: string; topOffset: number } | null {
  const headerEl = document.getElementById("solilu-mobile-header");
  const headerRect = headerEl ? headerEl.getBoundingClientRect() : null;
  const headerBottom =
    headerRect && headerRect.height > 0 && headerRect.bottom > 0 ? headerRect.bottom : 0;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;

  const articles = timelineList.querySelectorAll<HTMLElement>("article[data-post-id]");
  for (const article of articles) {
    const postId = article.dataset.postId;
    if (!postId) continue;
    const rect = article.getBoundingClientRect();
    if (rect.bottom > headerBottom + 4 && rect.top < viewportHeight) {
      return { postId, topOffset: Math.round(rect.top) };
    }
  }
  return null;
}

export function captureTimelineSnapshotFromDom(params: {
  timelineList: HTMLElement;
  loadMoreWrap: HTMLElement | null;
  loadedCursors: string[];
  initialServerCount?: number;
  preferredAnchor?: { postId: string; topOffset: number } | null;
  storage?: StorageLike | null;
}): boolean {
  const { timelineList, loadMoreWrap, loadedCursors, initialServerCount, preferredAnchor } = params;
  const isAdmin = Boolean(document.body.dataset.adminScriptUrl);
  const settingsSig = timelineList.dataset.tlSettings ?? "";
  const url = `${window.location.pathname}${window.location.search}`;
  const scrollY = Math.max(0, Math.round(window.scrollY));

  const anchor = preferredAnchor ?? getFirstVisiblePostAnchor(timelineList);

  const extraChunks: string[] = [];
  const expandedPostIds: string[] = [];
  const openCwPostIds: string[] = [];
  const closedCwPostIds: string[] = [];

  const articles = timelineList.querySelectorAll<HTMLElement>("article[data-post-id]");
  articles.forEach((article, index) => {
    const postId = article.dataset.postId;
    if (!postId) return;

    if (article.querySelector('[data-collapsible-post][data-collapsible-expanded="1"]')) {
      expandedPostIds.push(postId);
    }

    const cwDetails = article.querySelector<HTMLDetailsElement>("details:not([data-post-menu])");
    if (cwDetails) {
      if (cwDetails.open) {
        openCwPostIds.push(postId);
      } else {
        closedCwPostIds.push(postId);
      }
    }

    const isBeyondFirstPage =
      article.dataset.tlAppended === "1" ||
      (typeof initialServerCount === "number" &&
        initialServerCount > 0 &&
        index >= initialServerCount);

    if (isBeyondFirstPage) {
      // Ensure open menus are not baked into snapshot HTML
      const openMenus = article.querySelectorAll<HTMLDetailsElement>("details[data-post-menu][open]");
      openMenus.forEach((m) => {
        m.open = false;
      });
      extraChunks.push(article.outerHTML);
    }
  });

  const nextCursor =
    loadMoreWrap && loadMoreWrap.isConnected && loadMoreWrap.dataset.nextCursor
      ? loadMoreWrap.dataset.nextCursor
      : null;

  return writeTimelineSnapshot(
    {
      v: 1,
      url,
      isAdmin,
      settingsSig,
      scrollY,
      anchorPostId: anchor?.postId ?? null,
      anchorTopOffset: anchor?.topOffset ?? null,
      extraHtml: extraChunks.join(""),
      loadedCursors: [...loadedCursors],
      nextCursor,
      expandedPostIds,
      openCwPostIds,
      closedCwPostIds,
      savedAt: Date.now(),
    },
    params.storage,
  );
}
