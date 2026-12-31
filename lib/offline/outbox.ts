import type { SupabaseClient } from '@supabase/supabase-js';

// Offline outbox for staff checklist writes.
//
// A write is tried straight away. If the network is down (no answer, timeout, or the
// tablet's wifi drops), it is stored on the device (IndexedDB) and sent later, in the
// order it was made. While anything of this user is waiting, new writes queue behind it,
// so an older value can never land after a newer one. Real refusals from the server
// (locks, permissions) are not queued: they come back as errors, as before.
//
// Every operation is safe to send twice (update by id, insert with a fixed id, rpc that
// sets one key, upload of a fixed path), because a request that timed out may still
// have reached the server.

export type UpdateTable = 'checklist_instance_items' | 'checklist_instances';
export type InsertTable = 'vehicle_issues';
export type RpcName = 'patch_booking_staff_meta' | 'record_equipment_check';

export type OutboxOp =
  | { kind: 'update'; table: UpdateTable; id: string; patch: Record<string, unknown> }
  | { kind: 'insert'; table: InsertTable; row: Record<string, unknown> & { id: string } }
  | { kind: 'rpc'; fn: RpcName; args: Record<string, unknown> }
  | { kind: 'upload'; bucket: string; path: string; blob: Blob; contentType: string };

export type OutboxEntry = {
  seq?: number;
  userId: string;
  /** The checklist instance the write belongs to. */
  scope: string;
  op: OutboxOp;
  createdAt: number;
};

export type OutboxFailure = { seq: number; scope: string; what: string; message: string; at: number };

export type OutboxState = {
  loaded: boolean;
  /** False after a write could not reach the server; true again after one did. */
  online: boolean;
  syncing: boolean;
  entries: OutboxEntry[];
  failures: OutboxFailure[];
};

export type WriteError = { message: string; code?: string; details?: string; hint?: string };
export type WriteResult<T = unknown> = { data: T | null; error: WriteError | null; queued: boolean };

const DB_NAME = 'camperflow-outbox';
const DB_VERSION = 1;
const ENTRIES = 'entries';
const FAILURES = 'failures';
export const WRITE_TIMEOUT_MS = 8_000;
const UPLOAD_TIMEOUT_MS = 45_000;
const RETRY_EVERY_MS = 15_000;

// ── state ──────────────────────────────────────────────────────────────────────

const INITIAL: OutboxState = { loaded: false, online: true, syncing: false, entries: [], failures: [] };
let state: OutboxState = INITIAL;
const listeners = new Set<() => void>();

