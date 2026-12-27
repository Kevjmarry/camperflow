import type { SupabaseClient } from '@supabase/supabase-js';
import { uploadGuestPhotos, type ReportKind } from '@/lib/guest/reports';

// Offline outbox for the guest portal: a report, trip photos, check-in, arrival details or
// feedback sent with no signal is kept on the guest's phone (IndexedDB, photos included)
// and sent automatically when there is signal again. Each action carries the booking's own
// code + token (the guest link), so it can only ever go to that booking.

export type GuestActionKind = 'report' | 'tripPhotos' | 'checkin' | 'arrival' | 'feedback';

export type GuestAction = {
  seq?: number;
  kind: GuestActionKind;
  code: string;
  token: string;
  args: Record<string, unknown>;
  files: File[];
  createdAt: number;
};

/** ok: done. queued: kept on the phone. Otherwise the server's answer (error code, field). */
export type GuestResult =
  | { ok: true; queued: boolean }
  | { ok: false; queued: false; error: string; field?: string };

export type GuestOutboxState = { loaded: boolean; actions: GuestAction[]; failed: number; syncing: boolean };

const DB_NAME = 'camperflow-guest-outbox';
const STORE = 'actions';
const RETRY_EVERY_MS = 20_000;

const INITIAL: GuestOutboxState = { loaded: false, actions: [], failed: 0, syncing: false };
let state: GuestOutboxState = INITIAL;
const listeners = new Set<() => void>();
function emit(next: Partial<GuestOutboxState>) { state = { ...state, ...next }; listeners.forEach((l) => l()); }
export function subscribeGuestOutbox(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export function getGuestOutboxState(): GuestOutboxState { return state; }
export function getGuestOutboxServerState(): GuestOutboxState { return INITIAL; }
export function dismissGuestFailures() { emit({ failed: 0 }); }

// ── IndexedDB ──────────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'seq', autoIncrement: true }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}
function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

let loading: Promise<void> | null = null;
export function ensureGuestOutboxLoaded(): Promise<void> {
  if (state.loaded) return Promise.resolve();
  if (!loading) {
    setTimeout(() => { if (!state.loaded) emit({ loaded: true }); }, 2_000);
    loading = tx<GuestAction[]>('readonly', (s) => s.getAll() as IDBRequest<GuestAction[]>)
      .then((actions) => emit({ loaded: true, actions: [...actions.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)), ...state.actions] }))
      .catch(() => emit({ loaded: true }));
  }
  return loading;
}

let memSeq = 1e12;
async function enqueue(action: GuestAction) {
  let seq: number;
  try { seq = Number(await tx<IDBValidKey>('readwrite', (s) => s.add(action))); } catch { seq = memSeq++; }
  emit({ actions: [...state.actions, { ...action, seq }] });
}
async function remove(seq: number) {
  emit({ actions: state.actions.filter((a) => a.seq !== seq) });
  try { await tx('readwrite', (s) => s.delete(seq)); } catch { /* memory only */ }
}

// ── sending ────────────────────────────────────────────────────────────────────

type Exec = { ok: true } | { ok: false; error: string; field?: string };

