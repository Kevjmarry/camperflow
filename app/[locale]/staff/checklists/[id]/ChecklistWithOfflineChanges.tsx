'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ComponentProps } from 'react';
import { useRouter } from 'next/navigation';
import ChecklistDetailClient from './ChecklistDetailClient';
import type { ChecklistInstanceType, ChecklistItemType } from './types';
import {
  subscribeOutbox, getOutboxState, getOutboxServerState, pendingFor, ensureOutboxLoaded, type OutboxEntry,
} from '@/lib/offline/outbox';

type Props = ComponentProps<typeof ChecklistDetailClient>;

/** Lays changes still waiting on this device over the server's copy of the checklist. */
function applyWaiting(instance: ChecklistInstanceType, items: ChecklistItemType[], entries: OutboxEntry[]) {
  if (entries.length === 0) return { instance, items };
  let inst = instance;
  let its = items;
  const booking = (instance as any).bookings as Record<string, unknown> | null | undefined;
  let meta = (booking?.staff_metadata ?? null) as Record<string, unknown> | null;
  let metaChanged = false;
  for (const { op } of entries) {
    if (op.kind === 'update' && op.table === 'checklist_instance_items') {
      its = its.map((it) => (it.id === op.id ? ({ ...it, ...op.patch } as ChecklistItemType) : it));
    } else if (op.kind === 'update' && op.table === 'checklist_instances' && op.id === instance.id) {
      inst = { ...inst, ...op.patch } as ChecklistInstanceType;
    } else if (op.kind === 'rpc' && op.fn === 'patch_booking_staff_meta' && op.args.p_booking_id === instance.booking_id) {
      meta = { ...(meta ?? {}), [String(op.args.p_key)]: op.args.p_value };
      metaChanged = true;
    }
  }
  if (metaChanged && booking) inst = { ...inst, bookings: { ...booking, staff_metadata: meta } } as unknown as ChecklistInstanceType;
  return { instance: inst, items: its };
}

export default function ChecklistWithOfflineChanges(props: Props) {
  const router = useRouter();
  const s = useSyncExternalStore(subscribeOutbox, getOutboxState, getOutboxServerState);
  useEffect(() => { void ensureOutboxLoaded(); }, []);

  // Once the last waiting change is sent, keep showing it until the page has the server's new copy.
  const [prevEntries, setPrevEntries] = useState(s.entries);
  const [held, setHeld] = useState<{ entries: OutboxEntry[]; forInstance: Props['instance'] } | null>(null);
  if (prevEntries !== s.entries) {
    setPrevEntries(s.entries);
    const before = pendingFor(props.instance.id, { entries: prevEntries });
    if (before.length > 0 && pendingFor(props.instance.id, s).length === 0) {
      setHeld({ entries: before, forInstance: props.instance });
    }
  }
  if (held && held.forInstance !== props.instance) setHeld(null);
  useEffect(() => { if (held) router.refresh(); }, [held, router]);

  const waiting = pendingFor(props.instance.id, s);
  const overlay = waiting.length > 0 ? waiting : held?.entries ?? [];
  const merged = useMemo(
    () => applyWaiting(props.instance, props.items, overlay),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.instance, props.items, overlay.map((e) => e.seq).join(',')],
  );

  // The checklist reads some values only when it first opens, so wait for the device's list (max 2 s).
  if (!s.loaded) return null;
  return <ChecklistDetailClient {...props} instance={merged.instance} items={merged.items} />;
}
