'use client';

import { useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from 'react';
import KmSummary from '@/components/staff/booking/KmSummary';
import { bucketForGroup, bucketForPath, evidenceUrl } from '@/lib/storage/evidence';
import type { ComponentProps } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { staffBookings } from '@/lib/supabase/staffBookings';
import type { PostgrestError } from '@supabase/supabase-js';
import PageContainer from '@/components/PageContainer';
import BackLink from '@/components/staff/BackLink';

import ReopenModal from './ReopenModal';
import PickupDataWarningModal from './PickupDataWarningModal';
import HandoverSafetyModal from './HandoverSafetyModal';
import ChecklistItem from './ChecklistItem';
import ChecklistHeader from './ChecklistHeader';
import ChecklistBanners from './ChecklistBanners';
import PhaseCard from './PhaseCard';
import VehicleDataBlock from './VehicleDataBlock';
import EvidenceBlock from './EvidenceBlock';
import PostCompletionActivityLog from './PostCompletionActivityLog';
import AuditChecklistBlock from './AuditChecklistBlock';
import EquipmentChecklistSection, { type EquipmentState } from './EquipmentChecklistSection';
import OfficeSectionCard from './OfficeSectionCard';
import HandoverFooter from './HandoverFooter';
import ChecklistSteps, { stepsFromMissing } from './ChecklistSteps';
import JobClaimNotice from './JobClaimNotice';
import LateHandoverBanner from './LateHandoverBanner';
import ExpressHandoverToggle from './ExpressHandoverToggle';
import type { HandoverCatchUp, HandoverExpress } from '@/lib/checklists/missedHandover';
import StandardChecklistSections from './StandardChecklistSections';
import ReopenHistorySection from './ReopenHistorySection';
import ReturnOfficeSectionCard from './ReturnOfficeSectionCard';
import ContractCard from '@/components/staff/contracts/ContractCard';
import GuestReportsPanel from '@/components/staff/GuestReportsPanel';
import SaveErrorNotice from './SaveErrorNotice';
import UnsavedChangesModal from './UnsavedChangesModal';

import { useChecklistUser } from './useChecklistUser';
import { useChecklistStatusSync } from './useChecklistStatusSync';
import { useChecklistFlags } from './useChecklistFlags';
import { useChecklistReopen } from './useChecklistReopen';
import { useHandoverCompletion } from './useHandoverCompletion';
import { useReturnCompletion, getReturnMissing } from './useReturnCompletion';
import { isLockError, parseSyncError, getPickupAuditDisplayLabel, getReturnAuditDisplayLabel } from './helpers';
import { saveChecklistSnapshot, loadChecklistSnapshot } from '@/lib/offline/checklist-cache';
import { runWrite, getUserIdOffline, isKnownOffline, flushScope, subscribeOutbox, pendingFor, type OutboxOp, type WriteError as OutboxWriteError } from '@/lib/offline/outbox';
import OfflineSyncBar from './OfflineSyncBar';
import { isHandoverStage, isHandoverOrReturn } from '@/lib/checklists/handoverStage';
import { noDepositNeeded } from '@/lib/checklists/freeStayDeposit';

import type {
  ActivityLogEntry,
  ChecklistInstanceType,
  ChecklistItemType,
  DbIssueSeverity,
  EvidencePhoto,
  HandoverField,
} from './types';
import { useConfirm } from "@/components/ui/useConfirm";

// ─── Save-reliability helpers ─────────────────────────────────────────────────

/** Key-order-independent JSON serialisation — jsonb reorders object keys on the way back. */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Compares one item field as the server would return it ('' and null notes are equivalent; timestamps by instant). */
function itemFieldEquals(key: string, a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === '' || v === undefined ? null : v);
  const x = norm(a);
  const y = norm(b);
  if (key === 'checked_at' && typeof x === 'string' && typeof y === 'string') return Date.parse(x) === Date.parse(y);
  return x === y;
}

/** An update that matched no rows (e.g. filtered by RLS) — treated as "not saved", never as success. */
function noRowsError(): PostgrestError {
  return { name: 'PostgrestError', message: 'No rows updated', code: 'no_rows_updated', details: '', hint: '' } as PostgrestError;
}

/** Normalises a thrown exception (e.g. network failure) into the same error shape as a Supabase error. */
function thrownError(e: unknown): PostgrestError {
  const message = e instanceof Error ? e.message : String(e);
  return { name: 'PostgrestError', message, code: 'client_exception', details: '', hint: '' } as PostgrestError;
}

const NOTE_SAVE_DEBOUNCE_MS = 800;

/**
 * After our own save is confirmed, a dirty value is released on the next server snapshot
 * once this long has passed, even if it doesn't match. Items have no updated_at, so this is
 * how another user's later change (e.g. an uncheck or note edit) eventually becomes visible.
 * Shorter than this risks a refresh that started before the save reverting it.
 */
const CONFIRMED_DIRTY_RELEASE_MS = 15_000;

type SaveState = 'saving' | 'error';

// ─── Main component ───────────────────────────────────────────────────────────

// Audit 2026-12-27: the km field saves on every keystroke; the van's odometer is written once per van,
// 1.2 s after typing stops, with the last value only (4, 45, 452 … never land out of order).

