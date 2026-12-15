'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { runWrite } from '@/lib/offline/outbox';

// Extras phase 5 (migration 117): the booking's equipment on the handover and return checklists.
// Built in the database from the booking's saved extras (booking_equipment_items): every booked
// extra marked "on checklist", its quantity, parts and reserved unit. Handover: a tick per item.
// Return: ok / damaged / missing (with a note); a damaged or missing unit is blocked automatically.
// Bookings without saved extras keep the old list (`fallback`). Writes go through
// record_equipment_check(), which checks the company and refuses once the checklist is completed.

type I18n = Partial<Record<string, string>>;
export interface EquipmentItem {
  key: string; extra_id: string; name: string; name_i18n: I18n | null; components: I18n[] | null; item_type: string;
  quantity: number; unit_id: string | null; unit_label: string | null; serial: string | null; source: 'package' | 'standalone';
}
interface Check {
  stage: 'handover' | 'return'; item_key: string; status: 'ok' | 'damaged' | 'missing'; missing_quantity: number | null;
  note: string | null; auto_blocked: boolean; checked_at: string; checked_by_name: string | null;
}
interface Payload { ok: boolean; error?: string; has_lines?: boolean; items?: EquipmentItem[]; checks?: Check[] }

export interface EquipmentState { mode: 'loading' | 'new' | 'legacy'; incomplete: number }

const box: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: '6px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' };
const small: React.CSSProperties = { fontSize: '12px', color: 'rgb(var(--muted))' };

