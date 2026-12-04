import type { EditOperation } from "../types/editor";
import type { EditState } from "../state/editModel";
import { normalizeLegacyOperations } from "../editor/linkTarget";

const DB_NAME = "akki-pdf-editor";
const STORE = "sessions";
const SIGNATURE_STORE = "signatures";
const VERSION = 2;

export type SavedSession = {
  id: string;
  name: string;
  updatedAt: number;
  bytes: Uint8Array;
  pageIndex?: number;
  scale?: number;
  rotation?: number;
  editState?: Pick<EditState, "operations" | "past" | "future">;
  operations?: EditOperation[];
};

export type SessionSummary = {
  id: string;
  name: string;
  updatedAt: number;
  operationCount: number;
  pageIndex?: number;
};

export type SessionSaveInput = {
  id: string;
  name: string;
  updatedAt: number;
  bytes: Uint8Array;
  pageIndex?: number;
  scale?: number;
  rotation?: number;
  editState: Pick<EditState, "operations" | "past" | "future">;
  operations: EditOperation[];
};

/**
 * Sessions saved before link targets became a kind union stored `{ href }`
 * links. Normalize every operation list (current, undo, redo) on the way out
 * of IndexedDB so old data keeps loading.
 */
function normalizeSession(session: SavedSession | undefined): SavedSession | undefined {
  if (!session) return session;
  return {
    ...session,
    operations: session.operations ? normalizeLegacyOperations(session.operations) : session.operations,
    editState: session.editState
      ? {
          operations: normalizeLegacyOperations(session.editState.operations),
          past: session.editState.past.map((entry) => ({ ...entry, operations: normalizeLegacyOperations(entry.operations) })),
          future: session.editState.future.map((entry) => ({ ...entry, operations: normalizeLegacyOperations(entry.operations) })),
        }
      : session.editState,
  };
}

/**
 * Shared connection promise: every session/signature call reuses one live
 * IndexedDB handle instead of paying an open/close round-trip per call
 * (autosave writes every ~600ms of edit inactivity, so this is a hot path).
 */
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, VERSION);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading the schema must not be blocked by this handle:
      // release it and let the next storage call reopen lazily.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      // The browser can force-close the connection outside our control
      // (storage eviction under disk pressure, some private-mode behavior) —
      // that fires `close`, not `versionchange`. Without this, a stale
      // `dbPromise` would resolve to a dead handle forever, and every
      // subsequent `transaction()` call would throw `InvalidStateError`,
      // silently breaking autosave for the rest of the session. Reopening
      // lazily on the next call restores the self-healing the old
      // open-per-call code had for free.
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SIGNATURE_STORE)) {
        db.createObjectStore(SIGNATURE_STORE, { keyPath: "id" });
      }
    };
  });
  return dbPromise;
}

/** Close and forget the shared connection (version-change safety valve; also used by tests). */
export async function closeStorageConnection() {
  if (!dbPromise) return;
  const pending = dbPromise;
  dbPromise = null;
  try {
    (await pending).close();
  } catch {
    // The connection never opened successfully; nothing to close.
  }
}

async function read<T>(store: string, query: (objectStore: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const request = query(db.transaction(store, "readonly").objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function write(store: string, change: (objectStore: IDBObjectStore) => void) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    change(tx.objectStore(store));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveSession(session: SessionSaveInput) {
  await write(STORE, (objectStore) => objectStore.put(session));
}

export async function listSessions(): Promise<SessionSummary[]> {
  const sessions = await read<SavedSession[]>(STORE, (objectStore) => objectStore.getAll());
  return sessions
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((session) => {
      // Match what getSession/getLatestSession will actually restore:
      // normalizeSession filters retired operation types (e.g. table-region)
      // and remaps legacy link shapes, so a raw getAll() count here can
      // overstate "N edits" relative to what comes back on restore.
      const operations = normalizeLegacyOperations(session.editState?.operations ?? session.operations ?? []);
      return {
        id: session.id,
        name: session.name,
        updatedAt: session.updatedAt,
        operationCount: operations.length,
        pageIndex: session.pageIndex,
      };
    });
}

export async function getLatestSession(): Promise<SavedSession | undefined> {
  const sessions = await read<SavedSession[]>(STORE, (objectStore) => objectStore.getAll());
  return normalizeSession(sessions.sort((a, b) => b.updatedAt - a.updatedAt)[0]);
}

export async function getSession(id: string): Promise<SavedSession | undefined> {
  return normalizeSession(await read<SavedSession | undefined>(STORE, (objectStore) => objectStore.get(id)));
}

export async function deleteSession(id: string) {
  await write(STORE, (objectStore) => objectStore.delete(id));
}

export async function clearSessions() {
  await write(STORE, (objectStore) => objectStore.clear());
}

/**
 * A reusable signature captured in the signature studio. Only typed styling
 * ({value, fontFamily, color}) or a data:image/(png|jpeg) payload in `value`
 * is ever persisted — no other blob shapes reach this store.
 */
export type SavedSignature = {
  id: string;
  createdAt: number;
  mode: "typed" | "image";
  value: string;
  color: string;
  fontFamily?: string;
};

export async function saveSignature(signature: SavedSignature) {
  await write(SIGNATURE_STORE, (objectStore) => objectStore.put(signature));
}

export async function listSignatures(): Promise<SavedSignature[]> {
  const signatures = await read<SavedSignature[]>(SIGNATURE_STORE, (objectStore) => objectStore.getAll());
  return signatures.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteSignature(id: string) {
  await write(SIGNATURE_STORE, (objectStore) => objectStore.delete(id));
}