export default function ChecklistDetailClient({
  instance,
  items: initialItems,
  locale,
  lateHandover = false,
}: {
  instance: ChecklistInstanceType;
  items: ChecklistItemType[];
  locale: string;
  /** Missed handover being caught up (pickup day over): a reason is required to complete. */
  lateHandover?: boolean;
}) {
  const t = useTranslations('checklistDetail');
  const [confirmDialog, askConfirm] = useConfirm();
  const router = useRouter();
  const searchParams = useSearchParams();
  const from = searchParams.get('from');
  const listScope = searchParams.get('listScope') ?? 'all';
  const listStatus = searchParams.get('listStatus') ?? 'all';
  const focusItemId = searchParams.get('focusItem') ?? searchParams.get('itemId') ?? null;

  const supabase = createClient();
  // Writes go through the offline outbox: sent now, or kept on this device until the connection is back.
  const writeOffline = (op: OutboxOp) => runWrite(supabase, instance.id, op);
  // With no connection router.refresh() makes Next.js reload the page, which then can't open.
  const refreshIfOnline = () => { if (!isKnownOffline()) router.refresh(); };

  // ── Core state ───────────────────────────────────────────────────────────────
  const [localItems, setLocalItems] = useState(initialItems);
  const [localInstance, setLocalInstance] = useState(instance);
  // Driver eligibility (113): a failed driver without a manager's override blocks the handover.
  const [driversBlocked, setDriversBlocked] = useState(false);
  const [openNotesById, setOpenNotesById] = useState<Record<string, boolean>>({});
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  // Usability audit PR 3 (2026-12-31): finished sections fold on load; the return ends on a "clean the van next" screen;
  // contract and deposit ticks the app set itself carry a short note.
  const [returnDone, setReturnDone] = useState<{ cleaningHref: string | null } | null>(null);
  // Staff step plans (2027-01-01): a finished handover ends on a short "what happens next" screen too.
  const [handoverDone, setHandoverDone] = useState(false);
  const [autoTicked, setAutoTicked] = useState<{ office_contract_signed?: boolean; office_deposit_collected?: boolean }>({});
  const autoTickTriedRef = useRef<Set<string>>(new Set());
  const [isOffline, setIsOffline] = useState(false);

  // ── Vehicle / evidence state ─────────────────────────────────────────────────
  const [vehicleData, setVehicleData] = useState(() => {
    if (instance.checklist_type === 'return') {
      const rvd = (instance.bookings as any)?.staff_metadata?.return_vehicle_data;
      return { km: rvd?.km ?? '', fuel: rvd?.fuel ?? '', adblue: rvd?.adblue ?? '' };
    }
    if (isHandoverStage(instance.checklist_type)) {
      const hvd = (instance.bookings as any)?.staff_metadata?.handover_vehicle_data;
      return { km: hvd?.km ?? '', fuel: hvd?.fuel ?? '', adblue: hvd?.adblue ?? '' };
    }
    return { km: '', fuel: '', adblue: '' };
  });
  const [extrasChecked, setExtrasChecked] = useState<Record<string, boolean>>(() => {
    if (instance.checklist_type !== 'return') return {};
    const bk = instance.bookings as (typeof instance.bookings & { staff_metadata?: { extras_returned?: string[] } }) | null;
    const returnedIds: string[] = bk?.staff_metadata?.extras_returned ?? [];
    return Object.fromEntries(returnedIds.map((id) => [id, true]));
  });
  const [pickupExtrasChecked, setPickupExtrasChecked] = useState<Record<string, boolean>>(() => {
    if (!isHandoverStage(instance.checklist_type)) return {};
    const bk = instance.bookings as (typeof instance.bookings & { staff_metadata?: { handed_over_extras?: string[] } }) | null;
    const handedOverIds: string[] = bk?.staff_metadata?.handed_over_extras ?? [];
    return Object.fromEntries(handedOverIds.map((id) => [id, true]));
  });
  // Extras phase 5 (migration 117): the booking's equipment list, when it has saved extras.
  const [returnEquipment, setReturnEquipment] = useState<EquipmentState>(() => ({
    mode: instance.booking_id && instance.checklist_type === 'return' ? 'loading' : 'legacy', incomplete: 0,
  }));
  const pickupExtrasCheckedRef = useRef(pickupExtrasChecked);
  pickupExtrasCheckedRef.current = pickupExtrasChecked;
  const extrasCheckedRef = useRef(extrasChecked);
  extrasCheckedRef.current = extrasChecked;

  const [evidencePhotos, setEvidencePhotos] = useState<{ general: EvidencePhoto[]; damage: EvidencePhoto[]; id: EvidencePhoto[] }>({
    general: [],
    damage: [],
    id: [],
  });
  // Always-current ref used by the online-event retry handler (avoids stale closure)
  const evidencePhotosRef = useRef(evidencePhotos);
  evidencePhotosRef.current = evidencePhotos;

  // ── Post-completion supplementary evidence (append-only activity log) ────────
  const [activityLog, setActivityLog] = useState<ActivityLogEntry[]>([]);

  const isCaravan = (instance as any).vehicles?.vehicle_category === 'caravan';

  // ── Return km validation ──────────────────────────────────────────────────────
  const [returnKmError, setReturnKmError] = useState<string | null>(null);
  const pendingOdometerRef = useRef<number | null>(null);
  const lastSavedReturnKmRef = useRef<string>(
    instance.checklist_type === 'return'
      ? ((instance.bookings as any)?.staff_metadata?.return_vehicle_data?.km ?? '')
      : ''
  );

  // ── Handover validation UI state ─────────────────────────────────────────────
  const [handoverValidating, setHandoverValidating] = useState(false);
  const [lateReason, setLateReason] = useState<string>(
    () => ((instance.bookings as any)?.staff_metadata?.handover_catch_up as HandoverCatchUp | undefined)?.reason ?? ''
  );
  const [lateReasonMissing, setLateReasonMissing] = useState(false);
  const savedExpress = (instance.bookings as any)?.staff_metadata?.handover_express as HandoverExpress | undefined;
  const [expressMode, setExpressMode] = useState<boolean>(() => !!savedExpress);
  const [expressReason, setExpressReason] = useState<string>(() => savedExpress?.reason ?? '');
  const [expressReasonMissing, setExpressReasonMissing] = useState(false);
  const [validationHighlights, setValidationHighlights] = useState({
    missingAudit: false,
    missingVehicleData: false,
    missingPhotos: false,
    missingOffice: false,
    missingHandover: false,
  });

  // ── Modal state ──────────────────────────────────────────────────────────────
  const [pickupDataWarningModal, setPickupDataWarningModal] = useState<{
    missing: string[];
    onConfirm: () => Promise<void>;
  } | null>(null);

  const [handoverSafetyModal, setHandoverSafetyModal] = useState<{
    flaggedItems: ChecklistItemType[];
    triggerCheckedIds: string[];
    triggerCheckedAt: string;
    triggerCheckedBy: string;
  } | null>(null);
  const pendingCompletionRef = useRef<(() => Promise<void>) | null>(null);

  const hasFocusedRef = useRef(false);
  const localInstanceRef = useRef(localInstance);
  // Tracks the latest known staff_metadata for the booking (return checklists only).
  // Used as the merge base when writing return_vehicle_data or extras_returned so
  // neither writer clobbers the other's changes.
  const staffMetaRef = useRef<Record<string, unknown>>(
    isHandoverOrReturn(instance.checklist_type)
      ?((instance.bookings as any)?.staff_metadata ?? {})
      : {}
  );

  // Always-current view of localItems for code that runs after an await.
  const localItemsRef = useRef(localItems);
  localItemsRef.current = localItems;

  // ── Save reliability ─────────────────────────────────────────────────────────
  // Local edits the server hasn't confirmed yet. A dirty field is only released once
  // incoming server data matches it (or, for check state, is newer) — NOT when the
  // write resolves — so a refresh that started before the save can never revert it.
  // confirmedAt: per field, when our save of the CURRENT local value was confirmed by the server.
  const dirtyItemsRef = useRef<Map<string, {
    fields: Partial<ChecklistItemType>;
    at: number;
    confirmedAt: Partial<Record<string, number>>;
  }>>(new Map());
  const dirtyMetaRef = useRef<Record<string, unknown>>({});
  const dirtyMetaConfirmedAtRef = useRef<Record<string, number>>({});

  const markItemDirty = (itemId: string, fields: Partial<ChecklistItemType>) => {
    const prev = dirtyItemsRef.current.get(itemId);
    const confirmedAt = { ...(prev?.confirmedAt ?? {}) };
    for (const k of Object.keys(fields)) delete confirmedAt[k]; // a new edit is unconfirmed again
    dirtyItemsRef.current.set(itemId, { fields: { ...(prev?.fields ?? {}), ...fields }, at: Date.now(), confirmedAt });
  };
  /** Records that the server accepted these values — only for fields whose local value is still the one written. */
  const confirmItemFields = (itemIds: string[], written: Partial<ChecklistItemType>) => {
    const now = Date.now();
    for (const id of itemIds) {
      const entry = dirtyItemsRef.current.get(id);
      if (!entry) continue;
      for (const [k, v] of Object.entries(written)) {
        if (k in entry.fields && itemFieldEquals(k, (entry.fields as any)[k], v)) entry.confirmedAt[k] = now;
      }
    }
  };
  const clearItemDirty = (itemIds: string[], keys: (keyof ChecklistItemType)[]) => {
    for (const id of itemIds) {
      const entry = dirtyItemsRef.current.get(id);
      if (!entry) continue;
      for (const k of keys) { delete entry.fields[k]; delete entry.confirmedAt[k]; }
      if (Object.keys(entry.fields).length === 0) dirtyItemsRef.current.delete(id);
    }
  };
  /** Rolls back only the check state of the given items — never touches newer edits elsewhere (e.g. notes). */
  const revertChecked = (itemIds: string[], prevItems: ChecklistItemType[]) => {
    clearItemDirty(itemIds, ['checked', 'checked_at', 'checked_by']);
    setLocalItems((cur) =>
      cur.map((it) => {
        if (!itemIds.includes(it.id)) return it;
        const p = prevItems.find((x) => x.id === it.id);
        return p ? { ...it, checked: p.checked, checked_at: p.checked_at, checked_by: p.checked_by } : it;
      })
    );
  };

  // Per-key save status ("note:<itemId>", "meta:<staff_metadata key>") + retry callbacks.
  const [saveStatus, setSaveStatusState] = useState<Record<string, SaveState>>({});
  const saveStatusRef = useRef<Record<string, SaveState>>({});
  const saveRetryRef = useRef<Record<string, () => void>>({});
  const setSaveStatus = (key: string, state: SaveState | null, retry?: () => void) => {
    const next = { ...saveStatusRef.current };
    if (state) next[key] = state;
    else delete next[key];
    saveStatusRef.current = next;
    setSaveStatusState(next);
    if (retry) saveRetryRef.current[key] = retry;
    else if (!state) delete saveRetryRef.current[key];
  };
  const retryAllFailedSaves = () => {
    Object.entries(saveStatusRef.current)
      .filter(([, s]) => s === 'error')
      .forEach(([k]) => saveRetryRef.current[k]?.());
  };

  // ── bookings.staff_metadata: serialized, single-key read-then-write ─────────
  // Writes run one at a time; each replaces ONLY its own key in the database
  // (patch_booking_staff_meta, migration 149), so rapid local edits and other
  // devices' keys are never clobbered.
  const metaQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const metaPendingRef = useRef<Record<string, number>>({});

  const patchStaffMeta = (key: string, value: unknown): Promise<{ error: PostgrestError | null }> => {
    const bookingId = instance.booking_id;
    if (!bookingId) return Promise.resolve({ error: null });
    // Optimistic: callers that build on staffMetaRef (e.g. appending photos) see this immediately.
    staffMetaRef.current = { ...staffMetaRef.current, [key]: value };
    dirtyMetaRef.current[key] = value;
    delete dirtyMetaConfirmedAtRef.current[key]; // a new edit is unconfirmed again
    metaPendingRef.current[key] = (metaPendingRef.current[key] ?? 0) + 1;
    setSaveStatus(`meta:${key}`, 'saving');

    let written: unknown;
    let queued = false;
    const run = async (): Promise<{ error: PostgrestError | null }> => {
      try {
        // Newest local value for this key — coalesces rapid edits.
        const localValue = staffMetaRef.current[key];
        written = localValue;
        // Migration 149: the database merges this one key, so other keys are never overwritten.
        // No connection: kept on this device and sent later (lib/offline/outbox).
        const res = await writeOffline({ kind: 'rpc', fn: 'patch_booking_staff_meta', args: {
          p_booking_id: bookingId,
          p_key: key,
          p_value: localValue === undefined ? null : localValue,
        } });
        if (res.queued) { queued = true; return { error: null }; }
        const { data: updated } = res;
        const error = res.error as PostgrestError | null;
        if (error) return { error };
        if (!updated || typeof updated !== 'object') return { error: noRowsError() };
        const newMeta = updated as Record<string, unknown>;
        // Adopt other sessions' keys; keep local values for keys with unconfirmed edits.
        const keep = Object.fromEntries(Object.keys(dirtyMetaRef.current).map((k) => [k, staffMetaRef.current[k]]));
        staffMetaRef.current = { ...newMeta, ...keep };
        return { error: null };
      } catch (e) {
        return { error: thrownError(e) };
      }
    };

    const p = metaQueueRef.current.then(run, run).then((result) => {
      metaPendingRef.current[key] -= 1;
      if (result.error) {
        console.error('[checklist] staff_metadata save failed', { key, code: result.error?.code, message: result.error?.message });
        if (isLockError(result.error)) setLockNotice(lockMessageFromError(result.error));
        setSaveStatus(`meta:${key}`, 'error', () => { void patchStaffMeta(key, staffMetaRef.current[key]); });
      } else if (metaPendingRef.current[key] === 0) {
        setSaveStatus(`meta:${key}`, null);
        if (!queued && stableStringify(written) === stableStringify(dirtyMetaRef.current[key])) {
          dirtyMetaConfirmedAtRef.current[key] = Date.now();
        }
      }
      return result;
    });
    metaQueueRef.current = p;
    return p;
  };

  // ── Notes: debounced autosave, serialized per item ───────────────────────────
  const noteTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const noteChainRef = useRef<Record<string, Promise<void>>>({});
  const latestNotesRef = useRef<Record<string, string>>({});

  const saveNote = (itemId: string): Promise<void> => {
    const timer = noteTimersRef.current[itemId];
    if (timer) { clearTimeout(timer); delete noteTimersRef.current[itemId]; }
    const notes = latestNotesRef.current[itemId];
    if (notes === undefined) return noteChainRef.current[itemId] ?? Promise.resolve();
    setSaveStatus(`note:${itemId}`, 'saving');
    const run = async () => {
      let error: PostgrestError | null;
      let queued = false;
      try {
        const res = await writeOffline({ kind: 'update', table: 'checklist_instance_items', id: itemId, patch: { notes } });
        queued = res.queued;
        error = (res.error as PostgrestError | null) ?? (!queued && (!Array.isArray(res.data) || res.data.length === 0) ? noRowsError() : null);
      } catch (e) {
        error = thrownError(e);
      }
      if (error) {
        console.error('[checklist] note save failed', { itemId, code: error?.code, message: error?.message });
        if (isLockError(error)) setLockNotice(lockMessageFromError(error));
        setSaveStatus(`note:${itemId}`, 'error', () => { void saveNote(itemId); });
      } else if (latestNotesRef.current[itemId] === notes && !noteTimersRef.current[itemId]) {
        setSaveStatus(`note:${itemId}`, null);
        if (!queued) confirmItemFields([itemId], { notes });
      }
    };
    const p = (noteChainRef.current[itemId] ?? Promise.resolve()).then(run);
    noteChainRef.current[itemId] = p;
    return p;
  };

  /** Fires pending note debounces and waits for all queued writes. Returns false if any save is in error. */
  const flushPendingSaves = async (): Promise<boolean> => {
    Object.keys(noteTimersRef.current).forEach((id) => { void saveNote(id); });
    await Promise.all(Object.values(noteChainRef.current));
    let q: Promise<unknown>;
    do { q = metaQueueRef.current; await q; } while (q !== metaQueueRef.current);
    return !Object.values(saveStatusRef.current).includes('error');
  };

  // Don't drop the last few hundred ms of typing when navigating away.
  useEffect(() => () => {
    Object.keys(noteTimersRef.current).forEach((id) => { void saveNote(id); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { localInstanceRef.current = localInstance; }, [localInstance]);
  // Merge (not replace) server items: fields with local edits win until the server
  // matches, is newer, or our confirmed save is older than CONFIRMED_DIRTY_RELEASE_MS.
  useEffect(() => {
    const dirty = dirtyItemsRef.current;
    if (dirty.size === 0) { setLocalItems(initialItems); return; }
    const now = Date.now();
    const merged = initialItems.map((server) => {
      const entry = dirty.get(server.id);
      if (!entry) return server;
      const serverCheckedAt = server.checked_at ? Date.parse(server.checked_at) : 0;
      const serverIsNewerCheck = serverCheckedAt > entry.at;
      const remaining: Partial<ChecklistItemType> = {};
      for (const [k, v] of Object.entries(entry.fields)) {
        const isCheckField = k === 'checked' || k === 'checked_at' || k === 'checked_by';
        const confirmedAt = entry.confirmedAt[k];
        const released =
          itemFieldEquals(k, (server as any)[k], v) ||
          (isCheckField && serverIsNewerCheck) ||
          (confirmedAt !== undefined && now - confirmedAt >= CONFIRMED_DIRTY_RELEASE_MS);
        if (released) { delete entry.confirmedAt[k]; continue; }
        (remaining as any)[k] = v;
      }
      if (Object.keys(remaining).length === 0) { dirty.delete(server.id); return server; }
      entry.fields = remaining;
      return { ...server, ...remaining };
    });
    setLocalItems(merged);
  }, [initialItems]);
  useEffect(() => { setLocalInstance(instance); }, [instance]);

  // Persist a read cache for offline use — fire-and-forget, never blocks the UI
  useEffect(() => {
    saveChecklistSnapshot(instance, initialItems);
  }, [instance, initialItems]);

  // Load the post-completion activity log (append-only additions made after this
  // checklist was completed). Kept separate from the reopen-history fetch since it
  // survives across reopen/re-complete cycles as a durable audit trail.
  useEffect(() => {
    supabase
      .from('checklist_completion_activity')
      .select('*')
      .eq('checklist_instance_id', instance.id)
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        if (data) setActivityLog(data as ActivityLogEntry[]);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance.id]);

  // Offline fallback: if the SW served a stale shell and we have no live data, hydrate from IDB
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (navigator.onLine) return;
    loadChecklistSnapshot(instance.id).then((snapshot) => {
      if (!snapshot) return;
      setLocalInstance(snapshot.instance);
      setLocalItems(snapshot.items);
    });
  }, [instance.id]);

  useEffect(() => {
    setIsOffline(!navigator.onLine);
    const sync = () => setIsOffline(!navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  // ── Focus a specific item from the focusItem / itemId query param ────────────
  useEffect(() => {
    if (!focusItemId || hasFocusedRef.current || localItems.length === 0) return;
    hasFocusedRef.current = true;

    const item = localItems.find((it) => it.id === focusItemId);
    if (!item) return;

    // Ensure the section containing this item is expanded
    const sectionName = item.template.section?.trim() || t('sectionOther');
    setCollapsedSections((prev) => (prev[sectionName] ? { ...prev, [sectionName]: false } : prev));

    // Open notes so the issue description is immediately visible
    setOpenNotesById((prev) => ({ ...prev, [focusItemId]: true }));

    // If the item has a flag, open the flag detail panel too
    if (item.issue_flag) openFlagPanel(focusItemId);

    // Scroll into view after a short delay to let the section expand first
    setTimeout(() => {
      const el =
        document.getElementById(`check-${focusItemId}`) ??
        document.querySelector<HTMLElement>(`label[for="check-${focusItemId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 350);
  // openFlagPanel identity is stable; t and setters are stable — safe to omit from deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusItemId, localItems]);
  useEffect(() => {
    if (!isHandoverOrReturn(instance.checklist_type)) return;
    // Server meta, overlaid with keys whose local edits the server hasn't confirmed yet.
    // A dirty key is released (when no write is queued) once the server value matches, or
    // once our confirmed save is older than CONFIRMED_DIRTY_RELEASE_MS.
    const serverMeta = ((instance.bookings as any)?.staff_metadata ?? {}) as Record<string, unknown>;
    const metaNow = Date.now();
    for (const k of Object.keys(dirtyMetaRef.current)) {
      if (metaPendingRef.current[k]) continue;
      const confirmedAt = dirtyMetaConfirmedAtRef.current[k];
      if (
        stableStringify(serverMeta[k]) === stableStringify(dirtyMetaRef.current[k]) ||
        (confirmedAt !== undefined && metaNow - confirmedAt >= CONFIRMED_DIRTY_RELEASE_MS)
      ) {
        delete dirtyMetaRef.current[k];
        delete dirtyMetaConfirmedAtRef.current[k];
      }
    }
    const meta: any = { ...serverMeta };
    for (const k of Object.keys(dirtyMetaRef.current)) meta[k] = staffMetaRef.current[k];
    staffMetaRef.current = meta;

    // Accept both legacy plain-string paths and new { path, rotation } objects.
    type EvidenceEntry = string | { path: string; rotation?: number };
    const pathToStored = (entry: EvidenceEntry): EvidencePhoto => {
      const p = typeof entry === 'string' ? entry : entry.path;
      const rotation = typeof entry === 'string' ? 0 : (entry.rotation ?? 0);
      return { kind: 'stored', path: p, url: evidenceUrl(supabase, p), rotation };
    };

    if (isHandoverStage(instance.checklist_type)) {
      const handedOverIds: string[] = meta?.handed_over_extras ?? [];
      setPickupExtrasChecked(Object.fromEntries(handedOverIds.map((id: string) => [id, true])));
      const hvd = meta?.handover_vehicle_data;
      setVehicleData({ km: hvd?.km ?? '', fuel: hvd?.fuel ?? '', adblue: hvd?.adblue ?? '' });
      const hep = meta?.handover_evidence_photos as { general?: EvidenceEntry[]; damage?: EvidenceEntry[]; id?: EvidenceEntry[] } | undefined;
      setEvidencePhotos({
        general: (hep?.general ?? []).map(pathToStored),
        damage: (hep?.damage ?? []).map(pathToStored),
        id: (hep?.id ?? []).map(pathToStored),
      });
      return;
    }

    if (instance.checklist_type === 'return') {
      const rvd = meta?.return_vehicle_data;
      setVehicleData({ km: rvd?.km ?? '', fuel: rvd?.fuel ?? '', adblue: rvd?.adblue ?? '' });
      lastSavedReturnKmRef.current = rvd?.km ?? '';
      const returnedIds: string[] = meta?.extras_returned ?? [];
      setExtrasChecked(Object.fromEntries(returnedIds.map((id: string) => [id, true])));
      const rep = meta?.return_evidence_photos as { general?: EvidenceEntry[]; damage?: EvidenceEntry[] } | undefined;
      setEvidencePhotos({
        general: (rep?.general ?? []).map(pathToStored),
        damage: (rep?.damage ?? []).map(pathToStored),
        id: [],
      });
    }
  }, [instance]);

  // ── Derived flags ────────────────────────────────────────────────────────────
  const isChecklistLocked =
    !!instance.booking_id &&
    isHandoverOrReturn(instance.checklist_type) &&
    instance.bookings?.status === 'completed';
  // No connection does not lock the checklist: changes are kept on this device (lib/offline/outbox).
  const isReadOnly = isChecklistLocked || localInstance.status === 'completed';

  // Once completed, staff can still append new photos/notes — just not touch anything that
  // existed before completion. Blocked by the same booking-completed lock and offline as
  // everything else, since we can't safely queue an audited addition without connectivity.
  const canAddSupplementaryEvidence = localInstance.status === 'completed' && !isChecklistLocked && !isOffline;

  const isPickupOrHandover = isHandoverStage(instance.checklist_type);

  // ── Navigation ───────────────────────────────────────────────────────────────

  const navigateBack = useCallback(() => {
    if (from === 'today') {
      router.push(`/${locale}/staff/operations`);
    } else if (from === 'jobs') {
      router.push(`/${locale}/staff/availability`);
    } else if (from === 'booking' && instance.booking_id) {
      router.push(`/${locale}/staff/bookings/${instance.booking_id}`);
    } else if (from === 'vehicle' && instance.vehicle_id) {
      router.push(`/${locale}/staff/vehicles/${instance.vehicle_id}`);
    } else {
      router.push(`/${locale}/staff/checklists?scope=${listScope}&status=${listStatus}`);
    }
  }, [from, instance.booking_id, instance.vehicle_id, locale, listScope, listStatus, router]);

  const navigateAfterCompletion = useCallback(() => {
    if (from === 'booking' && instance.booking_id) {
      router.push(`/${locale}/staff/bookings/${instance.booking_id}`);
    } else if (from === 'vehicle' && instance.vehicle_id) {
      router.push(`/${locale}/staff/vehicles/${instance.vehicle_id}`);
    } else if (searchParams.has('listScope') || searchParams.has('listStatus')) {
      router.push(`/${locale}/staff/checklists`);
    } else if (instance.booking_id) {
      router.push(`/${locale}/staff/bookings/${instance.booking_id}`);
    } else {
      router.push(`/${locale}/staff/bookings`);
    }
  }, [from, locale, instance.booking_id, instance.vehicle_id, router, searchParams]);

  const handleBackClick = () => navigateBack();

  const handleGoToBooking = () => {
    if (instance.booking_id) router.push(`/${locale}/staff/bookings/${instance.booking_id}`);
  };

  // ── Missing pickup data check ─────────────────────────────────────────────────
  // Used by handleToggle, handleCompleteSection, and useHandoverCompletion.

  const getMissingPickupData = (): string[] => {
    if (isCaravan) return [];
    const missing: string[] = [];
    if (!vehicleData.km) missing.push('km');
    if (!vehicleData.fuel) missing.push('fuel');
    if (!vehicleData.adblue) missing.push('adblue');
    const totalPhotos = evidencePhotos.general.length + evidencePhotos.damage.length + evidencePhotos.id.length;
    if (totalPhotos === 0) missing.push('photos');
    return missing;
  };

  // ── Still missing (PR 3 finish bar) ──────────────────────────────────────────
  // Every thing the finish button checks, in page order. Each entry says where to scroll.
  // `what` names the thing for the steps bar and the "Next: …" label (staff step plans, 2027-01-01).
  type MissingEntry = { key: string; target: string; section?: string; what?: string };
  const getHandoverMissing = (): MissingEntry[] => {
    const out: MissingEntry[] = [];
    for (const f of getMissingPickupData()) {
      out.push(f === 'photos' ? { key: 'photos', target: '#cf-evidence', what: 'photos' } : { key: 'vehicle', target: '#cf-vehicle-data', what: 'vehicle' });
    }
    if (!expressMode) {
      for (const it of [...localItems].sort((a, b) => a.template.sort_order - b.template.sort_order)) {
        if (it.template.ui_section === 'checklist_actions' && !it.checked && getPickupAuditDisplayLabel(it.template.label) !== null) {
          out.push({ key: 'audit', target: `[data-testid="checklist-item-${it.id}"]`, section: it.template.section?.trim() || t('sectionOther'), what: 'audit' });
        }
      }
    }
    if (!localInstance.office_contract_signed) out.push({ key: 'office', target: '#cf-office', what: 'contract' });
    if (!localInstance.office_id_verified) out.push({ key: 'office', target: '#cf-office', what: 'id' });
    if (!localInstance.office_deposit_collected && !noDepositNeeded(localInstance.bookings)) out.push({ key: 'office', target: '#cf-office', what: 'deposit' });
    if (!localInstance.handover_documents_given) out.push({ key: 'handover', target: '#cf-office', what: 'documents' });
    if (!localInstance.handover_keys_given) out.push({ key: 'handover', target: '#cf-office', what: 'keys' });
    return out;
  };

  const getReturnMissingEntries = (): MissingEntry[] =>
    getReturnMissing({
      localItems,
      localInstance,
      equipment: returnEquipment,
      returnExtrasIds: ((instance.bookings as any)?.staff_metadata?.handed_over_extras ?? []) as string[],
      extrasChecked,
    }).map((m) => {
      if (m.key === 'audit') {
        const it = localItems.find((x) => x.id === m.itemId);
        return { key: 'audit', target: `[data-testid="checklist-item-${m.itemId}"]`, section: it?.template.section?.trim() || t('sectionOther'), what: 'audit' };
      }
      return { key: m.key, target: m.key === 'equipment' || m.key === 'extras' ? '#cf-return-checks' : '#cf-return-office', what: m.key };
    });

  // Scrolls to a missing thing (opening its folded section first) and outlines it for a moment.
  const jumpToMissing = (entry: MissingEntry | undefined) => {
    if (!entry) return;
    if (entry.section) setCollapsedSections((prev) => ({ ...prev, [entry.section!]: false }));
    window.setTimeout(() => {
      const el = document.querySelector(entry.target) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.setAttribute('data-cf-missing', 'true');
      window.setTimeout(() => el.removeAttribute('data-cf-missing'), 2500);
    }, 60);
  };

  // ── Handover complete — combined required-fields validation ──────────────────
  // Checks all 5 required sections at once. Vehicle data and photos are
  // blocking here, not a dismissible warning. If anything is missing, one
  // combined error is shown and we return early. Only after everything is
  // complete does the hook handle blocking-flag modals and the DB write.

  const handleHandoverCompleteValidated = async () => {
    setHandoverValidating(true);
    setHandoverBlockedError(null);

    // The same list the finish bar counts (PR 3): one rule set for both.
    const missingList = getHandoverMissing();
    const missingAudit = missingList.some((m) => m.key === 'audit');
    const missingVehicleData = missingList.some((m) => m.key === 'vehicle');
    const missingPhotos = missingList.some((m) => m.key === 'photos');
    const missingOffice = missingList.some((m) => m.key === 'office');
    const missingHandover = missingList.some((m) => m.key === 'handover');

    const missingLateReason = lateHandover && lateReason.trim() === '';
    setLateReasonMissing(missingLateReason);
    const missingExpressReason = expressMode && expressReason.trim() === '';
    setExpressReasonMissing(missingExpressReason);

    // Asked first (staff step plans, 2027-01-01): the reason sits at the top of the page.
    if (missingLateReason) {
      setTimeout(() => setHandoverValidating(false), 400);
      setHandoverBlockedError(t('lateHandoverReasonRequired'));
      return;
    }
    if (missingAudit || missingVehicleData || missingPhotos || missingOffice || missingHandover) {
      setValidationHighlights({ missingAudit, missingVehicleData, missingPhotos, missingOffice, missingHandover });
      setTimeout(() => setHandoverValidating(false), 400);
      setHandoverBlockedError(t('handoverErrorAllRequired'));
      jumpToMissing(missingList[0]);
      return;
    }
    if (missingExpressReason) {
      setTimeout(() => setHandoverValidating(false), 400);
      setHandoverBlockedError(t('expressHandoverReasonRequired'));
      return;
    }
    if (driversBlocked) {
      setTimeout(() => setHandoverValidating(false), 400);
      setHandoverBlockedError(t('handoverDriversBlocked'));
      return;
    }

    setValidationHighlights({ missingAudit: false, missingVehicleData: false, missingPhotos: false, missingOffice: false, missingHandover: false });

    // Missed handover: record why and by whom before completing (shown in history and the evidence PDF).
    if (lateHandover) {
      const catchUp: HandoverCatchUp = {
        reason: lateReason.trim(),
        recorded_at: new Date().toISOString(),
        recorded_by: userId ?? null,
        pickup_at: (instance.bookings as any)?.pickup_at ?? null,
      };
      const { error: catchUpError } = await patchStaffMeta('handover_catch_up', catchUp);
      if (catchUpError) {
        setHandoverValidating(false);
        setSyncError(parseSyncError(catchUpError, 'status_sync_failed'));
        return;
      }
    }

    // Express handover: record why and by whom (inspection rows stay unticked). Clear a
    // stale record if express was switched off again before completing.
    if (expressMode || savedExpress) {
      const express: HandoverExpress | null = expressMode
        ? { reason: expressReason.trim(), recorded_at: new Date().toISOString(), recorded_by: userId ?? null }
        : null;
      const { error: expressError } = await patchStaffMeta('handover_express', express);
      if (expressError) {
        setHandoverValidating(false);
        setSyncError(parseSyncError(expressError, 'status_sync_failed'));
        return;
      }
    }

    setHandoverValidating(false);
    await handleHandoverCompleteButton();
  };

  // ── Safety modal helpers ──────────────────────────────────────────────────────

  const showHandoverSafetyModal = (
    flaggedItems: ChecklistItemType[],
    onConfirm: () => Promise<void>,
    triggerCheckedIds: string[],
    triggerCheckedAt: string,
    triggerCheckedBy: string
  ) => {
    pendingCompletionRef.current = onConfirm;
    setHandoverSafetyModal({ flaggedItems, triggerCheckedIds, triggerCheckedAt, triggerCheckedBy });
  };

  // ── Hooks ────────────────────────────────────────────────────────────────────

  const { userId, companyId, initialsByUserId, fetchInitialsForUsers } = useChecklistUser({
    supabase,
    localItems,
  });

  useEffect(() => {
    const missing = [...new Set(activityLog.map((a) => a.created_by))].filter((id) => !(id in initialsByUserId));
    if (missing.length > 0) fetchInitialsForUsers(missing);
  }, [activityLog, initialsByUserId, fetchInitialsForUsers]);

  const {
    syncError,
    setSyncError,
    lockNotice,
    setLockNotice,
    syncInstanceStatus,
    lockMessageFromError,
  } = useChecklistStatusSync({
    supabase,
    instanceId: instance.id,
    localInstanceRef,
    setLocalItems,
    setLocalInstance,
    t,
  });

  const {
    openFlagPanelById,
    flagDraftById,
    resolvingFlagById,
    openFlagPanel,
    closeFlagPanel,
    handleFlagDraftChange,
    handleFlagAddPhotos,
    handleFlagRemovePhoto,
    handleSaveFlag,
    handleResolveFlag,
  } = useChecklistFlags({
    supabase,
    instanceId: instance.id,
    vehicleId: instance.vehicle_id,
    checklistType: instance.checklist_type,
    bookingId: instance.booking_id,
    localItems,
    setLocalItems,
    isChecklistLocked: isReadOnly,
    setSyncError,
    uploadFlagPhoto: (file: File) => uploadEvidencePhoto(file, 'flags'),
    t,
  });

  const {
    reopenModal,
    setReopenModal,
    reopenReason,
    setReopenReason,
    reopening,
    reopenHistory,
    expandedHistoryIds,
    handleReopenConfirm,
    toggleHistoryEntry,
  } = useChecklistReopen({
    supabase,
    instance,
    localInstance,
    localItems,
    userId,
    setSyncError,
    setLocalInstance,
    setLocalItems,
    fetchInitialsForUsers,
    initialsByUserId,
    patchStaffMeta,
  });

  const {
    handoverCompleting,
    handoverBlockedError,
    setHandoverBlockedError,
    handleHandoverCompleteButton,
  } = useHandoverCompletion({
    supabase,
    instance,
    localInstance,
    setLocalInstance,
    localItems,
    isChecklistLocked: isReadOnly,
    setSyncError,
    setLockNotice,
    lockMessageFromError,
    setPickupDataWarningModal,
    showHandoverSafetyModal,
    setHandoverSafetyModal,
    getMissingPickupData,
    navigateAfterCompletion: () => { void showHandoverDone(); },
    pickupExtrasCheckedRef,
    patchStaffMeta,
    skipAuditCheck: expressMode,
    t,
  });

  const {
    returnCompleting,
    returnBlockedError,
    setReturnBlockedError,
    handleReturnCompleteButton,
  } = useReturnCompletion({
    supabase,
    instance,
    localInstance,
    setLocalInstance,
    localItems,
    isChecklistLocked: isReadOnly,
    setSyncError,
    setLockNotice,
    lockMessageFromError,
    showReturnModal: (urgentItems, onConfirm) =>
      showHandoverSafetyModal(urgentItems, onConfirm, [], '', ''),
    // PR 3: a finished return shows "Van needs cleaning · Start cleaning" instead of leaving the page.
    navigateAfterCompletion: () => { void showReturnDone(); },
    returnExtrasIds: instance.checklist_type === 'return'
      ? (((instance.bookings as any)?.staff_metadata?.handed_over_extras ?? []) as string[])
      : [],
    extrasChecked,
    equipment: returnEquipment,
    patchStaffMeta,
    t,
  });

  // ── After a handover (staff step plans): "Handover finished · the van is on rent" ──
  const showHandoverDone = async () => {
    await logUnsavedCompletionIfNeeded();
    setHandoverDone(true);
    window.scrollTo({ top: 0 });
  };

  // The steps bar and the "Next: …" label read the same missing list as the finish button.
  const nextWhat = (m: MissingEntry | undefined, scope: 'handover' | 'return'): string | undefined =>
    m?.what ? t(`next.${scope}.${m.what}`) : undefined;

  // ── After a return (PR 3): find the booking's cleaning checklist for "Start cleaning" ──
  const showReturnDone = async () => {
    await logUnsavedCompletionIfNeeded();
    let cleaningHref: string | null = null;
    const companyIdOfBooking = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
    if (instance.booking_id && companyIdOfBooking) {
      const { data } = await supabase
        .from('checklist_instances')
        .select('id, status')
        .eq('booking_id', instance.booking_id)
        .eq('company_id', companyIdOfBooking)
        .eq('checklist_type', 'cleaning')
        .neq('status', 'completed')
        .order('created_at', { ascending: true })
        .limit(1);
      const row = (data ?? [])[0] as { id: string } | undefined;
      if (row) cleaningHref = `/${locale}/staff/checklists/${row.id}?from=booking`;
    }
    if (!cleaningHref && instance.vehicle_id) cleaningHref = `/${locale}/staff/vehicles/${instance.vehicle_id}`;
    setReturnDone({ cleaningHref });
    window.scrollTo({ top: 0 });
  };

  // ── Auto-tick (PR 3): "contract signed" from the signed contract, "deposit collected" from payments ──
  // Only on an open handover checklist, once per page visit, and never again after staff untick it
  // (remembered on this device). Goes through the offline outbox like a staff tick.
  const autoTickOff = (field: string) => `cf-autotick-off-${instance.id}-${field}`;
  const autoTick = async (field: 'office_contract_signed' | 'office_deposit_collected') => {
    if (!isPickupOrHandover || isReadOnly) return;
    if (localInstanceRef.current[field]) return;
    if (autoTickTriedRef.current.has(field)) return;
    try { if (window.localStorage.getItem(autoTickOff(field)) === '1') return; } catch { /* private mode */ }
    autoTickTriedRef.current.add(field);
    setLocalInstance((prev) => ({ ...prev, [field]: true }));
    const { error } = await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: { [field]: true } });
    if (error) {
      setLocalInstance((prev) => ({ ...prev, [field]: false }));
      return;
    }
    setAutoTicked((prev) => ({ ...prev, [field]: true }));
  };
  const autoTickRef = useRef(autoTick);
  useEffect(() => { autoTickRef.current = autoTick; });
  const onContractStatus = useCallback((status: 'none' | 'draft' | 'signed') => {
    if (status === 'signed') void autoTickRef.current('office_contract_signed');
  }, []);

  // A received deposit payment (booking_payments, 161) ticks "deposit collected". Payments are
  // managers only (247), so everyone asks booking_deposit_paid, which answers only yes or no.
  useEffect(() => {
    if (!isPickupOrHandover || isReadOnly || !instance.booking_id) return;
    if (noDepositNeeded(localInstanceRef.current.bookings) || localInstanceRef.current.office_deposit_collected) return;
    const companyIdOfBooking = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
    if (!companyIdOfBooking) return;
    let alive = true;
    void (async () => {
      const { data } = await supabase.rpc('booking_deposit_paid', { p_booking_id: instance.booking_id! });
      if (alive && data === true) void autoTickRef.current('office_deposit_collected');
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance.id, instance.booking_id, isReadOnly]);

  // ── Page-load safety: sync instance status if items are already all-checked but status isn't completed (or vice versa) ──
  // Handover-stage checklists ('handover' / 'pickup') are completed via an explicit button, not
  // by all items being checked. vehicle_data and office items always have checked=false, so
  // allChecked is permanently false for a completed handover — running this sync would
  // downgrade status back to in_progress.
  useEffect(() => {
    if (isHandoverStage(instance.checklist_type)) return;
    if (isReadOnly) return;
    if (initialItems.length === 0) return;
    const allChecked = initialItems.every((it) => it.checked);
    const alreadyComplete = instance.status === 'completed';
    if (allChecked === alreadyComplete) return;
    getUserIdOffline(supabase).then((uid) => {
      if (!uid) return;
      syncInstanceStatus(initialItems, uid, initialItems, instance);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Safety modal handlers ─────────────────────────────────────────────────────

  const handleSafetyConfirm = async () => {
    const flaggedItems = handoverSafetyModal?.flaggedItems ?? [];
    setHandoverSafetyModal(null);

    // Clear the blocking gate for all checklist types. For return checklists this is required
    // because the DB rejects status:'completed' while issue_blocking=true rows exist.
    // Only issue_blocking is cleared — issue notes, severity, title, and description are preserved.
    const blockingIds = flaggedItems
      .filter((it) => it.issue_blocking === true)
      .map((it) => it.id);

    if (blockingIds.length > 0) {
      setLocalItems((prev) =>
        prev.map((it) => blockingIds.includes(it.id) ? { ...it, issue_blocking: false } : it)
      );
      const { error } = await supabase
        .from('checklist_instance_items')
        .update({ issue_blocking: false })
        .in('id', blockingIds);

      if (error) {
        setLocalItems((prev) =>
          prev.map((it) => blockingIds.includes(it.id) ? { ...it, issue_blocking: true } : it)
        );
        setSyncError(parseSyncError(error, 'item_update_failed'));
        return;
      }
    }

    const fn = pendingCompletionRef.current;
    pendingCompletionRef.current = null;
    if (fn) await fn();
  };

  const handleSafetyCancel = () => {
    setHandoverSafetyModal(null);
    pendingCompletionRef.current = null;
    abandonPendingToggle();
  };

  const handleSafetyMarkUrgent = async () => {
    pendingToggleRevertRef.current = null; // this path persists the trigger items itself
    const modal = handoverSafetyModal;
    const attentionItems = (modal?.flaggedItems ?? []).filter((it) => it.issue_blocking !== true);
    const attentionIds = attentionItems.map((it) => it.id);
    const triggerCheckedIds = modal?.triggerCheckedIds ?? [];
    const triggerCheckedAt = modal?.triggerCheckedAt ?? '';
    const triggerCheckedBy = modal?.triggerCheckedBy ?? '';

    setHandoverSafetyModal(null);
    pendingCompletionRef.current = null;

    if (attentionIds.length === 0) return;

    setLocalItems((prev) =>
      prev.map((it) => {
        if (attentionIds.includes(it.id)) {
          return {
            ...it,
            issue_severity: 'high' as DbIssueSeverity,
            issue_blocking: true,
            checked: false,
            checked_at: null,
            checked_by: null,
          };
        }
        if (triggerCheckedIds.includes(it.id)) {
          return { ...it, checked: true, checked_at: triggerCheckedAt, checked_by: triggerCheckedBy };
        }
        return it;
      })
    );

    const { error: urgentError } = await supabase
      .from('checklist_instance_items')
      .update({ issue_severity: 'high', issue_blocking: true, checked: false, checked_at: null, checked_by: null })
      .in('id', attentionIds);

    if (urgentError) {
      setLocalItems((prev) =>
        prev.map((it) => {
          const original = attentionItems.find((orig) => orig.id === it.id);
          return original
            ? {
                ...it,
                issue_severity: original.issue_severity,
                issue_blocking: original.issue_blocking,
                checked: original.checked,
                checked_at: original.checked_at,
                checked_by: original.checked_by,
              }
            : it;
        })
      );
      setSyncError(parseSyncError(urgentError, 'item_update_failed'));
      return;
    }

    const finalTriggerIds = triggerCheckedIds.filter((id) => !attentionIds.includes(id));
    if (finalTriggerIds.length > 0 && triggerCheckedBy) {
      const { error: triggerError } = await supabase
        .from('checklist_instance_items')
        .update({ checked: true, checked_at: triggerCheckedAt, checked_by: triggerCheckedBy })
        .in('id', finalTriggerIds);

      if (triggerError) {
        setSyncError(parseSyncError(triggerError, 'item_update_failed'));
      }
    }
  };

  // ── Office field toggle ───────────────────────────────────────────────────────

  const handleOfficeFieldToggle = async (field: HandoverField) => {
    if (isReadOnly) return;
    const current = !!(localInstance as any)[field];
    const newValue = !current;
    // Staff untick what the app ticked (PR 3): don't tick it again on this device.
    if (current && (field === 'office_contract_signed' || field === 'office_deposit_collected')) {
      try { window.localStorage.setItem(autoTickOff(field), '1'); } catch { /* private mode */ }
      setAutoTicked((prev) => ({ ...prev, [field]: false }));
    }
    setLocalInstance((prev) => ({ ...prev, [field]: newValue }));
    const { error } = await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: { [field]: newValue } });
    if (error) {
      setLocalInstance((prev) => ({ ...prev, [field]: current }));
      setSyncError(parseSyncError(error, 'status_sync_failed'));
      return;
    }
    // If checking a field while status is still pending, promote to in_progress
    const isPending = localInstance.status === 'pending' || localInstance.status === 'not_started';
    if (newValue && isPending) {
      const now = new Date().toISOString();
      const userId = await getUserIdOffline(supabase);
      const statusUpdate = {
        status: 'in_progress',
        started_at: localInstance.started_at ?? now,
        started_by: localInstance.started_by ?? userId,
      };
      setLocalInstance((prev) => ({ ...prev, ...statusUpdate }));
      await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: statusUpdate });
    }
  };

  // ── Return field toggle / deposit status ─────────────────────────────────────

  type ReturnBooleanField = 'return_keys_received' | 'return_documents_received' | 'return_contract_closed';

  const handleReturnFieldToggle = async (field: ReturnBooleanField) => {
    if (isReadOnly) return;
    const current = !!(localInstance as any)[field];
    const newValue = !current;
    setLocalInstance((prev) => ({ ...prev, [field]: newValue }));
    const { error } = await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: { [field]: newValue } });
    if (error) {
      setLocalInstance((prev) => ({ ...prev, [field]: current }));
      setSyncError(parseSyncError(error, 'status_sync_failed'));
      return;
    }
    const isPending = localInstance.status === 'pending' || localInstance.status === 'not_started';
    if (newValue && isPending) {
      const now = new Date().toISOString();
      const userId = await getUserIdOffline(supabase);
      const statusUpdate = {
        status: 'in_progress',
        started_at: localInstance.started_at ?? now,
        started_by: localInstance.started_by ?? userId,
      };
      setLocalInstance((prev) => ({ ...prev, ...statusUpdate }));
      await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: statusUpdate });
    }
  };

  const handleReturnDepositStatus = async (value: string) => {
    if (isReadOnly) return;
    const prev = localInstance.return_deposit_status;
    setLocalInstance((prev) => ({ ...prev, return_deposit_status: value }));
    const { error } = await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: { return_deposit_status: value } });
    if (error) {
      setLocalInstance((p) => ({ ...p, return_deposit_status: prev }));
      setSyncError(parseSyncError(error, 'status_sync_failed'));
      return;
    }
    const isPending = localInstance.status === 'pending' || localInstance.status === 'not_started';
    if (isPending) {
      const now = new Date().toISOString();
      const userId = await getUserIdOffline(supabase);
      const statusUpdate = {
        status: 'in_progress',
        started_at: localInstance.started_at ?? now,
        started_by: localInstance.started_by ?? userId,
      };
      setLocalInstance((p) => ({ ...p, ...statusUpdate }));
      await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: statusUpdate });
    }
  };

  // ── Return: promote to in_progress ───────────────────────────────────────────
  // Promotes the checklist status from pending/not_started → in_progress when
  // any meaningful return data is entered (vehicle intake, evidence, extras,
  // flags). Called explicitly from the return-only handlers below.

  const promoteReturnToInProgress = async () => {
    if (instance.checklist_type !== 'return') return;
    if (isReadOnly) return;
    const isPending = localInstance.status === 'pending' || localInstance.status === 'not_started';
    if (!isPending) return;
    const now = new Date().toISOString();
    const userId = await getUserIdOffline(supabase);
    const statusUpdate = {
      status: 'in_progress',
      started_at: localInstance.started_at ?? now,
      started_by: localInstance.started_by ?? userId,
    };
    setLocalInstance((prev) => ({ ...prev, ...statusUpdate }));
    await writeOffline({ kind: 'update', table: 'checklist_instances', id: instance.id, patch: statusUpdate });
  };

  // 238: the van's odometer is written when the km field is left (or before completion), not
  // while typing: only a higher reading, to the booking's CURRENT van, in the booking's company.
  // (A pause while typing "6" of 61300, or a page loaded before a van swap, lowered it before.)
  const queueOdometer = (_vehicleId: string, km: number) => {
    pendingOdometerRef.current = km;
  };
  const flushOdometer = async () => {
    const km = pendingOdometerRef.current;
    if (km == null || !Number.isFinite(km) || km < 0) return;
    pendingOdometerRef.current = null;
    const companyId = (instance.bookings as { company_id?: string } | null)?.company_id ?? null;
    let vehicleId: string | null = localInstanceRef.current.vehicle_id ?? instance.vehicle_id ?? instance.bookings?.vehicle_id ?? null;
    if (instance.booking_id) {
      let bq = staffBookings(supabase).select('vehicle_id').eq('id', instance.booking_id);
      if (companyId) bq = bq.eq('company_id', companyId);
      const { data: b } = await bq.maybeSingle();
      vehicleId = (b as { vehicle_id?: string | null } | null)?.vehicle_id ?? vehicleId;
    }
    if (!vehicleId) return;
    let uq = supabase.from('vehicles').update({ latest_odometer: km }).eq('id', vehicleId)
      .or(`latest_odometer.is.null,latest_odometer.lt.${Math.floor(km)}`);
    if (companyId) uq = uq.eq('company_id', companyId);
    const { error } = await uq;
    if (error) console.error('odometer update failed', { code: error.code, message: error.message });
  };

  // ── Return: save vehicle intake field into bookings.staff_metadata.return_vehicle_data ──
  const saveReturnVehicleField = async (field: 'km' | 'fuel' | 'adblue', value: string) => {
    if (instance.checklist_type !== 'return') return;
    if (!instance.booking_id) return;
    const currentRvd = (staffMetaRef.current as any)?.return_vehicle_data ?? {};
    const newRvd = { ...currentRvd, [field]: value || null };
    await patchStaffMeta('return_vehicle_data', newRvd);
    const returnVehicleId = localInstance.vehicle_id ?? instance.vehicle_id ?? instance.bookings?.vehicle_id;
    console.log('[saveReturnVehicleField] debug', { field, returnVehicleId });
    if (field === 'km' && value && returnVehicleId) {
      const kmNum = parseInt(value, 10);
      if (!isNaN(kmNum)) {
        queueOdometer(returnVehicleId, kmNum);
      }
    }
  };

  type EvidencePhotoEntry = { path: string; rotation: number };
  const toEntry = (e: unknown): EvidencePhotoEntry =>
    typeof e === 'string'
      ? { path: e, rotation: 0 }
      : { path: (e as any).path, rotation: (e as any).rotation ?? 0 };
  const normalizeHep = (raw: any) => ({
    general: ((raw?.general ?? []) as unknown[]).map(toEntry),
    damage:  ((raw?.damage  ?? []) as unknown[]).map(toEntry),
    id:      ((raw?.id      ?? []) as unknown[]).map(toEntry),
  });
  const normalizeRep = (raw: any) => ({
    general: ((raw?.general ?? []) as unknown[]).map(toEntry),
    damage:  ((raw?.damage  ?? []) as unknown[]).map(toEntry),
  });

  // ── Return: save evidence photos into bookings.staff_metadata.return_evidence_photos ──
  const saveReturnEvidencePhotos = async (rep: { general: EvidencePhotoEntry[]; damage: EvidencePhotoEntry[] }) => {
    if (!instance.booking_id) return;
    await patchStaffMeta('return_evidence_photos', rep);
  };

  // ── Handover: save vehicle data into bookings.staff_metadata.handover_vehicle_data ──
  const saveHandoverVehicleField = async (field: 'km' | 'fuel' | 'adblue', value: string) => {
    if (!isHandoverStage(instance.checklist_type)) return;
    if (!instance.booking_id) return;
    const currentHvd = (staffMetaRef.current as any)?.handover_vehicle_data ?? {};
    const newHvd = { ...currentHvd, [field]: value || null };
    await patchStaffMeta('handover_vehicle_data', newHvd);
    const handoverVehicleId = localInstance.vehicle_id ?? instance.vehicle_id ?? instance.bookings?.vehicle_id;
    if (field === 'km' && value && handoverVehicleId) {
      const kmNum = parseInt(value, 10);
      if (!isNaN(kmNum)) {
        queueOdometer(handoverVehicleId, kmNum);
      }
    }
  };

  // ── Handover: save evidence photos into bookings.staff_metadata.handover_evidence_photos ──
  const saveHandoverEvidencePhotos = async (rep: { general: EvidencePhotoEntry[]; damage: EvidencePhotoEntry[]; id: EvidencePhotoEntry[] }) => {
    if (!instance.booking_id) return;
    await patchStaffMeta('handover_evidence_photos', rep);
  };

  // ── Post-completion supplementary evidence — append-only, never touches original evidence ──
  const addSupplementaryNote = async (itemId: string | null, text: string) => {
    if (!userId || !companyId) return;
    const { data, error } = await supabase
      .from('checklist_completion_activity')
      .insert({
        checklist_instance_id: instance.id,
        item_id: itemId,
        company_id: companyId,
        kind: 'note',
        note_text: text,
        created_by: userId,
      })
      .select('*')
      .single();
    if (error) { setSyncError(parseSyncError(error, 'item_update_failed')); return; }
    if (data) setActivityLog((prev) => [...prev, data as ActivityLogEntry]);
  };

  const addSupplementaryPhotos = async (group: 'general' | 'damage' | 'id', paths: string[]) => {
    if (!userId || !companyId || paths.length === 0) return;
    const { data, error } = await supabase
      .from('checklist_completion_activity')
      .insert(
        paths.map((path) => ({
          checklist_instance_id: instance.id,
          item_id: null,
          company_id: companyId,
          kind: 'photo' as const,
          photo_path: path,
          photo_group: group,
          created_by: userId,
        }))
      )
      .select('*');
    if (error) { setSyncError(parseSyncError(error, 'item_update_failed')); return; }
    if (data) setActivityLog((prev) => [...prev, ...(data as ActivityLogEntry[])]);
  };

  // ── Compress an image file before upload (canvas-based, JPEG, max 1800px) ──────
  const compressImage = (file: File): Promise<File> =>
    new Promise((resolve) => {
      const MAX_DIM = 1800;
      const QUALITY = 0.82;
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        let { width, height } = img;
        if (width <= MAX_DIM && height <= MAX_DIM) {
          resolve(file);
          return;
        }
        if (width > height) {
          height = Math.round((height / width) * MAX_DIM);
          width = MAX_DIM;
        } else {
          width = Math.round((width / height) * MAX_DIM);
          height = MAX_DIM;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')!.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (!blob) { resolve(file); return; }
            resolve(new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' }));
          },
          'image/jpeg',
          QUALITY,
        );
      };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); resolve(file); };
      img.src = objectUrl;
    });

  // ── Upload a single evidence photo to Supabase Storage ────────────────────────
  // Path shape: {company_id}/{booking_id}_{customer_surname}/{checklist_type}/{group}/{timestamp}_{random}.jpg
  // booking_id (UUID) is used here so that any photos.rental_id trigger always receives the real bookings.id.
  const uploadEvidencePhoto = async (
    file: File,
    group: 'general' | 'damage' | 'id' | 'flags',
  ): Promise<{ path: string; url: string }> => {
    const compressed = await compressImage(file).catch(() => file);
    const companyId = (instance.bookings as any)?.company_id;
    const bookingId = instance.booking_id;
    if (!companyId) throw new Error('uploadEvidencePhoto: company_id is missing from booking');
    if (!bookingId) throw new Error('uploadEvidencePhoto: booking_id is missing from checklist instance');
    const customerSurname = instance.bookings?.customer_name
      ? (instance.bookings.customer_name.trim().split(/\s+/).pop() ?? '')
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '')
      : '';
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const path = `${companyId}/${bookingId}_${customerSurname}/${instance.checklist_type}/${group}/${unique}.jpg`;
    // ID document photos go to the private bucket (migration 104).
    // No connection: the photo is kept on this device and uploaded later; it shows from the device meanwhile.
    const { error } = await writeOffline({ kind: 'upload', bucket: bucketForGroup(group), path, blob: compressed, contentType: 'image/jpeg' });
    if (error) {
      console.error('uploadEvidencePhoto: storage upload failed', { group, error: { message: error?.message } });
      setSyncError(parseSyncError(error, 'item_update_failed'));
      throw error;
    }
    return { path, url: evidenceUrl(supabase, path) };
  };

  // ── Retry a single failed evidence photo upload ───────────────────────────────
  const retryEvidencePhoto = async (group: 'general' | 'damage' | 'id', file: File) => {
    setEvidencePhotos((prev) => ({
      ...prev,
      [group]: prev[group].map((p) =>
        p.kind === 'failed' && p.file === file ? { kind: 'new' as const, file } : p
      ),
    }));
    try {
      const result = await uploadEvidencePhoto(file, group);
      setEvidencePhotos((prev) => ({
        ...prev,
        [group]: prev[group].map((p) =>
          p.kind === 'new' && p.file === file
            ? { kind: 'stored' as const, path: result.path, url: result.url, rotation: 0 }
            : p
        ),
      }));
      if (isHandoverStage(instance.checklist_type)) {
        const norm = normalizeHep((staffMetaRef.current as any)?.handover_evidence_photos);
        const newRep = { ...norm, [group]: [...norm[group as keyof typeof norm], { path: result.path, rotation: 0 }] };
        await saveHandoverEvidencePhotos(newRep);
      } else if (instance.checklist_type === 'return') {
        const norm = normalizeRep((staffMetaRef.current as any)?.return_evidence_photos);
        const newRep = { ...norm, [group]: [...norm[group as keyof typeof norm], { path: result.path, rotation: 0 }] };
        await saveReturnEvidencePhotos(newRep);
      }
    } catch {
      setEvidencePhotos((prev) => ({
        ...prev,
        [group]: prev[group].map((p) =>
          p.kind === 'new' && p.file === file ? { kind: 'failed' as const, file } : p
        ),
      }));
    }
  };

  // Auto-retry all failed evidence photos when the browser comes back online
  useEffect(() => {
    const handleOnline = () => {
      const current = evidencePhotosRef.current;
      for (const group of ['general', 'damage', 'id'] as const) {
        current[group].forEach((p) => {
          if (p.kind === 'failed') retryEvidencePhoto(group, p.file);
        });
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Item toggle ───────────────────────────────────────────────────────────────

  const handleToggle = async (itemId: string, currentChecked: boolean) => {
    if (isReadOnly) return;
    // Capture rollback targets synchronously before any async gap.
    const prevItems = localItems;
    const prevInstance = localInstance;
    const newChecked = !currentChecked;
    const now = new Date().toISOString();

    // Optimistic flip fires synchronously so the controlled checkbox doesn't
    // flicker unchecked while auth.getUser() is in-flight. checked_by is null
    // until auth resolves; doToggleWrites overwrites it with the real user.id.
    // Functional update touching only this item, so concurrent edits to other items survive.
    markItemDirty(itemId, { checked: newChecked, checked_at: newChecked ? now : null });
    setLocalItems((cur) =>
      cur.map((it) =>
        it.id === itemId
          ? { ...it, checked: newChecked, checked_at: newChecked ? now : null, checked_by: null }
          : it
      )
    );

    const uid = await getUserIdOffline(supabase);
    const user = uid ? { id: uid } : null;
    if (!user) {
      revertChecked([itemId], prevItems);
      return;
    }

    const nextItems = prevItems.map((it) =>
      it.id === itemId
        ? { ...it, checked: newChecked, checked_at: newChecked ? now : null, checked_by: newChecked ? user.id : null }
        : it
    );

    // No auto-complete from ticking: handover-stage ('handover' / 'pickup') and return
    // checklists complete only via their explicit buttons (computeInstanceUpdate enforces it).
    await doToggleWrites(itemId, newChecked, now, user.id, nextItems, prevItems, prevInstance, currentChecked);
  };

  const doToggleWrites = async (
    itemId: string,
    newChecked: boolean,
    now: string,
    uid: string,
    nextItems: ChecklistItemType[],
    prevItems: ChecklistItemType[],
    prevInstance: ChecklistInstanceType,
    currentChecked: boolean
  ) => {
    pendingToggleRevertRef.current = null; // the write is going ahead
    const checkPatch = { checked: newChecked, checked_at: newChecked ? now : null, checked_by: newChecked ? uid : null };
    markItemDirty(itemId, checkPatch);
    setLocalItems((cur) => cur.map((it) => (it.id === itemId ? { ...it, ...checkPatch } : it)));
    const itemRes = await writeOffline({ kind: 'update', table: 'checklist_instance_items', id: itemId, patch: checkPatch });
    const itemError = itemRes.error;
    if (!itemError && !itemRes.queued) confirmItemFields([itemId], checkPatch);

    if (itemError) {
      revertChecked([itemId], prevItems);
      setLocalInstance(prevInstance);
      if (isLockError(itemError)) {
        setSyncError(null);
        setLockNotice(lockMessageFromError(itemError));
      } else {
        setLockNotice(null);
        setSyncError(parseSyncError(itemError, 'item_update_failed'));
      }
      return;
    }

    try {
      // Compute status from the latest local state (other items may have been ticked
      // while this write was in flight), not the snapshot captured at click time.
      const latestItems = localItemsRef.current.map((it) => (it.id === itemId ? { ...it, ...checkPatch } : it));
      const result = await syncInstanceStatus(latestItems, uid, prevItems, prevInstance);
      if ('locked' in result) {
        clearItemDirty([itemId], ['checked', 'checked_at', 'checked_by']);
        const prevItem = prevItems.find((it) => it.id === itemId);
        await supabase.from('checklist_instance_items')
          .update({
            checked: prevItem ? prevItem.checked : currentChecked,
            checked_at: prevItem ? prevItem.checked_at : null,
            checked_by: prevItem ? prevItem.checked_by : null,
          })
          .eq('id', itemId);
        return;
      }
      refreshIfOnline();
    } catch {
      // Roll back only what this action changed — initialItems may be older than other local edits.
      revertChecked([itemId], prevItems);
      setLocalInstance(prevInstance);
      refreshIfOnline();
    }
  };

  // ── Section complete ──────────────────────────────────────────────────────────

  const handleCompleteSection = async (sectionName: string, sectionItems: ChecklistItemType[]) => {
    if (isReadOnly) return;
    const uncheckedItems = sectionItems.filter((it) => !it.checked);
    if (uncheckedItems.length === 0) return;

    const confirmed = await askConfirm(t('completeSectionConfirm', { section: sectionName }));
    if (!confirmed) return;

    const uid = await getUserIdOffline(supabase);
    const user = uid ? { id: uid } : null;
    if (!user) return;

    const now = new Date().toISOString();
    const uncheckedIds = uncheckedItems.map((it) => it.id);
    const prevItems = localItems;
    const prevInstance = localInstance;
    const nextItems = localItems.map((it) =>
      uncheckedIds.includes(it.id) ? { ...it, checked: true, checked_at: now, checked_by: user.id } : it
    );

    // No auto-complete here either — see handleToggle.
    await doCompleteSectionWrites(user.id, now, uncheckedIds, nextItems, prevItems, prevInstance);
    // A finished section folds to one green line (PR 3); a tap opens it again.
    setCollapsedSections((prev) => ({ ...prev, [sectionName]: true }));
  };

  const doCompleteSectionWrites = async (
    uid: string,
    now: string,
    uncheckedIds: string[],
    nextItems: ChecklistItemType[],
    prevItems: ChecklistItemType[],
    prevInstance: ChecklistInstanceType
  ) => {
    const checkPatch = { checked: true, checked_at: now, checked_by: uid };
    uncheckedIds.forEach((id) => markItemDirty(id, checkPatch));
    setLocalItems((cur) => cur.map((it) => (uncheckedIds.includes(it.id) ? { ...it, ...checkPatch } : it)));
    let itemError: OutboxWriteError | null = null;
    let anyQueued = false;
    for (const id of uncheckedIds) {
      const res = await writeOffline({ kind: 'update', table: 'checklist_instance_items', id, patch: checkPatch });
      if (res.queued) anyQueued = true;
      if (res.error) { itemError = res.error; break; }
    }
    if (!itemError && !anyQueued) confirmItemFields(uncheckedIds, checkPatch);

    if (itemError) {
      revertChecked(uncheckedIds, prevItems);
      setLocalInstance(prevInstance);
      if (isLockError(itemError)) {
        setSyncError(null);
        setLockNotice(lockMessageFromError(itemError));
      } else {
        setLockNotice(null);
        setSyncError(parseSyncError(itemError, 'item_update_failed'));
      }
      return;
    }

    try {
      const latestItems = localItemsRef.current.map((it) => (uncheckedIds.includes(it.id) ? { ...it, ...checkPatch } : it));
      const result = await syncInstanceStatus(latestItems, uid, prevItems, prevInstance);
      if ('locked' in result) {
        clearItemDirty(uncheckedIds, ['checked', 'checked_at', 'checked_by']);
        await Promise.all(
          uncheckedIds.map((id) => {
            const prevItem = prevItems.find((it) => it.id === id);
            return supabase.from('checklist_instance_items').update({
              checked: prevItem ? prevItem.checked : false,
              checked_at: prevItem ? prevItem.checked_at : null,
              checked_by: prevItem ? prevItem.checked_by : null,
            }).eq('id', id);
          })
        );
        return;
      }
      refreshIfOnline();
    } catch {
      revertChecked(uncheckedIds, prevItems);
      setLocalInstance(prevInstance);
      refreshIfOnline();
    }
  };

  // ── Notes / section collapse ──────────────────────────────────────────────────

  // Notes autosave while typing (debounced) and flush immediately on blur. The item
  // stays dirty until the server echoes the text back, so a refresh can't wipe it.
  const handleNotesChange = (itemId: string, notes: string) => {
    if (isReadOnly) return;
    latestNotesRef.current[itemId] = notes;
    markItemDirty(itemId, { notes });
    setLocalItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, notes } : it)));
    const timer = noteTimersRef.current[itemId];
    if (timer) clearTimeout(timer);
    noteTimersRef.current[itemId] = setTimeout(() => { void saveNote(itemId); }, NOTE_SAVE_DEBOUNCE_MS);
  };

  const handleNotesBlur = (itemId: string) => {
    if (isReadOnly) return;
    // Only write if there's an unsaved change (pending debounce or a failed save).
    if (!noteTimersRef.current[itemId] && saveStatusRef.current[`note:${itemId}`] !== 'error') return;
    void saveNote(itemId);
  };

  // ── Completion guard: flush autosaves before the 080 lock can reject them ────
  const [unsavedWarning, setUnsavedWarning] = useState<{ proceed: () => Promise<void> } | null>(null);
  const [unsavedRetrying, setUnsavedRetrying] = useState(false);
  // Set by "Complete anyway"; consumed by logUnsavedCompletionIfNeeded once completion succeeds.
  const completedWithUnsavedRef = useRef(false);
  // Undo for a pickup tick that is shown optimistically but held back behind a modal.
  const pendingToggleRevertRef = useRef<(() => void) | null>(null);

  const abandonPendingToggle = () => {
    const revert = pendingToggleRevertRef.current;
    pendingToggleRevertRef.current = null;
    revert?.();
  };

  // Completing waits until every change kept on this device has been sent, so the server
  // checks the full checklist. It then finishes by itself if the page is still open.
  const [offlineHold, setOfflineHold] = useState<{ proceed: () => Promise<void> } | null>(null);
  useEffect(() => {
    if (!offlineHold) return;
    let fired = false;
    const check = () => {
      if (fired || pendingFor(instance.id).length > 0) return;
      fired = true;
      setOfflineHold(null);
      void offlineHold.proceed();
    };
    return subscribeOutbox(check);
  }, [offlineHold, instance.id]);

  const withSavesFlushed = async (proceed: () => Promise<void>) => {
    completedWithUnsavedRef.current = false;
    await flushOdometer();
    const ok = await flushPendingSaves();
    if (!ok) { setUnsavedWarning({ proceed }); return; }
    if (!(await flushScope(supabase, instance.id))) { setOfflineHold({ proceed }); return; }
    await proceed();
  };

  /** Human-readable label for a save-status key, for the audit entry. */
  const describeSaveKey = (key: string): string => {
    if (key.startsWith('note:')) {
      const item = localItemsRef.current.find((it) => it.id === key.slice('note:'.length));
      return t('unsavedFieldNote', { item: item?.template.label ?? key.slice('note:'.length) });
    }
    switch (key.slice('meta:'.length)) {
      case 'extras_returned': return t('extrasReturnedTitle');
      case 'handed_over_extras': return t('extrasHandedOverTitle');
      case 'return_vehicle_data': return t('returnVehicleDataTitle');
      case 'handover_vehicle_data': return t('auditVehicleDataTitle');
      case 'return_evidence_photos': return t('returnEvidenceTitle');
      case 'handover_evidence_photos': return t('auditEvidenceTitle');
      case 'handover_catch_up': return t('lateHandoverTitle');
      case 'handover_express': return t('expressHandoverTitle');
      default: return key;
    }
  };

  /**
   * After a "Complete anyway", records in the append-only completion activity log how
   * many changes were unsaved and which fields. Must run after the instance is completed
   * (the activity table's insert policy requires status = 'completed').
   */
  const logUnsavedCompletionIfNeeded = async () => {
    if (!completedWithUnsavedRef.current) return;
    completedWithUnsavedRef.current = false;
    const failedKeys = Object.entries(saveStatusRef.current)
      .filter(([, s]) => s === 'error')
      .map(([k]) => k);
    if (failedKeys.length === 0) return; // a background retry succeeded in the meantime
    if (!userId || !companyId) {
      console.error('[checklist] could not log unsaved-changes completion: user/company not loaded', { failedKeys });
      return;
    }
    await addSupplementaryNote(
      null,
      t('unsavedLogEntry', { count: failedKeys.length, fields: failedKeys.map(describeSaveKey).join('; ') })
    );
  };

  // Handover/return hooks navigate away right after completing — log first.
  const navigateAfterCompletionWithLog = async () => {
    await logUnsavedCompletionIfNeeded();
    navigateAfterCompletion();
  };

  const handleUnsavedRetry = async () => {
    const pending = unsavedWarning;
    setUnsavedRetrying(true);
    retryAllFailedSaves();
    const ok = await flushPendingSaves();
    setUnsavedRetrying(false);
    if (ok && pending) {
      setUnsavedWarning(null);
      await pending.proceed();
    }
  };

  const hasSaveErrors = Object.values(saveStatus).includes('error');

  const toggleNotes = (itemId: string) => {
    setOpenNotesById((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const toggleSection = (sectionName: string) => {
    setCollapsedSections((prev) => ({ ...prev, [sectionName]: !prev[sectionName] }));
  };

  // ── Render helpers ────────────────────────────────────────────────────────────

  // ── Return extras ─────────────────────────────────────────────────────────────
  const returnExtras = (() => {
    if (instance.checklist_type !== 'return') return [];
    const bookings = instance.bookings as (typeof instance.bookings & {
      staff_metadata?: { handed_over_extras?: string[] };
      company_settings?: { extras_catalog?: { id: string; name: string; name_i18n?: { en: string; de: string; sk: string; pl: string; cs: string } }[] };
    }) | null;
    const handedOverIds: string[] = bookings?.staff_metadata?.handed_over_extras ?? [];
    const catalog: { id: string; name: string; name_i18n?: { en: string; de: string; sk: string; pl: string; cs: string } }[] = bookings?.company_settings?.extras_catalog ?? [];
    return handedOverIds
      .map((id) => catalog.find((e) => e.id === id))
      .filter((e): e is { id: string; name: string; name_i18n?: { en: string; de: string; sk: string; pl: string; cs: string } } => e !== undefined);
  })();

  // Extras phase 5: bookings with saved extras show their equipment list instead of the old one.
  const withEquipment = (stage: 'handover' | 'return', legacy: React.ReactNode) => {
    if (!instance.booking_id || (stage === 'handover' ? !isPickupOrHandover : instance.checklist_type !== 'return')) return legacy;
    return (
      <EquipmentChecklistSection
        bookingId={instance.booking_id}
        instanceId={instance.id}
        stage={stage}
        readOnly={isReadOnly}
        fallback={legacy ?? null}
        onState={stage === 'return' ? setReturnEquipment : undefined}
        onActivity={stage === 'return' ? () => { void promoteReturnToInProgress(); } : undefined}
      />
    );
  };

  // ── Pickup extras — full catalog ───────────────────────────────────────────────
  const pickupExtras = (() => {
    if (!isPickupOrHandover) return [];
    const bookings = instance.bookings as (typeof instance.bookings & {
      company_settings?: { extras_catalog?: { id: string; name: string; name_i18n?: { en: string; de: string; sk: string; pl: string; cs: string } }[] };
    }) | null;
    return (bookings?.company_settings?.extras_catalog ?? []) as { id: string; name: string; name_i18n?: { en: string; de: string; sk: string; pl: string; cs: string } }[];
  })();

  const sortedItems = useMemo(() => [...localItems].sort((a, b) => a.template.sort_order - b.template.sort_order), [localItems]);
  const checklistActionsSections: { name: string; items: ChecklistItemType[] }[] = (() => {
    const filtered = instance.checklist_type === 'return'
      ? sortedItems.filter((item) => item.template.ui_section === 'checklist_actions')
      : isPickupOrHandover
      ? sortedItems.filter((item) => item.template.ui_section !== 'vehicle_data' && item.template.ui_section !== 'office' && item.template.ui_section !== 'return_close_out' && item.template.ui_section !== 'deposit_status')
      : sortedItems.filter((item) => item.template.ui_section !== 'office');
    const map = new Map<string, ChecklistItemType[]>();
    for (const item of filtered) {
      const name = item.template.section?.trim() || t('sectionOther');
      if (!map.has(name)) map.set(name, []);
      map.get(name)!.push(item);
    }
    const result: { name: string; items: ChecklistItemType[] }[] = [];
    map.forEach((items, name) => result.push({ name, items }));
    return result;
  })();


  const CHECKLIST_TYPE_LABELS: Record<string, string> = {
    handover: t('type_handover'),
    pickup: t('type_pickup'),
    return: t('type_return'),
    cleaning: t('type_cleaning'),
    mechanical: t('type_mechanical'),
    guest_prereturn: t('type_guest_prereturn'),
    vehicle_readiness: t('type_vehicle_readiness'),
    pre_season: t('type_pre_season'),
    post_season: t('type_post_season'),
  };

  const checklistTitle = CHECKLIST_TYPE_LABELS[instance.checklist_type] ?? t('typeUnknown');

  const statusLabel = (() => {
    switch (localInstance.status) {
      case 'pending':
      case 'not_started': return t('statusNotStarted');
      case 'in_progress': return t('statusInProgress');
      case 'completed': return t('statusCompleted');
      default: return localInstance.status;
    }
  })();

  // Staff step plans (2027-01-01): a checklist opened from Today or My jobs goes back there.
  const backButtonLabel =
    from === 'today' ? t('backToToday')
      : from === 'jobs' ? t('backToJobs')
      : from === 'booking' && instance.booking_id
      ? t('backToBooking')
      : from === 'vehicle' && instance.vehicle_id
      ? t('backToVehicle')
      : t('backToChecklists');

  const backHref =
    from === 'today' ? `/${locale}/staff/operations`
      : from === 'jobs' ? `/${locale}/staff/availability`
      : from === 'booking' && instance.booking_id
      ? `/${locale}/staff/bookings/${instance.booking_id}`
      : from === 'vehicle' && instance.vehicle_id
      ? `/${locale}/staff/vehicles/${instance.vehicle_id}`
      : `/${locale}/staff/checklists?scope=${listScope}&status=${listStatus}`;

  const contextLine = instance.bookings
    ? [instance.bookings.booking_number, instance.bookings.customer_name].filter(Boolean).join(' – ')
    : instance.vehicles
    ? instance.vehicles.name
    : t('noBookingLinked');

  const templateItemIdToLabel = new Map(initialItems.map((it) => [it.template_item_id, it.template.label]));
  const templateItemIdToSortOrder = new Map(initialItems.map((it) => [it.template_item_id, it.template.sort_order]));

  // Typing speed (Kevin 2026-12-24): rows are memoised (ChecklistItem only re-renders when its own
  // data changes), so their callbacks must never call an old handler. Every row callback goes
  // through this ref, which always holds the latest handlers. Saving logic is unchanged.
  const rowHandlers = {
    handleToggle, toggleNotes, openFlagPanel, closeFlagPanel, handleResolveFlag, handleFlagDraftChange,
    handleFlagAddPhotos, handleFlagRemovePhoto, handleSaveFlag, promoteReturnToInProgress,
    handleNotesChange, handleNotesBlur, saveNote, addSupplementaryNote,
  };
  const rowHandlersRef = useRef(rowHandlers);
  useLayoutEffect(() => { rowHandlersRef.current = rowHandlers; });
  const h = () => rowHandlersRef.current;

  /** Builds all props needed by a ChecklistItem row. */
  const renderItemProps = (item: ChecklistItemType): ComponentProps<typeof ChecklistItem> => ({
    item,
    isChecklistLocked: isReadOnly,
    isNotesOpen: !!openNotesById[item.id],
    isFlagPanelOpen: !isReadOnly && !!openFlagPanelById[item.id],
    flagDraft: flagDraftById[item.id] ?? null,
    isResolvingFlag: !!resolvingFlagById[item.id],
    initialsByUserId,
    userId,
    onToggle: () => h().handleToggle(item.id, item.checked),
    onToggleNotes: () => h().toggleNotes(item.id),
    onOpenFlagPanel: () => h().openFlagPanel(item.id),
    onCloseFlagPanel: () => h().closeFlagPanel(item.id),
    onResolveFlag: () => h().handleResolveFlag(item.id),
    onFlagDraftChange: (field: 'severity' | 'note', value: string) =>
      h().handleFlagDraftChange(item.id, field, value),
    onFlagAddPhotos: (files: FileList | null) => h().handleFlagAddPhotos(item.id, files),
    onFlagRemovePhoto: (idx: number) => h().handleFlagRemovePhoto(item.id, idx),
    onSaveFlag: () => { h().handleSaveFlag(item.id); h().promoteReturnToInProgress(); },
    onNotesChange: (value: string) => h().handleNotesChange(item.id, value),
    onNotesBlur: () => h().handleNotesBlur(item.id),
    noteSaveState: saveStatus[`note:${item.id}`] ?? null,
    onRetryNoteSave: () => { void h().saveNote(item.id); },
    issuePhotoUrls: (item.issue_photo_paths ?? []).map(
      (p) => evidenceUrl(supabase, p)
    ),
    canAddSupplementaryNote: canAddSupplementaryEvidence,
    supplementaryNotes: activityLog.filter((a) => a.kind === 'note' && a.item_id === item.id),
    onAddSupplementaryNote: (text: string) => h().addSupplementaryNote(item.id, text),
  });

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <PageContainer maxWidth="1400px">
      {confirmDialog}
      {/* Transient highlight for deep-linked item — fades out after ~2.5 s */}
      {focusItemId && (
        <style>{`
          @keyframes _cf_focus_pulse {
            0%   { box-shadow: 0 0 0 3px rgb(var(--brand) / 0.5); }
            60%  { box-shadow: 0 0 0 4px rgb(var(--brand) / 0.18); }
            100% { box-shadow: none; }
          }
          div:has(> div > label[for="check-${focusItemId}"]) {
            animation: _cf_focus_pulse 2.5s ease-out 0.3s both;
            border-color: rgb(var(--brand) / 0.5) !important;
            transition: border-color 0.2s;
          }
        `}</style>
      )}
      <BackLink href={backHref}>{backButtonLabel}</BackLink>
      <style>{`[data-cf-missing="true"] { outline: 2px solid #ef4444; outline-offset: 3px; border-radius: 8px; transition: outline-color 0.3s; }`}</style>
      <ChecklistHeader
        title={checklistTitle}
        statusLabel={statusLabel}
        contextLine={contextLine}
      />

      <OfflineSyncBar scope={instance.id} holding={offlineHold !== null} onCancelHold={() => { setOfflineHold(null); abandonPendingToggle(); }} />
      <ChecklistBanners
        isChecklistLocked={isChecklistLocked}
        lockNotice={lockNotice}
        onDismissLockNotice={() => setLockNotice(null)}
        syncError={syncError}
        onDismissSyncError={() => setSyncError(null)}
        isCompleted={localInstance.status === 'completed'}
        canReopen={
          ((isHandoverStage(instance.checklist_type) && instance.bookings?.status === 'confirmed') ||
            (instance.checklist_type === 'return' && instance.bookings?.status === 'on_rent')) &&
          !isChecklistLocked
        }
        hasBooking={!!instance.booking_id}
        onReopen={() => setReopenModal(true)}
        onGoToBooking={handleGoToBooking}
        isOffline={isOffline}
        isReturn={instance.checklist_type === 'return'}
      />
      {/* The return itself saved but the booking could not move on: the finish bar is gone (locked),
          so say it here, where staff can see it. */}
      {isReadOnly && instance.checklist_type === 'return' && returnBlockedError && (
        <div role="alert" data-testid="return-blocked-after-complete"
          style={{ marginBottom: '12px', padding: '12px 14px', borderRadius: '10px', fontSize: '14px',
            background: 'rgb(var(--error) / 0.08)', border: '1px solid rgb(var(--error) / 0.4)', color: 'rgb(var(--text))' }}>
          {returnBlockedError}
        </div>
      )}
      {hasSaveErrors && (
        <div style={{ marginBottom: '12px' }}>
          <SaveErrorNotice message={t('unsavedBanner')} onRetry={retryAllFailedSaves} />
        </div>
      )}

      <PostCompletionActivityLog
        entries={activityLog}
        initialsByUserId={initialsByUserId}
        canAddNote={canAddSupplementaryEvidence}
        onAddNote={(text) => addSupplementaryNote(null, text)}
      />

      {isPickupOrHandover && handoverDone ? (
        <div className="surface" data-testid="handover-done" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'flex-start' }}>
          <h2 style={{ margin: 0, fontSize: '20px', color: 'rgb(var(--success))' }}>✓ {t('handoverDoneTitle')}</h2>
          <p style={{ margin: 0, color: 'rgb(var(--text))' }}>
            {instance.bookings?.return_at
              ? t('handoverDoneNext', { date: new Date(instance.bookings.return_at).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' }) })
              : t('handoverDoneNextNoDate')}
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <Link href={`/${locale}/staff/operations`} className="btn btn-primary" data-testid="handover-done-today" style={{ textDecoration: 'none' }}>
              {t('backToToday')}
            </Link>
            {instance.booking_id && (
              <Link href={`/${locale}/staff/bookings/${instance.booking_id}`} className="btn btn-secondary" data-testid="handover-done-booking" style={{ textDecoration: 'none' }}>
                {t('backToBooking')}
              </Link>
            )}
          </div>
        </div>
      ) : isPickupOrHandover ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {!isReadOnly && (() => {
            const missing = getHandoverMissing();
            const steps = stepsFromMissing([
              { key: 'van', label: t('steps.van'), has: (m) => ['vehicle', 'photos', 'audit'].includes(m.what ?? '') },
              { key: 'contract', label: t('steps.contract'), has: (m) => m.what === 'contract' || m.what === 'id' },
              { key: 'deposit', label: t('steps.deposit'), has: (m) => m.what === 'deposit' },
              { key: 'keys', label: t('steps.keys'), has: (m) => m.what === 'documents' || m.what === 'keys' },
            ], missing).map((s) => (s.key === 'contract' && driversBlocked ? { ...s, done: false } : s));
            const whats: Record<string, string[]> = { van: ['vehicle', 'photos', 'audit'], contract: ['contract', 'id'], deposit: ['deposit'], keys: ['documents', 'keys'] };
            return <ChecklistSteps steps={steps} title={t('steps.title')}
              onJump={(key) => jumpToMissing(missing.find((m) => whats[key]?.includes(m.what ?? '')) ?? (key === 'contract' ? { key: 'office', target: '#cf-office' } : undefined))} />;
          })()}
          {lateHandover && (
            <LateHandoverBanner
              reason={lateReason}
              onReasonChange={(v) => {
                setLateReason(v);
                if (v.trim()) setLateReasonMissing(false);
              }}
              readOnly={isReadOnly}
              highlight={lateReasonMissing}
            />
          )}
          {/* PR 3: Express handover sits in a small "More options" menu (open when it is on). */}
          {(!isReadOnly || expressMode) && (
          <details data-testid="handover-more-menu" open={expressMode || expressReasonMissing || undefined}
            style={{ border: '1px solid rgb(var(--border))', borderRadius: '8px', padding: '0 12px' }}>
            <summary data-testid="handover-more-toggle" style={{ cursor: 'pointer', minHeight: '44px', display: 'flex', alignItems: 'center', fontSize: '14px', fontWeight: 600, color: 'rgb(var(--muted))', listStyle: 'none' }}>
              ⋯ {t('handoverMoreOptions')}
            </summary>
            <div style={{ paddingBottom: '12px' }}>
          <ExpressHandoverToggle
            enabled={expressMode}
            onToggle={(next) => {
              setExpressMode(next);
              setExpressReasonMissing(false);
              setValidationHighlights((prev) => ({ ...prev, missingAudit: false }));
              setHandoverBlockedError(null);
            }}
            reason={expressReason}
            onReasonChange={(v) => {
              setExpressReason(v);
              if (v.trim()) setExpressReasonMissing(false);
            }}
            readOnly={isReadOnly}
            highlight={expressReasonMissing}
          />
            </div>
          </details>
          )}
          {/* PR 3: no "three phases" strip and no tour card (it had nothing to tick). */}

          {/* Check the van */}
          <PhaseCard phase={1} label={t('phase2Label')}>
            <div style={{ padding: '10px 16px', borderBottom: '1px solid rgb(var(--border))' }}>
              <p style={{ fontSize: '13px', color: 'rgb(var(--muted))', margin: 0, lineHeight: '1.6' }}>
                {t('phase2Desc')}
              </p>
            </div>
            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {!isCaravan && (
                <div id="cf-vehicle-data" style={{ scrollMarginTop: '80px' }}>
                <VehicleDataBlock
                  vehicleData={vehicleData}
                  onChange={(field, value) => {
                    setVehicleData((prev) => ({ ...prev, [field]: value }));
                    saveHandoverVehicleField(field as 'km' | 'fuel' | 'adblue', value);
                  }}
                  onKmBlur={() => { void flushOdometer(); }}
                  isLocked={isReadOnly}
                  highlight={validationHighlights.missingVehicleData}
                  fuelOptions={localItems.find((i) => i.template.ui_section === 'vehicle_data' && i.template.label === 'Fuel level')?.template.options ?? undefined}
                  adblueOptions={localItems.find((i) => i.template.ui_section === 'vehicle_data' && i.template.label === 'AdBlue level')?.template.options ?? undefined}
                />
                </div>
              )}
              <div id="cf-evidence" style={{ scrollMarginTop: '80px' }}>
              <EvidenceBlock
                evidencePhotos={evidencePhotos}
                onAdd={async (group, files) => {
                  // Optimistically show new photos while uploading
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: [...prev[group], ...files.map((f) => ({ kind: 'new' as const, file: f }))],
                  }));
                  const results = await Promise.allSettled(files.map((f) => uploadEvidencePhoto(f, group)));
                  const succeeded: Array<{ file: File; path: string; url: string }> = [];
                  const failedFiles: File[] = [];
                  results.forEach((r, i) => {
                    if (r.status === 'fulfilled') succeeded.push({ file: files[i], ...r.value });
                    else failedFiles.push(files[i]);
                  });
                  // Swap 'new' → 'stored' on success, 'new' → 'failed' on failure (keep preview)
                  setEvidencePhotos((prev) => {
                    const next = prev[group].map((p) => {
                      if (p.kind !== 'new') return p;
                      const s = succeeded.find((r) => r.file === p.file);
                      if (s) return { kind: 'stored' as const, path: s.path, url: s.url, rotation: 0 };
                      if (failedFiles.includes(p.file)) return { kind: 'failed' as const, file: p.file };
                      return p;
                    });
                    return { ...prev, [group]: next };
                  });
                  if (succeeded.length > 0) {
                    if (localInstance.status === 'completed') {
                      await addSupplementaryPhotos(group, succeeded.map((s) => s.path));
                    } else {
                      const norm = normalizeHep((staffMetaRef.current as any)?.handover_evidence_photos);
                      const newRep = { ...norm, [group]: [...norm[group as keyof typeof norm], ...succeeded.map((s) => ({ path: s.path, rotation: 0 }))] };
                      await saveHandoverEvidencePhotos(newRep);
                    }
                  }
                }}
                onRetry={(group, idx) => {
                  const photo = evidencePhotos[group][idx];
                  if (photo?.kind === 'failed') retryEvidencePhoto(group, photo.file);
                }}
                onRemove={async (group, index) => {
                  const photo = evidencePhotos[group][index];
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: prev[group].filter((_, i) => i !== index),
                  }));
                  if (photo?.kind === 'stored') {
                    const norm = normalizeHep((staffMetaRef.current as any)?.handover_evidence_photos);
                    const newRep = { ...norm, [group]: norm[group as keyof typeof norm].filter((e) => e.path !== photo.path) };
                    await saveHandoverEvidencePhotos(newRep);
                    supabase.storage.from(bucketForPath(photo.path)).remove([photo.path]).catch(() => {});
                  }
                }}
                onRotate={async (group, index, rotation) => {
                  const photo = evidencePhotos[group][index];
                  if (photo?.kind !== 'stored') return;
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: prev[group].map((p, i) =>
                      i === index && p.kind === 'stored' ? { ...p, rotation } : p
                    ),
                  }));
                  const norm = normalizeHep((staffMetaRef.current as any)?.handover_evidence_photos);
                  const newRep = { ...norm, [group]: norm[group as keyof typeof norm].map((e) => e.path === photo.path ? { ...e, rotation } : e) };
                  await saveHandoverEvidencePhotos(newRep);
                }}
                canAdd={!isReadOnly || canAddSupplementaryEvidence}
                canRemove={!isReadOnly}
                highlight={validationHighlights.missingPhotos}
              />
              </div>
              <AuditChecklistBlock
                sections={checklistActionsSections}
                isChecklistLocked={isReadOnly}
                collapsedSections={collapsedSections}
                onToggleSection={toggleSection}
                onCompleteSection={handleCompleteSection}
                renderItemProps={renderItemProps}
                getDisplayLabel={getPickupAuditDisplayLabel}
                highlight={validationHighlights.missingAudit}
                skippedNote={expressMode ? t('expressHandoverInspectionSkipped') : undefined}
                footerContent={withEquipment('handover', isPickupOrHandover && pickupExtras.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <span style={{ fontWeight: 600, fontSize: '13px', color: 'rgb(var(--text))' }}>
                      {t('extrasHandedOverTitle')}
                    </span>
                    {saveStatus['meta:handed_over_extras'] === 'error' && (
                      <SaveErrorNotice onRetry={() => saveRetryRef.current['meta:handed_over_extras']?.()} />
                    )}
                    {pickupExtras.map((extra) => (
                      <div
                        key={extra.id}
                        style={{
                          border: '1px solid rgb(var(--border))',
                          borderRadius: '6px',
                          padding: '12px',
                          opacity: isReadOnly ? 0.75 : 1,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                          <label
                            htmlFor={isReadOnly ? undefined : `pickup-extras-check-${extra.id}`}
                            style={{
                              marginTop: '2px',
                              cursor: isReadOnly ? 'default' : 'pointer',
                              flexShrink: 0,
                              position: 'relative',
                              display: 'block',
                            }}
                          >
                            {!isReadOnly && (
                              <input
                                type="checkbox"
                                id={`pickup-extras-check-${extra.id}`}
                                checked={!!pickupExtrasChecked[extra.id]}
                                onChange={async () => {
                                  const next = { ...pickupExtrasCheckedRef.current, [extra.id]: !pickupExtrasCheckedRef.current[extra.id] };
                                  pickupExtrasCheckedRef.current = next;
                                  setPickupExtrasChecked(next);
                                  if (instance.booking_id) {
                                    const handedOverIds = Object.entries(next).filter(([, v]) => v).map(([k]) => k);
                                    await patchStaffMeta('handed_over_extras', handedOverIds);
                                  }
                                }}
                                style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                              />
                            )}
                            <div
                              style={{
                                width: '20px',
                                height: '20px',
                                border: pickupExtrasChecked[extra.id]
                                  ? '2px solid rgb(var(--brand))'
                                  : '2px solid rgb(var(--border))',
                                borderRadius: '4px',
                                backgroundColor: 'rgb(var(--surface))',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {pickupExtrasChecked[extra.id] && (
                                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                                  <path
                                    d="M13.3332 4L5.99984 11.3333L2.6665 8"
                                    stroke="rgb(var(--brand))"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              )}
                            </div>
                          </label>
                          <span style={{ fontWeight: 500, marginTop: '2px' }}>
                            {t('extrasHandedOverItem', { name: (extra.name_i18n as Record<string, string> | undefined)?.[locale] || (extra.name_i18n as any)?.sk || extra.name })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : undefined)}
              />
            </div>
          </PhaseCard>

          {/* Paperwork */}
          <PhaseCard phase={2} label={t('phase3Label')}>
            <OfficeSectionCard
              localInstance={localInstance}
              isChecklistLocked={isReadOnly}
              onToggleField={handleOfficeFieldToggle}
              highlight={validationHighlights.missingOffice || validationHighlights.missingHandover}
              autoNotes={{
                ...(autoTicked.office_contract_signed ? { office_contract_signed: t('autoTickContract') } : {}),
                ...(autoTicked.office_deposit_collected ? { office_deposit_collected: t('autoTickDeposit') } : {}),
              }}
            />
            {instance.booking_id && <ContractCard bookingId={instance.booking_id} onDriversBlocked={setDriversBlocked} onStatus={onContractStatus} />}
          </PhaseCard>

          {/* Handover complete — sticky finish bar with "N left" (PR 3) */}
          {isHandoverStage(instance.checklist_type) &&
            !isReadOnly && (() => {
              const missing = getHandoverMissing();
              return (
                <HandoverFooter
                  completing={handoverCompleting || handoverValidating}
                  blockedError={handoverBlockedError}
                  onComplete={() => withSavesFlushed(handleHandoverCompleteValidated)}
                  leftCount={missing.length}
                  nextLabel={nextWhat(missing[0], 'handover')}
                  onJumpToMissing={() => jumpToMissing(missing[0])}
                />
              );
            })()}
        </div>
      ) : instance.checklist_type === 'return' && returnDone ? (
        /* PR 3: the return is finished; the van goes to cleaning next. */
        <div className="surface" data-testid="return-done" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'flex-start' }}>
          <h2 style={{ margin: 0, fontSize: '20px', color: 'rgb(var(--success))' }}>✓ {t('returnDoneTitle')}</h2>
          <p style={{ margin: 0, color: 'rgb(var(--text))' }}>{t('returnDoneNext')}</p>
          {/* Staff step plans: say who does the next money step when the deposit was not given back on the spot. */}
          {(localInstance.return_deposit_status === 'pending_admin_return' || localInstance.return_deposit_status === 'held_damage') && (
            <p data-testid="return-done-deposit" style={{ margin: 0, color: 'rgb(var(--text))' }}>
              {t(localInstance.return_deposit_status === 'held_damage' ? 'returnDoneDepositKept' : 'returnDoneDepositOffice')}
            </p>
          )}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {returnDone.cleaningHref && (
              <Link href={returnDone.cleaningHref} className="btn btn-primary" data-testid="return-done-cleaning" style={{ textDecoration: 'none' }}>
                {t('returnDoneStartCleaning')}
              </Link>
            )}
            {instance.booking_id && (
              <Link href={`/${locale}/staff/bookings/${instance.booking_id}`} className="btn btn-secondary" data-testid="return-done-booking" style={{ textDecoration: 'none' }}>
                {t('backToBooking')}
              </Link>
            )}
          </div>
        </div>
      ) : instance.checklist_type === 'return' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {!isReadOnly && (() => {
            const missing = getReturnMissingEntries();
            const whats: Record<string, string[]> = { condition: ['audit', 'equipment', 'extras'], keys: ['keys', 'documents'], deposit: ['deposit'] };
            const steps = stepsFromMissing([
              { key: 'condition', label: t('steps.condition'), has: (m) => whats.condition.includes(m.what ?? '') },
              { key: 'keys', label: t('steps.keysBack'), has: (m) => whats.keys.includes(m.what ?? '') },
              { key: 'deposit', label: t('steps.depositDecision'), has: (m) => m.what === 'deposit' },
            ], missing);
            return <ChecklistSteps steps={steps} title={t('steps.title')}
              onJump={(key) => jumpToMissing(missing.find((m) => whats[key]?.includes(m.what ?? '')))} />;
          })()}

          {/* Guest reports, incl. out-of-hours return photos, as return evidence (migration 123) */}
          {instance.booking_id && (
            <GuestReportsPanel bookingId={instance.booking_id} companyId={(instance.bookings as { company_id?: string } | null)?.company_id ?? null} />
          )}

          {/* Phase 1: Inspection */}
          <PhaseCard phase={1} label={t('returnPhase1Label')}>
            <div style={{ padding: '16px' }}>
              {!isCaravan && (
                <VehicleDataBlock
                  vehicleData={vehicleData}
                  onChange={(field, value) => {
                    setVehicleData((prev) => ({ ...prev, [field]: value }));
                    if (field === 'km') {
                      const retKm = value !== '' ? parseFloat(value) : NaN;
                      const hvdKmStr: string = (instance.bookings as any)?.staff_metadata?.handover_vehicle_data?.km ?? '';
                      const hvdKm = hvdKmStr !== '' ? parseFloat(hvdKmStr) : NaN;
                      if (!isNaN(retKm) && !isNaN(hvdKm) && retKm < hvdKm) {
                        setReturnKmError(t('returnKmBelowHandover', { handoverKm: hvdKm }));
                        return;
                      }
                      setReturnKmError(null);
                      if (!isNaN(retKm) && !isNaN(hvdKm) && (retKm - hvdKm) > 10000) {
                        return; // defer save to onKmBlur confirm
                      }
                      saveReturnVehicleField('km', value);
                      lastSavedReturnKmRef.current = value;
                      promoteReturnToInProgress();
                      return;
                    }
                    saveReturnVehicleField(field as 'km' | 'fuel' | 'adblue', value);
                    promoteReturnToInProgress();
                  }}
                  onKmBlur={async () => {
                    try {
                      const retKm = vehicleData.km !== '' ? parseFloat(vehicleData.km) : NaN;
                      const hvdKmStr: string = (instance.bookings as any)?.staff_metadata?.handover_vehicle_data?.km ?? '';
                      const hvdKm = hvdKmStr !== '' ? parseFloat(hvdKmStr) : NaN;
                      if (!isNaN(retKm) && !isNaN(hvdKm) && retKm < hvdKm) {
                        setVehicleData((prev) => ({ ...prev, km: lastSavedReturnKmRef.current }));
                        return;
                      }
                      setReturnKmError(null);
                      if (!isNaN(retKm) && !isNaN(hvdKm) && retKm >= hvdKm && (retKm - hvdKm) > 10000) {
                        const confirmed = await askConfirm(
                          t('returnKmHighJumpConfirm', { returnKm: retKm, handoverKm: hvdKm, diff: Math.round(retKm - hvdKm) })
                        );
                        if (!confirmed) {
                          setVehicleData((prev) => ({ ...prev, km: lastSavedReturnKmRef.current }));
                          return;
                        }
                        saveReturnVehicleField('km', vehicleData.km);
                        lastSavedReturnKmRef.current = vehicleData.km;
                        promoteReturnToInProgress();
                      }
                    } finally {
                      void flushOdometer();
                    }
                  }}
                  kmError={returnKmError ?? undefined}
                  isLocked={isReadOnly}
                  highlight={false}
                  fuelOptions={localItems.find((i) => i.template.ui_section === 'vehicle_data' && i.template.label === 'Fuel level')?.template.options ?? undefined}
                  adblueOptions={localItems.find((i) => i.template.ui_section === 'vehicle_data' && i.template.label === 'AdBlue level')?.template.options ?? undefined}
                  handoverKm={(instance.bookings as any)?.staff_metadata?.handover_vehicle_data?.km ?? ''}
                />
              )}
              {/* Migration 192: km driven against the booking's allowance. */}
              {!isCaravan && (
                <KmSummary bookingId={instance.booking_id}
                  handoverKm={String((instance.bookings as unknown as { staff_metadata?: { handover_vehicle_data?: { km?: string | number } } } | null)?.staff_metadata?.handover_vehicle_data?.km ?? '')}
                  returnKm={vehicleData.km} />
              )}
            </div>
          </PhaseCard>

          {/* Phase 2: Condition & Evidence */}
          <PhaseCard phase={2} label={t('returnPhaseCondition')}>
            <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <EvidenceBlock
                evidencePhotos={evidencePhotos}
                onAdd={async (group, files) => {
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: [...prev[group], ...files.map((f) => ({ kind: 'new' as const, file: f }))],
                  }));
                  promoteReturnToInProgress();
                  const results = await Promise.allSettled(files.map((f) => uploadEvidencePhoto(f, group)));
                  const succeeded: Array<{ file: File; path: string; url: string }> = [];
                  const failedFiles: File[] = [];
                  results.forEach((r, i) => {
                    if (r.status === 'fulfilled') succeeded.push({ file: files[i], ...r.value });
                    else failedFiles.push(files[i]);
                  });
                  // Swap 'new' → 'stored' on success, 'new' → 'failed' on failure (keep preview)
                  setEvidencePhotos((prev) => {
                    const next = prev[group].map((p) => {
                      if (p.kind !== 'new') return p;
                      const s = succeeded.find((r) => r.file === p.file);
                      if (s) return { kind: 'stored' as const, path: s.path, url: s.url, rotation: 0 };
                      if (failedFiles.includes(p.file)) return { kind: 'failed' as const, file: p.file };
                      return p;
                    });
                    return { ...prev, [group]: next };
                  });
                  if (succeeded.length > 0) {
                    if (localInstance.status === 'completed') {
                      await addSupplementaryPhotos(group, succeeded.map((s) => s.path));
                    } else {
                      const norm = normalizeRep((staffMetaRef.current as any)?.return_evidence_photos);
                      const newRep = { ...norm, [group]: [...norm[group as keyof typeof norm], ...succeeded.map((s) => ({ path: s.path, rotation: 0 }))] };
                      await saveReturnEvidencePhotos(newRep);
                    }
                  }
                }}
                onRetry={(group, idx) => {
                  const photo = evidencePhotos[group][idx];
                  if (photo?.kind === 'failed') retryEvidencePhoto(group, photo.file);
                }}
                onRemove={async (group, index) => {
                  const photo = evidencePhotos[group][index];
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: prev[group].filter((_, i) => i !== index),
                  }));
                  promoteReturnToInProgress();
                  if (photo?.kind === 'stored') {
                    const norm = normalizeRep((staffMetaRef.current as any)?.return_evidence_photos);
                    const newRep = { ...norm, [group]: norm[group as keyof typeof norm].filter((e) => e.path !== photo.path) };
                    await saveReturnEvidencePhotos(newRep);
                    supabase.storage.from(bucketForPath(photo.path)).remove([photo.path]).catch(() => {});
                  }
                }}
                onRotate={async (group, index, rotation) => {
                  const photo = evidencePhotos[group][index];
                  if (photo?.kind !== 'stored') return;
                  setEvidencePhotos((prev) => ({
                    ...prev,
                    [group]: prev[group].map((p, i) =>
                      i === index && p.kind === 'stored' ? { ...p, rotation } : p
                    ),
                  }));
                  const norm = normalizeRep((staffMetaRef.current as any)?.return_evidence_photos);
                  const newRep = { ...norm, [group]: norm[group as keyof typeof norm].map((e) => e.path === photo.path ? { ...e, rotation } : e) };
                  await saveReturnEvidencePhotos(newRep);
                }}
                canAdd={!isReadOnly || canAddSupplementaryEvidence}
                canRemove={!isReadOnly}
                highlight={false}
                variant="return"
              />
              <div id="cf-return-checks" style={{ scrollMarginTop: '80px' }}>
              <AuditChecklistBlock
                sections={checklistActionsSections}
                isChecklistLocked={isReadOnly}
                collapsedSections={collapsedSections}
                onToggleSection={toggleSection}
                onCompleteSection={handleCompleteSection}
                renderItemProps={renderItemProps}
                getDisplayLabel={getReturnAuditDisplayLabel}
                highlight={false}
                footerContent={withEquipment('return', returnExtras.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <span style={{ fontWeight: 600, fontSize: '13px', color: 'rgb(var(--text))' }}>
                      {t('extrasReturnedTitle')}
                    </span>
                    {saveStatus['meta:extras_returned'] === 'error' && (
                      <SaveErrorNotice onRetry={() => saveRetryRef.current['meta:extras_returned']?.()} />
                    )}
                    {returnExtras.map((extra) => (
                      <div
                        key={extra.id}
                        style={{
                          border: '1px solid rgb(var(--border))',
                          borderRadius: '6px',
                          padding: '12px',
                          opacity: isReadOnly ? 0.75 : 1,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                          <label
                            htmlFor={isReadOnly ? undefined : `extras-check-${extra.id}`}
                            style={{
                              marginTop: '2px',
                              cursor: isReadOnly ? 'default' : 'pointer',
                              flexShrink: 0,
                              position: 'relative',
                              display: 'block',
                            }}
                          >
                            {!isReadOnly && (
                              <input
                                type="checkbox"
                                id={`extras-check-${extra.id}`}
                                checked={!!extrasChecked[extra.id]}
                                onChange={async () => {
                                  const next = { ...extrasCheckedRef.current, [extra.id]: !extrasCheckedRef.current[extra.id] };
                                  extrasCheckedRef.current = next;
                                  setExtrasChecked(next);
                                  promoteReturnToInProgress();
                                  if (instance.booking_id) {
                                    const returnedIds = Object.entries(next).filter(([, v]) => v).map(([k]) => k);
                                    await patchStaffMeta('extras_returned', returnedIds);
                                  }
                                }}
                                style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                              />
                            )}
                            <div
                              style={{
                                width: '20px',
                                height: '20px',
                                border: extrasChecked[extra.id]
                                  ? '2px solid rgb(var(--brand))'
                                  : '2px solid rgb(var(--border))',
                                borderRadius: '4px',
                                backgroundColor: 'rgb(var(--surface))',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {extrasChecked[extra.id] && (
                                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                                  <path
                                    d="M13.3332 4L5.99984 11.3333L2.6665 8"
                                    stroke="rgb(var(--brand))"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              )}
                            </div>
                          </label>
                          <span style={{ fontWeight: 500, marginTop: '2px' }}>
                            {t('extrasReturnedItem', { name: (extra.name_i18n as Record<string, string> | undefined)?.[locale] || (extra.name_i18n as any)?.sk || extra.name })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : undefined)}
              />
              </div>
            </div>
          </PhaseCard>

          {/* Phase 3: Close-out */}
          <PhaseCard phase={3} label={t('returnPhaseCloseOut')}>
            <ReturnOfficeSectionCard
              localInstance={localInstance}
              isChecklistLocked={isReadOnly}
              onToggleField={handleReturnFieldToggle}
              onSetDepositStatus={handleReturnDepositStatus}
            />
          </PhaseCard>

          {/* Finish return — sticky finish bar with "N left" (PR 3) */}
          {!isReadOnly && (() => {
            const missing = getReturnMissingEntries();
            return (
              <HandoverFooter
                completing={returnCompleting}
                blockedError={returnBlockedError}
                onComplete={() => {
                  setReturnBlockedError(null);
                  if (missing.length > 0) jumpToMissing(missing[0]);
                  void withSavesFlushed(handleReturnCompleteButton);
                }}
                leftCount={missing.length}
                nextLabel={nextWhat(missing[0], 'return')}
                onJumpToMissing={() => jumpToMissing(missing[0])}
                label={t('finishReturnButton')}
                testId="return-complete-button"
                errorTestId="return-blocked-error"
              />
            );
          })()}
        </div>
      ) : (
        <>
          {(instance.checklist_type === 'cleaning' || instance.checklist_type === 'mechanical') && instance.booking_id && (
            <JobClaimNotice instanceId={instance.id} jobType={instance.checklist_type} completed={localInstance.status === 'completed'} locale={locale} />
          )}
          <StandardChecklistSections
            sections={checklistActionsSections}
            isChecklistLocked={isReadOnly}
            collapsedSections={collapsedSections}
            onToggleSection={toggleSection}
            onCompleteSection={handleCompleteSection}
            renderItemProps={renderItemProps}
          />
        </>
      )}

      {/* Reopen/revert history — handover and return only (the only types with a reopen UI) */}
      {isHandoverOrReturn(instance.checklist_type) && (
        <ReopenHistorySection
          reopenHistory={reopenHistory}
          expandedHistoryIds={expandedHistoryIds}
          onToggleEntry={toggleHistoryEntry}
          templateItemIdToLabel={templateItemIdToLabel}
          templateItemIdToSortOrder={templateItemIdToSortOrder}
          initialsByUserId={initialsByUserId}
        />
      )}

      <ReopenModal
        isOpen={reopenModal}
        reopenReason={reopenReason}
        setReopenReason={setReopenReason}
        reopening={reopening}
        onConfirm={handleReopenConfirm}
        onCancel={() => { setReopenModal(false); setReopenReason(''); }}
        isReturn={instance.checklist_type === 'return'}
      />

      <HandoverSafetyModal
        isOpen={handoverSafetyModal !== null}
        flaggedItems={handoverSafetyModal?.flaggedItems ?? []}
        onConfirm={handleSafetyConfirm}
        onMarkUrgent={handleSafetyMarkUrgent}
        onCancel={handleSafetyCancel}
        isReturn={instance.checklist_type === 'return'}
      />

      <UnsavedChangesModal
        isOpen={unsavedWarning !== null}
        retrying={unsavedRetrying}
        onRetry={() => { void handleUnsavedRetry(); }}
        onCompleteAnyway={async () => {
          const fn = unsavedWarning!.proceed;
          setUnsavedWarning(null);
          // Recorded in the completion activity log once completion actually succeeds.
          completedWithUnsavedRef.current = true;
          await fn();
        }}
        onCancel={() => { setUnsavedWarning(null); abandonPendingToggle(); }}
      />
      <PickupDataWarningModal
        isOpen={pickupDataWarningModal !== null}
        missing={pickupDataWarningModal?.missing ?? []}
        onConfirm={async () => {
          const fn = pickupDataWarningModal!.onConfirm;
          setPickupDataWarningModal(null);
          await fn();
        }}
        onCancel={() => { setPickupDataWarningModal(null); abandonPendingToggle(); }}
      />
    </PageContainer>
  );
}