export default function EquipmentChecklistSection({ bookingId, instanceId, stage, readOnly, fallback, onState, onActivity }: {
  bookingId: string;
  /** The checklist the checks belong to (offline outbox scope). */
  instanceId: string;
  stage: 'handover' | 'return';
  readOnly: boolean;
  fallback: ReactNode;
  onState?: (s: EquipmentState) => void;
  onActivity?: () => void;
}) {
  const t = useTranslations('checklistDetail.equipment');
  const locale = useLocale();
  const supabase = useMemo(() => createClient(), []);
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, { status: 'damaged' | 'missing'; note: string; qty: string }>>({});
  // Handover ticks show at once; the saved state replaces them when it comes back.
  const [ticking, setTicking] = useState<Record<string, boolean>>({});
  const onStateRef = useRef(onState);
  useEffect(() => { onStateRef.current = onState; }, [onState]);

  const load = useCallback(async () => {
    const { data: res, error: err } = await supabase.rpc('booking_equipment_items', { p_booking_id: bookingId });
    // Not set up yet / not allowed: keep the old list.
    setData(err || !res ? { ok: false } : (res as Payload));
  }, [supabase, bookingId]);
  useEffect(() => { Promise.resolve().then(load); }, [load]);

  const mode: EquipmentState['mode'] = data === null ? 'loading' : data.ok && data.has_lines ? 'new' : 'legacy';
  const items = useMemo(() => (mode === 'new' ? data?.items ?? [] : []), [mode, data]);
  const checks = useMemo(() => new Map((data?.checks ?? []).filter((c) => c.stage === stage).map((c) => [c.item_key, c])), [data, stage]);
  const incomplete = items.filter((i) => !checks.has(i.key)).length;
  useEffect(() => { onStateRef.current?.({ mode, incomplete }); }, [mode, incomplete]);

  if (mode === 'legacy') return <>{fallback}</>;
  if (mode === 'loading' || items.length === 0) return null;

  const nameOf = (i: EquipmentItem) => i.name_i18n?.[locale]?.trim() || i.name_i18n?.en?.trim() || i.name;
  const partsOf = (i: EquipmentItem) => (i.components ?? []).map((c) => c[locale]?.trim() || c.en?.trim() || Object.values(c).find(Boolean) || '').filter(Boolean);

  const save = async (item: EquipmentItem, status: 'ok' | 'damaged' | 'missing' | null, note?: string, qty?: number | null) => {
    setBusy(item.key); setError(null);
    onActivity?.();
    // No connection: kept on this device and sent later (lib/offline/outbox).
    const sent = await runWrite(supabase, instanceId, { kind: 'rpc', fn: 'record_equipment_check', args: {
      p_booking_id: bookingId, p_stage: stage, p_item_key: item.key, p_status: status,
      p_missing_quantity: qty ?? null, p_note: note ?? null,
    } });
    const { data: res, error: err } = sent;
    setBusy(null);
    const r = res as { ok?: boolean; error?: string } | null;
    const settle = () => setTicking((x) => { const next = { ...x }; delete next[item.key]; return next; });
    if (sent.queued) {
      // Show the check straight away; the saved state replaces it when the list loads again.
      setData((prev) => prev && prev.ok ? {
        ...prev,
        checks: [
          ...(prev.checks ?? []).filter((x) => !(x.stage === stage && x.item_key === item.key)),
          ...(status ? [{ stage, item_key: item.key, status, missing_quantity: qty ?? null, note: note ?? null, auto_blocked: false, checked_at: new Date().toISOString(), checked_by_name: null }] : []),
        ],
      } : prev);
      setDraft((d) => { const next = { ...d }; delete next[item.key]; return next; });
      settle();
      return;
    }
    if (err || !r?.ok) {
      settle();
      const code = r?.error ?? 'generic';
      setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'));
      return;
    }
    setDraft((d) => { const next = { ...d }; delete next[item.key]; return next; });
    await load();
    settle();
  };

  return (
    <div data-testid="eq-section" data-stage={stage} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <span style={{ fontWeight: 600, fontSize: '13px', color: 'rgb(var(--text))' }}>{stage === 'handover' ? t('handoverTitle') : t('returnTitle')}</span>
      {error && <p role="alert" data-testid="eq-error" style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--danger))' }}>{error}</p>}
      {items.map((item) => {
        const c = checks.get(item.key);
        const d = draft[item.key];
        const parts = partsOf(item);
        const disabled = readOnly || busy === item.key;
        return (
          <div key={item.key} style={box} data-testid="eq-item" data-key={item.key} data-status={c?.status ?? ''} data-extra={item.extra_id}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
              {stage === 'handover' && (
                // 44 px touch tap area around the 20 px tick box (same look and place).
                <label data-testid="eq-tick-target" style={{ padding: '12px', margin: '-12px', display: 'inline-flex', flexShrink: 0, cursor: readOnly ? 'default' : 'pointer' }}>
                  <input type="checkbox" data-testid="eq-tick" checked={ticking[item.key] ?? !!c} disabled={readOnly} style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }}
                    onChange={() => { if (busy === item.key) return; setTicking((x) => ({ ...x, [item.key]: !c })); save(item, c ? null : 'ok'); }} />
                </label>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <span style={{ fontWeight: 500 }}>
                  {nameOf(item)}
                  {item.unit_label ? ` · ${item.unit_label}` : ''}
                  {item.quantity > 1 ? ` × ${item.quantity}` : ''}
                </span>
                {item.serial && <span style={small}>{t('serial', { serial: item.serial })}</span>}
                {parts.length > 0 && <span style={small} data-testid="eq-parts">{t('parts', { parts: parts.join(', ') })}</span>}
                {item.source === 'package' && <span style={small}>{t('inPackage')}</span>}
              </div>
            </div>

            {stage === 'return' && (
              <>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {(['ok', 'damaged', 'missing'] as const).map((s) => {
                    const active = d ? d.status === s : c?.status === s;
                    return (
                      <button key={s} type="button" data-testid={`eq-${s}`} disabled={disabled} aria-pressed={active}
                        className={active ? 'btn btn-primary' : 'btn btn-secondary'} style={{ minHeight: 40 }}
                        onClick={() => {
                          if (s === 'ok') { save(item, 'ok'); return; }
                          setDraft((prev) => ({ ...prev, [item.key]: { status: s, note: c?.status === s ? c.note ?? '' : '', qty: String(c?.missing_quantity ?? 1) } }));
                        }}>
                        {t(`status.${s}`)}
                      </button>
                    );
                  })}
                </div>
                {d && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <textarea className="input" rows={2} data-testid="eq-note" value={d.note} placeholder={t('notePlaceholder')} disabled={disabled}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [item.key]: { ...d, note: e.target.value } }))}
                      style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }} />
                    {d.status === 'missing' && !item.unit_id && item.quantity > 1 && (
                      <label style={{ ...small, display: 'flex', alignItems: 'center', gap: '8px' }}>{t('missingQty')}
                        <input type="number" className="input" data-testid="eq-missing-qty" min={1} max={item.quantity} value={d.qty} disabled={disabled}
                          onChange={(e) => setDraft((prev) => ({ ...prev, [item.key]: { ...d, qty: e.target.value } }))} style={{ width: 80 }} />
                      </label>
                    )}
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button type="button" className="btn btn-primary" data-testid="eq-save" disabled={disabled || d.note.trim().length < 3}
                        onClick={() => {
                          const q = Math.floor(Number(d.qty));
                          save(item, d.status, d.note, d.status === 'missing' && !item.unit_id ? (q >= 1 ? Math.min(q, item.quantity) : 1) : null);
                        }}>
                        {t('save')}
                      </button>
                      <button type="button" className="btn btn-secondary" disabled={disabled}
                        onClick={() => setDraft((prev) => { const next = { ...prev }; delete next[item.key]; return next; })}>
                        {t('cancel')}
                      </button>
                    </div>
                  </div>
                )}
                {!d && c && c.status !== 'ok' && (
                  <span data-testid="eq-result" style={{ fontSize: '13px', color: 'rgb(var(--danger))' }}>
                    {c.missing_quantity ? t('missingCount', { count: c.missing_quantity }) + ' · ' : ''}{c.note}
                    {c.auto_blocked && <span data-testid="eq-blocked"> · {t('unitBlocked')}</span>}
                  </span>
                )}
              </>
            )}
          </div>
        );
      })}
      {stage === 'return' && [...checks.values()].some((c) => c.status !== 'ok') && (
        <p data-testid="eq-deposit-note" style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--warning))' }}>{t('depositNote')}</p>
      )}
      {incomplete > 0 && !readOnly && (
        <p style={{ ...small, margin: 0 }} data-testid="eq-remaining">{t('remaining', { count: incomplete })}</p>
      )}
    </div>
  );
}