function emit(next: Partial<OutboxState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function getOutboxState(): OutboxState { return state; }
export function getOutboxServerState(): OutboxState { return INITIAL; }

export function pendingFor(scope: string, s: Pick<OutboxState, 'entries'> = state): OutboxEntry[] {
  return s.entries.filter((e) => e.scope === scope);
}
export function isKnownOffline(): boolean { return !state.online; }

// ── local photo previews ───────────────────────────────────────────────────────

const localUrls = new Map<string, string>();
/** A photo taken offline is shown from the device until it is uploaded. */
export function localPhotoUrl(path: string): string | null { return localUrls.get(path) ?? null; }
function registerLocalPhoto(op: OutboxOp) {
  if (op.kind !== 'upload' || localUrls.has(op.path) || typeof URL === 'undefined') return;
  try { localUrls.set(op.path, URL.createObjectURL(op.blob)); } catch { /* no preview */ }
}

// ── signed-in user, without the network ───────────────────────────────────────

let cachedUserId: string | null = null;
/**
 * The signed-in user's id from the session stored on the device. auth.getUser() asks the
 * server and returns nothing offline; this does not. The server still checks every write.
 */
export async function getUserIdOffline(sb: SupabaseClient<any>): Promise<string | null> {
  try {
    const res = await Promise.race([
      sb.auth.getSession(),
      new Promise<null>((r) => setTimeout(() => r(null), 3_000)),
    ]);
    const id = res && 'data' in res ? res.data.session?.user?.id ?? null : null;
    if (id) cachedUserId = id;
  } catch { /* keep the cached id */ }
  return cachedUserId;
}

// ── IndexedDB ──────────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(ENTRIES, { keyPath: 'seq', autoIncrement: true });
        req.result.createObjectStore(FAILURES, { keyPath: 'seq' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = run(t.objectStore(store));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

let loading: Promise<void> | null = null;
/** Loads what is waiting on this device. Never throws; without IndexedDB the queue lives in memory. */
export function ensureOutboxLoaded(): Promise<void> {
  if (state.loaded) return Promise.resolve();
  if (!loading) {
    // Never keep the checklist waiting: a stuck IndexedDB (seen in some private modes) gives up after 2 s.
    setTimeout(() => { if (!state.loaded) emit({ loaded: true }); }, 2_000);
    loading = (async () => {
      try {
        const [entries, failures] = await Promise.all([
          tx<OutboxEntry[]>(ENTRIES, 'readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>),
          tx<OutboxFailure[]>(FAILURES, 'readonly', (s) => s.getAll() as IDBRequest<OutboxFailure[]>),
        ]);
        entries.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
        entries.forEach((e) => registerLocalPhoto(e.op));
        emit({ loaded: true, entries: [...entries, ...state.entries], failures });
      } catch (e) {
        console.warn('[outbox] IndexedDB unavailable, queue kept in memory only', e);
        emit({ loaded: true });
      }
    })();
  }
  return loading;
}

let memSeq = 1e12; // in-memory fallback ids, far above IndexedDB's
async function enqueue(entry: OutboxEntry): Promise<void> {
  registerLocalPhoto(entry.op);
  let seq: number;
  try {
    seq = Number(await tx<IDBValidKey>(ENTRIES, 'readwrite', (s) => s.add(entry)));
  } catch {
    seq = memSeq++;
  }
  emit({ entries: [...state.entries, { ...entry, seq }] });
}

async function removeEntry(seq: number): Promise<void> {
  emit({ entries: state.entries.filter((e) => e.seq !== seq) });
  try { await tx(ENTRIES, 'readwrite', (s) => s.delete(seq)); } catch { /* memory only */ }
}

async function addFailure(entry: OutboxEntry, message: string): Promise<void> {
  const f: OutboxFailure = { seq: entry.seq ?? Date.now(), scope: entry.scope, what: describeOp(entry.op), message, at: Date.now() };
  emit({ failures: [...state.failures, f] });
  try { await tx(FAILURES, 'readwrite', (s) => s.put(f)); } catch { /* memory only */ }
}

export async function dismissFailures(scope: string): Promise<void> {
  const gone = state.failures.filter((f) => f.scope === scope);
  emit({ failures: state.failures.filter((f) => f.scope !== scope) });
  try { await Promise.all(gone.map((f) => tx(FAILURES, 'readwrite', (s) => s.delete(f.seq)))); } catch { /* memory only */ }
}

function describeOp(op: OutboxOp): string {
  switch (op.kind) {
    case 'update': return `${op.table} ${Object.keys(op.patch).join(', ')}`;
    case 'insert': return op.table;
    case 'rpc': return op.fn === 'patch_booking_staff_meta' ? String(op.args.p_key ?? op.fn) : op.fn;
    case 'upload': return 'photo';
  }
}

// ── sending ────────────────────────────────────────────────────────────────────

type Exec = { data: unknown; error: WriteError | null; network: boolean; status: number };

const NETWORK_MESSAGE = /failed to fetch|load failed|networkerror|network request failed|network connection|aborterror|aborted|timed? ?out|fetch failed/i;
const AUTH_MESSAGE = /jwt|exp claim|token.*expired/i;

/** No answer, a timeout, a gateway error or an expired sign-in: try again later. */
export function isNetworkFailure(status: number, error: { name?: string; message?: string; statusCode?: string } | null): boolean {
  if (status === 401 || status === 408 || status === 502 || status === 503 || status === 504) return true;
  if (!error) return false;
  if (status === 0) return true;
  if (error.name === 'StorageUnknownError') return true;
  const msg = `${error.name ?? ''} ${error.message ?? ''}`;
  return NETWORK_MESSAGE.test(msg) || AUTH_MESSAGE.test(msg);
}

function toWriteError(e: any): WriteError {
  return { message: String(e?.message ?? e ?? 'error'), code: e?.code ?? e?.statusCode, details: e?.details, hint: e?.hint };
}

async function execute(sb: SupabaseClient<any>, op: OutboxOp): Promise<Exec> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, op.kind === 'upload' ? UPLOAD_TIMEOUT_MS : WRITE_TIMEOUT_MS);
  try {
    if (op.kind === 'upload') {
      const res = await Promise.race([
        sb.storage.from(op.bucket).upload(op.path, op.blob, { contentType: op.contentType, upsert: false }),
        new Promise<null>((r) => ctrl.signal.addEventListener('abort', () => r(null))),
      ]);
      if (!res) return { data: null, error: { message: 'timeout' }, network: true, status: 0 };
      const err = res.error as any;
      if (!err) return { data: res.data, error: null, network: false, status: 200 };
      // Sent twice (the first answer was lost): the photo is already there.
      if (String(err.statusCode) === '409' || /already exists|duplicate/i.test(err.message ?? '')) {
        return { data: { path: op.path }, error: null, network: false, status: 200 };
      }
      const status = Number(err.status ?? err.statusCode ?? 0) || 0;
      return { data: null, error: toWriteError(err), network: isNetworkFailure(status, err), status };
    }

    let res: { data: unknown; error: any; status: number };
    if (op.kind === 'update') {
      res = await sb.from(op.table).update(op.patch).eq('id', op.id).select('id').abortSignal(ctrl.signal);
    } else if (op.kind === 'insert') {
      res = await sb.from(op.table).insert(op.row).select('id').abortSignal(ctrl.signal);
      if (res.error?.code === '23505') return { data: [{ id: op.row.id }], error: null, network: false, status: 201 };
    } else {
      res = await sb.rpc(op.fn, op.args).abortSignal(ctrl.signal);
    }
    const network = timedOut || isNetworkFailure(res.status, res.error);
    return { data: res.data, error: res.error ? toWriteError(res.error) : null, network, status: res.status };
  } catch (e: any) {
    const network = timedOut || e?.name === 'TypeError' || e?.name === 'AbortError' || NETWORK_MESSAGE.test(String(e?.message));
    return { data: null, error: toWriteError(e), network, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a write now, or keeps it on the device when there is no connection.
 * queued: true means it is saved locally and will be sent automatically.
 */
export async function runWrite<T = unknown>(sb: SupabaseClient<any>, scope: string, op: OutboxOp): Promise<WriteResult<T>> {
  await ensureOutboxLoaded();
  const userId = await getUserIdOffline(sb);
  if (!userId) {
    // Not signed in: nothing to queue for; let the server answer.
    const r = await execute(sb, op);
    return { data: r.data as T, error: r.error, queued: false };
  }
  const waiting = state.entries.some((e) => e.userId === userId);
  if (!waiting) {
    const r = await execute(sb, op);
    if (!r.network) {
      if (!state.online) emit({ online: true });
      return { data: r.data as T, error: r.error, queued: false };
    }
    emit({ online: false });
  }
  await enqueue({ userId, scope, op, createdAt: Date.now() });
  if (waiting) void flushOutbox(sb);
  return { data: null, error: null, queued: true };
}

let flushing: Promise<void> | null = null;
/** Sends what is waiting, in order. Stops at the first write that still can't get through. */
export function flushOutbox(sb: SupabaseClient<any>): Promise<void> {
  if (!flushing) flushing = doFlush(sb).finally(() => { flushing = null; });
  return flushing;
}

async function doFlush(sb: SupabaseClient<any>): Promise<void> {
  await ensureOutboxLoaded();
  const userId = await getUserIdOffline(sb);
  if (!userId || !state.entries.some((e) => e.userId === userId)) return;
  emit({ syncing: true });
  let refreshed = false;
  try {
    for (;;) {
      const next = state.entries.find((e) => e.userId === userId);
      if (!next || next.seq === undefined) return;
      const r = await execute(sb, next.op);
      if (r.network) {
        if (r.status === 401 && !refreshed) {
          refreshed = true;
          await sb.auth.refreshSession().catch(() => {});
          continue;
        }
        emit({ online: false });
        return;
      }
      emit({ online: true });
      const noRows = next.op.kind === 'update' && !r.error && Array.isArray(r.data) && r.data.length === 0;
      // 238: the queued functions answer NULL (booking gone) or {ok: false} (locked, not found)
      // without an error; that is a refusal too, not a success.
      const rpcData = r.data as { ok?: unknown; error?: unknown } | null | undefined;
      const rpcRefused = next.op.kind === 'rpc' && !r.error
        && (rpcData == null || (typeof rpcData === 'object' && !Array.isArray(rpcData) && rpcData.ok === false));
      if (r.error || noRows || rpcRefused) {
        console.error('[outbox] write refused by the server, dropped', describeOp(next.op), r.error ?? rpcData);
        const why = r.error?.message
          ?? (rpcRefused && rpcData && typeof rpcData.error === 'string' ? rpcData.error : 'not saved');
        await addFailure(next, why);
      }
      await removeEntry(next.seq);
    }
  } finally {
    emit({ syncing: false });
  }
}

/** Waits up to `ms` for this checklist's waiting writes to be sent. True when none are left. */
export async function flushScope(sb: SupabaseClient<any>, scope: string, ms = 10_000): Promise<boolean> {
  await ensureOutboxLoaded();
  if (pendingFor(scope).length === 0) return true;
  await Promise.race([flushOutbox(sb), new Promise((r) => setTimeout(r, ms))]);
  return pendingFor(scope).length === 0;
}

let autoSyncStarted = false;
/** Retries every 15 s while something is waiting, and when the device says it is back online. */
export function startOutboxAutoSync(sb: SupabaseClient<any>): void {
  if (autoSyncStarted || typeof window === 'undefined') return;
  autoSyncStarted = true;
  const kick = () => { if (state.entries.length > 0) void flushOutbox(sb); };
  void ensureOutboxLoaded().then(kick);
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
  setInterval(kick, RETRY_EVERY_MS);
}
