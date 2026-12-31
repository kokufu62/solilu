// Offline Draft Storage (IndexedDB with localStorage fallback) & publish draft-clear cookie helpers
const DRAFT_DB_NAME = "solilu-drafts";
const DRAFT_STORE = "drafts";

export interface ComposerDraft {
  content: string;
  cw: string;
  updatedAt: number;
}

let draftDbPromise: Promise<IDBDatabase> | null = null;

function openDraftDb(): Promise<IDBDatabase> {
  if (draftDbPromise) {
    return draftDbPromise;
  }
  draftDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DRAFT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DRAFT_STORE)) {
        req.result.createObjectStore(DRAFT_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        draftDbPromise = null;
      };
      db.onclose = () => {
        draftDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      draftDbPromise = null;
      reject(req.error);
    };
  });
  return draftDbPromise;
}

const draftKeyEpoch = new Map<string, number>();
const draftKeyQueue = new Map<string, Promise<void>>();

function enqueueDraftOp(key: string, op: () => Promise<void>): Promise<void> {
  const prev = draftKeyQueue.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(op);
  draftKeyQueue.set(key, next);
  void next.finally(() => {
    if (draftKeyQueue.get(key) === next) {
      draftKeyQueue.delete(key);
    }
  });
  return next;
}

export function saveDraft(key: string, draft: ComposerDraft): Promise<void> {
  const epoch = (draftKeyEpoch.get(key) ?? 0) + 1;
  draftKeyEpoch.set(key, epoch);
  return enqueueDraftOp(key, async () => {
    if (draftKeyEpoch.get(key) !== epoch) return;
    try {
      const db = await openDraftDb();
      if (draftKeyEpoch.get(key) !== epoch) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, "readwrite");
        tx.objectStore(DRAFT_STORE).put(draft, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      if (draftKeyEpoch.get(key) !== epoch) return;
      try {
        localStorage.setItem(`solilu_draft:${key}`, JSON.stringify(draft));
      } catch {
        // ignore restricted storage
      }
    }
  });
}

export async function loadDraft(key: string): Promise<ComposerDraft | null> {
  const pending = draftKeyQueue.get(key);
  if (pending) {
    await pending.catch(() => {});
  }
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

export function clearDraft(key: string): Promise<void> {
  const epoch = (draftKeyEpoch.get(key) ?? 0) + 1;
  draftKeyEpoch.set(key, epoch);
  try {
    localStorage.removeItem(`solilu_draft:${key}`);
  } catch {
    // ignore storage errors
  }
  return enqueueDraftOp(key, async () => {
    if (draftKeyEpoch.get(key) !== epoch) return;
    try {
      const db = await openDraftDb();
      if (draftKeyEpoch.get(key) !== epoch) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, "readwrite");
        tx.objectStore(DRAFT_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore indexedDB errors
    }
  });
}

export function readClearDraftCookie(): { confirmed: boolean; draftKey: string | null } {
  const match = document.cookie.match(/(?:^|;\s*)solilu_clear_draft=([^;]*)/);
  if (!match) {
    return { confirmed: false, draftKey: null };
  }
  let draftKey: string | null = null;
  if (match[1]) {
    try {
      draftKey = decodeURIComponent(match[1]);
    } catch {
      draftKey = match[1];
    }
  }
  return { confirmed: true, draftKey };
}

export function deleteClearDraftCookie(): void {
  const secureAttr = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `solilu_clear_draft=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
}
