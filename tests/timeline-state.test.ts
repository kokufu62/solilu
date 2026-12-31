import { describe, expect, it } from "vitest";
import {
  clearTimelineSnapshot,
  computeAlignedScrollY,
  consumeTimelineMutations,
  consumeTimelineRestorePending,
  evaluateTimelineRestore,
  markTimelinePostCreated,
  markTimelinePostDeleted,
  markTimelinePostMutated,
  markTimelineRestorePending,
  MAX_EXTRA_HTML_CHARS,
  readTimelineSnapshot,
  RESTORE_PENDING_TTL_MS,
  SNAPSHOT_TTL_MS,
  TIMELINE_SNAPSHOT_KEY,
  writeTimelineSnapshot,
  type StorageLike,
  type TimelineSnapshot,
} from "../src/web/client/timeline-state.js";

function createMemoryStorage(options?: { failOnceOnLarge?: boolean }): StorageLike {
  const map = new Map<string, string>();
  let failedOnce = false;
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (options?.failOnceOnLarge && !failedOnce && value.length > 500) {
        failedOnce = true;
        throw new Error("QuotaExceededError");
      }
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeSnapshot(overrides: Partial<TimelineSnapshot> = {}): TimelineSnapshot {
  return {
    v: 1,
    url: "/",
    isAdmin: true,
    settingsSig: "ja|large|0|0|public",
    scrollY: 3200,
    anchorPostId: "post-25",
    anchorTopOffset: 120,
    extraHtml: '<article data-post-id="post-25">hello</article>',
    loadedCursors: ["cursor-1", "cursor-2"],
    nextCursor: "cursor-3",
    expandedPostIds: ["post-12"],
    openCwPostIds: ["post-25"],
    closedCwPostIds: [],
    savedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("Timeline state snapshot & back-navigation restoration", () => {
  it("restores on back_forward when url, auth state, and settings match", () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_010_000;
    const snap = makeSnapshot({ savedAt: now - 5_000 });
    expect(writeTimelineSnapshot(snap, storage)).toBe(true);

    const res = evaluateTimelineRestore({
      currentUrl: "/",
      isAdmin: true,
      settingsSig: "ja|large|0|0|public",
      navType: "back_forward",
      storage,
      now,
    });
    expect(res.shouldRestore).toBe(true);
    expect(res.shouldClear).toBe(false);
    expect(res.snapshot?.anchorPostId).toBe("post-25");
    expect(res.snapshot?.nextCursor).toBe("cursor-3");
    expect(res.snapshot?.loadedCursors).toEqual(["cursor-1", "cursor-2"]);
  });

  it("restores on navigate when smart-back restorePending flag is set (and consumes it once)", () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_010_000;
    writeTimelineSnapshot(makeSnapshot({ url: "/tags/memo", savedAt: now - 2_000 }), storage);
    markTimelineRestorePending("/tags/memo", storage, now - 500);

    const first = evaluateTimelineRestore({
      currentUrl: "/tags/memo",
      isAdmin: true,
      settingsSig: "ja|large|0|0|public",
      navType: "navigate",
      storage,
      now,
    });
    expect(first.shouldRestore).toBe(true);

    // Pending flag is consumed once, so a subsequent direct navigate resets cleanly
    const second = evaluateTimelineRestore({
      currentUrl: "/tags/memo",
      isAdmin: true,
      settingsSig: "ja|large|0|0|public",
      navType: "navigate",
      storage,
      now: now + 100,
    });
    expect(second.shouldRestore).toBe(false);
    expect(second.shouldClear).toBe(true);
  });

  it("refuses to restore when auth state changes (prevents leaking followers-only posts after logout)", () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_010_000;
    writeTimelineSnapshot(makeSnapshot({ isAdmin: true, savedAt: now - 1_000 }), storage);

    const res = evaluateTimelineRestore({
      currentUrl: "/",
      isAdmin: false,
      settingsSig: "ja|large|0|0|public",
      navType: "back_forward",
      storage,
      now,
    });
    expect(res.shouldRestore).toBe(false);
    expect(res.shouldClear).toBe(true);
  });

  it("refuses to restore when display settings changed or on explicit reload", () => {
    const storage = createMemoryStorage();
    const now = 1_700_000_010_000;
    writeTimelineSnapshot(makeSnapshot({ savedAt: now - 1_000 }), storage);

    const settingsChanged = evaluateTimelineRestore({
      currentUrl: "/",
      isAdmin: true,
      settingsSig: "ja|small|0|0|public",
      navType: "back_forward",
      storage,
      now,
    });
    expect(settingsChanged.shouldRestore).toBe(false);
    expect(settingsChanged.shouldClear).toBe(true);

    const reloadRes = evaluateTimelineRestore({
      currentUrl: "/",
      isAdmin: true,
      settingsSig: "ja|large|0|0|public",
      navType: "reload",
      storage,
      now,
    });
    expect(reloadRes.shouldRestore).toBe(false);
    expect(reloadRes.shouldClear).toBe(true);
  });

  it("ignores expired snapshots and expired restorePending flags", () => {
    const storage = createMemoryStorage();
    const base = 1_700_000_000_000;
    writeTimelineSnapshot(makeSnapshot({ savedAt: base }), storage);
    expect(readTimelineSnapshot(storage, base + SNAPSHOT_TTL_MS + 1)).toBeNull();
    expect(storage.getItem(TIMELINE_SNAPSHOT_KEY)).toBeNull();

    markTimelineRestorePending("/", storage, base);
    expect(consumeTimelineRestorePending("/", storage, base + RESTORE_PENDING_TTL_MS + 1)).toBe(
      false,
    );
  });

  it("falls back to compact cursor-only snapshot when HTML exceeds limit or triggers QuotaExceededError", () => {
    const storage = createMemoryStorage({ failOnceOnLarge: true });
    const bigHtml = "x".repeat(1000);
    expect(
      writeTimelineSnapshot(
        makeSnapshot({ extraHtml: bigHtml, loadedCursors: ["c1", "c2"] }),
        storage,
      ),
    ).toBe(true);

    const stored = readTimelineSnapshot(storage, 1_700_000_001_000);
    expect(stored).not.toBeNull();
    expect(stored!.extraHtml).toBe("");
    expect(stored!.loadedCursors).toEqual(["c1", "c2"]);
    expect(stored!.anchorPostId).toBe("post-25");

    const storage2 = createMemoryStorage();
    const hugeHtml = "a".repeat(MAX_EXTRA_HTML_CHARS + 10);
    expect(
      writeTimelineSnapshot(
        makeSnapshot({ extraHtml: hugeHtml, loadedCursors: ["c1"] }),
        storage2,
      ),
    ).toBe(true);
    const stored2 = readTimelineSnapshot(storage2, 1_700_000_001_000);
    expect(stored2!.extraHtml).toBe("");
    expect(stored2!.loadedCursors).toEqual(["c1"]);
  });

  it("tracks post update, delete, and reply mutations and clears all keys on clearTimelineSnapshot", () => {
    const storage = createMemoryStorage();
    markTimelinePostMutated("p1", storage);
    markTimelinePostMutated("p2", storage);
    markTimelinePostDeleted("p2", "p-root", storage);
    markTimelinePostCreated("p-parent", storage);

    const mutations = consumeTimelineMutations(storage);
    expect(mutations.deletedIds).toEqual(["p2"]);
    expect(mutations.updatedIds).toEqual(["p1", "p-root", "p-parent"]);
    expect(mutations.created).toBe(true);

    // Consumed once
    expect(consumeTimelineMutations(storage)).toEqual({ updatedIds: [], deletedIds: [] });

    writeTimelineSnapshot(makeSnapshot(), storage);
    markTimelineRestorePending("/", storage);
    markTimelinePostMutated("p9", storage);
    clearTimelineSnapshot(storage);
    expect(readTimelineSnapshot(storage, 1_700_000_001_000)).toBeNull();
    expect(consumeTimelineRestorePending("/", storage)).toBe(false);
    expect(consumeTimelineMutations(storage)).toEqual({ updatedIds: [], deletedIds: [] });
  });

  it("computes exact aligned scrollY from anchor offset without negative values", () => {
    expect(computeAlignedScrollY(1500, 320, 120)).toBe(1700);
    expect(computeAlignedScrollY(1500, 80, 120)).toBe(1460);
    expect(computeAlignedScrollY(50, 20, 200)).toBe(0);
  });
});