/** Can this phone reach the CamperFlow server right now? (A cached copy never counts.) */
async function reachable(): Promise<boolean> {
  try {
    const res = await fetch(`/manifest.json?cf=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function execute(sb: SupabaseClient, a: GuestAction, replay: boolean): Promise<Exec> {
  const rpcResult = (data: unknown, error: unknown): Exec => {
    const r = data as { ok?: boolean; error?: string; field?: string } | null;
    if (error || !r) return { ok: false, error: 'generic' };
    if (!r.ok) {
      // Sent before, but the answer was lost: it is there already.
      if (replay && r.error === 'already_sent') return { ok: true };
      return { ok: false, error: r.error ?? 'generic', field: r.field };
    }
    return { ok: true };
  };
  switch (a.kind) {
    case 'report': {
      const up = await uploadGuestPhotos(sb, a.code, a.token, a.args.kind as ReportKind, a.files);
      if ('error' in up) return { ok: false, error: up.error };
      const { data, error } = await sb.rpc('guest_submit_report', {
        p_code: a.code, p_token: a.token, p_kind: a.args.kind, p_details: a.args.details, p_photos: up.paths,
      });
      return rpcResult(data, error);
    }
    case 'tripPhotos': {
      const up = await uploadGuestPhotos(sb, a.code, a.token, 'trip_photo', a.files);
      if ('error' in up) return { ok: false, error: up.error };
      const { data, error } = await sb.rpc('guest_add_trip_photos', {
        p_code: a.code, p_token: a.token, p_paths: up.paths, p_consent_text: a.args.consentText, p_locale: a.args.locale,
      });
      return rpcResult(data, error);
    }
    case 'checkin': {
      const { data, error } = await sb.rpc('guest_save_checkin', {
        p_code: a.code, p_token: a.token, p_renter: a.args.renter, p_drivers: a.args.drivers,
      });
      return rpcResult(data, error);
    }
    case 'arrival': {
      const { data, error } = await sb.rpc('guest_save_arrival', { p_code: a.code, p_token: a.token, p_details: a.args.details });
      return rpcResult(data, error);
    }
    case 'feedback': {
      const res = await fetch('/api/guest/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: a.code, token: a.token, message: a.args.message }),
      });
      return res.ok ? { ok: true } : { ok: false, error: 'generic' };
    }
  }
}

// Audit 2026-12-27: a call that timed out may still finish (slow upload). It is remembered here and
// the outbox waits for it before replaying, so a report or feedback is never sent twice.
let inFlight: { createdAt: number; done: Promise<Exec | null> } | null = null;

/** Runs an action; with no signal (or no answer) it is kept on the phone. Network = the server can't be reached. */
async function attempt(sb: SupabaseClient, a: GuestAction, replay: boolean): Promise<Exec & { network: boolean }> {
  const limit = a.files.length > 0 ? 90_000 : 20_000;
  try {
    const run = execute(sb, a, replay);
    const r = await Promise.race([
      run,
      new Promise<null>((res) => setTimeout(() => res(null), limit)),
    ]);
    if (r === null) {
      inFlight = { createdAt: a.createdAt, done: run.catch(() => null) };
      return { ok: false, error: 'timeout', network: true };
    }
    if (r.ok) return { ...r, network: false };
    return { ...r, network: !(await reachable()) };
  } catch {
    return { ok: false, error: 'generic', network: !(await reachable()) };
  }
}

export async function runGuestAction(
  sb: SupabaseClient,
  action: Omit<GuestAction, 'createdAt' | 'seq'>,
): Promise<GuestResult> {
  await ensureGuestOutboxLoaded();
  const full: GuestAction = { ...action, createdAt: Date.now() };
  if (state.actions.length === 0) {
    const r = await attempt(sb, full, false);
    if (r.ok) return { ok: true, queued: false };
    if (!r.network) return { ok: false, queued: false, error: r.error, field: r.field };
  }
  await enqueue(full);
  void flushGuestOutbox(sb);
  return { ok: true, queued: true };
}

let flushing: Promise<void> | null = null;
export function flushGuestOutbox(sb: SupabaseClient): Promise<void> {
  if (!flushing) flushing = doFlush(sb).finally(() => { flushing = null; });
  return flushing;
}

async function doFlush(sb: SupabaseClient) {
  await ensureGuestOutboxLoaded();
  if (state.actions.length === 0) return;
  emit({ syncing: true });
  try {
    for (;;) {
      const next = state.actions[0];
      if (!next || next.seq === undefined) return;
      if (inFlight) {
        // The earlier, timed-out call for this action ended meanwhile: done = nothing to replay.
        const late = inFlight;
        const res = await Promise.race([late.done, new Promise<null>((r) => setTimeout(() => r(null), 180_000))]);
        if (inFlight === late) inFlight = null;
        if (res?.ok && late.createdAt === next.createdAt) { await remove(next.seq); continue; }
      }
      const r = await attempt(sb, next, true);
      if (!r.ok && r.network) return;
      // Photo tickets are capped per hour (130) and an upload can fail on a weak signal: try again
      // later instead of dropping the report (an out-of-hours return must not be lost).
      if (!r.ok && (r.error === 'too_many' || r.error === 'upload')) return;
      if (!r.ok) {
        console.error('[guest outbox] refused by the server, dropped', next.kind, r.error);
        emit({ failed: state.failed + 1 });
      }
      await remove(next.seq);
    }
  } finally {
    emit({ syncing: false });
  }
}

let autoStarted = false;
export function startGuestOutboxAutoSync(sb: SupabaseClient) {
  if (autoStarted || typeof window === 'undefined') return;
  autoStarted = true;
  const kick = () => { if (state.actions.length > 0) void flushGuestOutbox(sb); };
  void ensureGuestOutboxLoaded().then(kick);
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
  setInterval(kick, RETRY_EVERY_MS);
}
