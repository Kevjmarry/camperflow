'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { appNowMs } from '@/lib/time/appNow'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Company discounts, PR D1 (migration 172), on Pricing → Discounts. Each company adds its own:
// long stay (min nights), early booking (booked X+ days ahead), last minute (pickup within X days)
// or a pickup-date promo; optionally for some vans only and for a limited time. A discount is a %
// (max 50) or a fixed amount, off the rental price only; when several fit, the biggest applies.
// Managers write (RLS); staff see the list. They apply to new widget requests only.
// D2 (migration 173): a discount code, typed by the guest in the widget; optional use limit
// (a use = a pending or confirmed request), minimum stay, vans and offer dates.
// Migration 204: a code can be limited to trips (by the pickup day): seasons and/or pickup dates.
// valid_from/valid_to stay the days a request can be sent (the day of booking, not the trip).

type Kind = 'long_stay' | 'early_booking' | 'last_minute' | 'dates' | 'code'
const KINDS: Kind[] = ['long_stay', 'early_booking', 'last_minute', 'dates', 'code']
const CODE_RE = /^[A-Z0-9_-]{3,30}$/

interface Discount {
  id: string; name: string; kind: Kind; value_type: 'percent' | 'amount'; value: number
  min_nights: number | null; min_days_ahead: number | null; max_days_ahead: number | null
  pickup_from: string | null; pickup_to: string | null; vehicle_ids: string[] | null
  valid_from: string | null; valid_to: string | null; active: boolean
  code: string | null; max_uses: number | null; season_ids: string[] | null
}

interface Draft {
  id: string | null; name: string; kind: Kind; value_type: 'percent' | 'amount'; value: string
  min_nights: string; min_days_ahead: string; max_days_ahead: string
  pickup_from: string; pickup_to: string; vehicle_ids: string[]; valid_from: string; valid_to: string; active: boolean
  code: string; max_uses: string; season_ids: string[]
}

const EMPTY: Draft = {
  id: null, name: '', kind: 'long_stay', value_type: 'percent', value: '10', min_nights: '7', min_days_ahead: '', max_days_ahead: '',
  pickup_from: '', pickup_to: '', vehicle_ids: [], valid_from: '', valid_to: '', active: true, code: '', max_uses: '', season_ids: [],
}

const COLS = 'id, name, kind, value_type, value, min_nights, min_days_ahead, max_days_ahead, pickup_from, pickup_to, vehicle_ids, valid_from, valid_to, active, code, max_uses, season_ids'

export default function DiscountsSection({ companyId, isAdmin, currency, vehicles, onlineBooking }: {
  companyId: string; isAdmin: boolean; currency: string; vehicles: { id: string; name: string }[]; onlineBooking: boolean
}) {
  const t = useTranslations('discounts')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [list, setList] = useState<Discount[]>([])
  const [loaded, setLoaded] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [uses, setUses] = useState<Record<string, number>>({})
  const [seasons, setSeasons] = useState<{ id: string; name: string }[]>([])

  const load = useCallback(async () => {
    const { data } = await supabase.from('discounts').select(COLS).eq('company_id', companyId).order('created_at')
    const rows = ((data ?? []) as Discount[]).map((d) => ({ ...d, value: Number(d.value) }))
    setList(rows)
    const { data: ss } = await supabase.from('rate_seasons').select('id, name').eq('company_id', companyId).order('start_date')
    setSeasons((ss ?? []) as { id: string; name: string }[])
    // Code uses: requests sent with the code that are pending (not expired) or confirmed, as the database counts them.
    const codeIds = rows.filter((d) => d.code).map((d) => d.id)
    if (codeIds.length) {
      const { data: reqs } = await supabase.from('booking_requests').select('discount_id, status, expires_at')
        .eq('company_id', companyId).in('discount_id', codeIds).in('status', ['pending', 'confirmed'])
      const now = appNowMs()
      const counts: Record<string, number> = {}
      for (const r of (reqs ?? []) as { discount_id: string; status: string; expires_at: string }[]) {
        if (r.status === 'confirmed' || new Date(r.expires_at).getTime() > now) counts[r.discount_id] = (counts[r.discount_id] ?? 0) + 1
      }
      setUses(counts)
    } else setUses({})
    setLoaded(true)
  }, [supabase, companyId])
  useEffect(() => { load() }, [load])

  const vehicleName = (id: string) => vehicles.find((v) => v.id === id)?.name ?? '—'
  const valueText = (d: { value_type: string; value: number }) =>
    d.value_type === 'percent' ? `−${d.value}%` : `−${d.value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`

  const summary = (d: Discount) => {
    const parts: string[] = []
    if (d.kind === 'long_stay' && d.min_nights) parts.push(t('summary.minNights', { n: d.min_nights }))
    if (d.kind === 'early_booking' && d.min_days_ahead != null) parts.push(t('summary.early', { n: d.min_days_ahead }))
    if (d.kind === 'last_minute' && d.max_days_ahead != null) parts.push(t('summary.lastMinute', { n: d.max_days_ahead }))
    if (d.kind === 'dates') parts.push(t('summary.pickup', { from: d.pickup_from ?? '…', to: d.pickup_to ?? '…' }))
    if (d.kind === 'code') {
      parts.push(d.code ?? '')
      if (d.min_nights) parts.push(t('summary.minNights', { n: d.min_nights }))
      if (d.season_ids?.length) parts.push(t('summary.trips', { seasons: d.season_ids.map((id) => seasons.find((x) => x.id === id)?.name ?? '—').join(', ') }))
      if (d.pickup_from || d.pickup_to) parts.push(t('summary.pickup', { from: d.pickup_from ?? '…', to: d.pickup_to ?? '…' }))
      parts.push(d.max_uses ? t('summary.usesOf', { n: uses[d.id] ?? 0, max: d.max_uses }) : t('summary.uses', { n: uses[d.id] ?? 0 }))
    }
    parts.push(d.vehicle_ids?.length ? d.vehicle_ids.map(vehicleName).join(', ') : t('summary.allVans'))
    if (d.valid_from || d.valid_to) parts.push(t('summary.valid', { from: d.valid_from ?? '…', to: d.valid_to ?? '…' }))
    return parts.join(' · ')
  }

  const edit = (d: Discount) => setDraft({
    id: d.id, name: d.name, kind: d.kind, value_type: d.value_type, value: String(d.value),
    min_nights: d.min_nights?.toString() ?? '', min_days_ahead: d.min_days_ahead?.toString() ?? '', max_days_ahead: d.max_days_ahead?.toString() ?? '',
    pickup_from: d.pickup_from ?? '', pickup_to: d.pickup_to ?? '', vehicle_ids: d.vehicle_ids ?? [],
    valid_from: d.valid_from ?? '', valid_to: d.valid_to ?? '', active: d.active,
    code: d.code ?? '', max_uses: d.max_uses?.toString() ?? '', season_ids: d.season_ids ?? [],
  })

  const int = (s: string) => (s.trim() === '' ? null : Math.floor(Number(s)))

  const save = async () => {
    if (!draft) return
    const value = Number(draft.value.replace(',', '.'))
    const row = {
      company_id: companyId,
      name: draft.name.trim(),
      kind: draft.kind,
      value_type: draft.value_type,
      value: draft.value_type === 'percent' ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100,
      min_nights: draft.kind === 'long_stay' || draft.kind === 'code' ? int(draft.min_nights) : null,
      min_days_ahead: draft.kind === 'early_booking' ? int(draft.min_days_ahead) : null,
      max_days_ahead: draft.kind === 'last_minute' ? int(draft.max_days_ahead) : null,
      pickup_from: draft.kind === 'dates' || draft.kind === 'code' ? draft.pickup_from || null : null,
      pickup_to: draft.kind === 'dates' || draft.kind === 'code' ? draft.pickup_to || null : null,
      vehicle_ids: draft.vehicle_ids.length ? draft.vehicle_ids : null,
      valid_from: draft.valid_from || null,
      valid_to: draft.valid_to || null,
      active: draft.active,
      code: draft.kind === 'code' ? draft.code.trim().toUpperCase() : null,
      max_uses: draft.kind === 'code' ? int(draft.max_uses) : null,
      // 204: trips limited by season, for codes only (the database refuses seasons on other types).
      season_ids: draft.kind === 'code' ? draft.season_ids.filter((id) => seasons.some((x) => x.id === id)) : [],
    }
    const bad =
      !row.name || row.name.length > 80 || !(value > 0) ||
      (row.value_type === 'percent' && value > 50) ||
      (row.kind === 'long_stay' && !(row.min_nights && row.min_nights >= 1)) ||
      (row.kind === 'early_booking' && !(row.min_days_ahead != null && row.min_days_ahead >= 0)) ||
      (row.kind === 'last_minute' && !(row.max_days_ahead != null && row.max_days_ahead >= 0)) ||
      (row.kind === 'code' && (!CODE_RE.test(row.code ?? '') || (row.max_uses != null && !(row.max_uses >= 1)) || (row.min_nights != null && !(row.min_nights >= 1)))) ||
      (row.kind === 'dates' && (!row.pickup_from || !row.pickup_to || row.pickup_to < row.pickup_from)) ||
      (row.kind === 'code' && !!row.pickup_from && !!row.pickup_to && row.pickup_to < row.pickup_from) ||
      (!!row.valid_from && !!row.valid_to && row.valid_to < row.valid_from)
    if (bad) { setMsg({ ok: false, text: t('errors.values') }); return }
    setBusy(true); setMsg(null)
    const res = draft.id
      ? await supabase.from('discounts').update({ ...row, updated_at: new Date().toISOString() }).eq('id', draft.id).eq('company_id', companyId).select('id')
      : await supabase.from('discounts').insert(row).select('id')
    setBusy(false)
    if (res.error?.code === '23505') { setMsg({ ok: false, text: t('errors.codeTaken') }); return }
    if (res.error || !res.data?.length) { setMsg({ ok: false, text: t('errors.save') }); return }
    setDraft(null)
    setMsg({ ok: true, text: t('saved') })
    load()
  }

  const setActive = async (d: Discount, active: boolean) => {
    const { error } = await supabase.from('discounts').update({ active, updated_at: new Date().toISOString() }).eq('id', d.id).eq('company_id', companyId)
    if (error) setMsg({ ok: false, text: t('errors.save') })
    load()
  }

  const remove = async (id: string) => {
    setConfirmDelete(null)
    const { error } = await supabase.from('discounts').delete().eq('id', id).eq('company_id', companyId)
    setMsg(error ? { ok: false, text: t('errors.save') } : { ok: true, text: t('deleted') })
    load()
  }

  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  const set = (patch: Partial<Draft>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setMsg(null) }

  return (
    <section id="discounts-section" data-testid="discounts-section" data-loaded={loaded ? 'true' : 'false'}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid rgb(var(--border))' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h2>
        <p style={{ fontSize: 14, color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0', lineHeight: 1.5 }}>{t('helper')}</p>
        {!onlineBooking && (
          <p data-testid="discounts-addon-note" style={{ fontSize: 13, color: 'rgb(var(--warning))', margin: 'var(--space-2) 0 0' }}>{t('addonNote')}</p>
        )}
      </div>
      <div style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        {loaded && list.length === 0 && !draft && <p data-testid="discounts-empty" style={{ margin: 0, color: 'rgb(var(--muted))', fontSize: 14 }}>{t('empty')}</p>}

        {list.map((d) => (
          <div key={d.id} data-testid={`discount-row-${d.id}`} data-active={d.active ? 'true' : 'false'}
            style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', opacity: d.active ? 1 : 0.6 }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{d.name} <span style={{ color: 'rgb(var(--success))' }}>{valueText(d)}</span></div>
              <div style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t(`kind.${d.kind}`)} · {summary(d)}</div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={d.active} disabled={!isAdmin} data-testid={`discount-active-${d.id}`} onChange={(e) => setActive(d, e.target.checked)} />
              {t('active')}
            </label>
            {isAdmin && (
              <>
                <button type="button" className="btn btn-secondary" data-testid={`discount-edit-${d.id}`} onClick={() => { edit(d); setMsg(null) }} style={{ minHeight: 40 }}>{t('edit')}</button>
                {confirmDelete === d.id
                  ? <button {...hint(tHint('discountDelete'))} type="button" className="btn btn-secondary" data-testid={`discount-delete-confirm-${d.id}`} onClick={() => remove(d.id)} style={{ minHeight: 40, color: 'rgb(var(--danger))' }}>{t('confirmDelete')}</button>
                  : <button type="button" className="btn btn-secondary" data-testid={`discount-delete-${d.id}`} onClick={() => setConfirmDelete(d.id)} style={{ minHeight: 40 }}>{t('delete')}</button>}
              </>
            )}
          </div>
        ))}

        {isAdmin && !draft && (
          <div><button type="button" className="btn btn-primary" data-testid="discount-add" onClick={() => { setDraft({ ...EMPTY }); setMsg(null) }}>{t('add')}</button></div>
        )}

        {draft && (
          <div data-testid="discount-form" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', background: 'rgb(var(--muted) / 0.04)' }}>
            <label style={field}>{t('name')}
              <input className="input" value={draft.name} maxLength={80} placeholder={t('namePlaceholder')} data-testid="discount-name" onChange={(e) => set({ name: e.target.value })} />
            </label>
            <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <label style={field}>{t('kindLabel')}
                <select className="input" value={draft.kind} data-testid="discount-kind" onChange={(e) => { const kind = e.target.value as Kind; set({ kind, ...(kind === 'code' && !draft.id ? { min_nights: '' } : {}) }) }}>
                  {KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
                </select>
              </label>
              <label style={field}>{t('valueType')}
                <select className="input" value={draft.value_type} data-testid="discount-type" onChange={(e) => set({ value_type: e.target.value as 'percent' | 'amount' })}>
                  <option value="percent">{t('percent')}</option>
                  <option value="amount">{t('amount', { currency })}</option>
                </select>
              </label>
              <label style={field}>{t('value')}
                <input className="input" type="number" min={0.5} step={draft.value_type === 'percent' ? 0.5 : 1} max={draft.value_type === 'percent' ? 50 : undefined}
                  value={draft.value} data-testid="discount-value" style={{ width: 120 }} onChange={(e) => set({ value: e.target.value })} />
              </label>
            </div>

            {draft.kind === 'long_stay' && (
              <label style={field}>{t('minNights')}
                <input className="input" type="number" min={1} value={draft.min_nights} data-testid="discount-min-nights" style={{ width: 120 }} onChange={(e) => set({ min_nights: e.target.value })} />
              </label>
            )}
            {draft.kind === 'early_booking' && (
              <label style={field}>{t('minDaysAhead')}
                <input className="input" type="number" min={0} value={draft.min_days_ahead} data-testid="discount-min-days" style={{ width: 120 }} onChange={(e) => set({ min_days_ahead: e.target.value })} />
              </label>
            )}
            {draft.kind === 'last_minute' && (
              <label style={field}>{t('maxDaysAhead')}
                <input className="input" type="number" min={0} value={draft.max_days_ahead} data-testid="discount-max-days" style={{ width: 120 }} onChange={(e) => set({ max_days_ahead: e.target.value })} />
              </label>
            )}
            {draft.kind === 'code' && (
              <>
                <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                  <label style={field}>{t('code')}
                    <input className="input" value={draft.code} maxLength={30} data-testid="discount-code" placeholder="SUMMER10" autoComplete="off"
                      style={{ width: 180, textTransform: 'uppercase' }} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/\s/g, '') })} />
                  </label>
                  <label style={field}>{t('maxUses')}
                    <input className="input" type="number" min={1} value={draft.max_uses} data-testid="discount-max-uses" style={{ width: 120 }} onChange={(e) => set({ max_uses: e.target.value })} />
                  </label>
                  <label style={field}>{t('minNightsOptional')}
                    <input className="input" type="number" min={1} value={draft.min_nights} data-testid="discount-min-nights" style={{ width: 120 }} onChange={(e) => set({ min_nights: e.target.value })} />
                  </label>
                </div>
                <span style={{ fontSize: 13, color: 'rgb(var(--muted))', marginTop: -8 }}>{t('codeHelper')}</span>
                <fieldset data-testid="discount-trips" style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <legend style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>{t('tripsTitle')}</legend>
                  <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('tripsHelper')}</span>
                  <span style={{ fontSize: 14 }}>{t('seasons')}</span>
                  {seasons.length === 0
                    ? <span data-testid="discount-no-seasons" style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('noSeasons')}</span>
                    : (
                      <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                        {seasons.map((x) => (
                          <label key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, minHeight: 36 }}>
                            <input type="checkbox" data-testid={`discount-season-${x.id}`} checked={draft.season_ids.includes(x.id)}
                              onChange={(e) => set({ season_ids: e.target.checked ? [...draft.season_ids, x.id] : draft.season_ids.filter((y) => y !== x.id) })} />
                            {x.name}
                          </label>
                        ))}
                      </div>
                    )}
                  <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                    <label style={field}>{t('pickupFrom')}
                      <input className="input" type="date" value={draft.pickup_from} data-testid="discount-pickup-from" data-date-range="discount-pickup" onChange={(e) => set({ pickup_from: e.target.value })} />
                    </label>
                    <label style={field}>{t('pickupTo')}
                      <input className="input" type="date" value={draft.pickup_to} data-testid="discount-pickup-to" data-date-range="discount-pickup" onChange={(e) => set({ pickup_to: e.target.value })} />
                    </label>
                  </div>
                </fieldset>
              </>
            )}
            {draft.kind === 'dates' && (
              <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                <label style={field}>{t('pickupFrom')}
                  <input className="input" type="date" value={draft.pickup_from} data-testid="discount-pickup-from" data-date-range="discount-pickup" onChange={(e) => set({ pickup_from: e.target.value })} />
                </label>
                <label style={field}>{t('pickupTo')}
                  <input className="input" type="date" value={draft.pickup_to} data-testid="discount-pickup-to" data-date-range="discount-pickup" onChange={(e) => set({ pickup_to: e.target.value })} />
                </label>
              </div>
            )}

            <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <legend style={{ fontSize: 14, marginBottom: 4 }}>{t('vans')}</legend>
              <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('vansHelper')}</span>
              <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                {vehicles.map((v) => (
                  <label key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, minHeight: 36 }}>
                    <input type="checkbox" data-testid={`discount-vehicle-${v.id}`} checked={draft.vehicle_ids.includes(v.id)}
                      onChange={(e) => set({ vehicle_ids: e.target.checked ? [...draft.vehicle_ids, v.id] : draft.vehicle_ids.filter((x) => x !== v.id) })} />
                    {v.name}
                  </label>
                ))}
              </div>
            </fieldset>

            <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <label style={field}>{t('validFrom')}
                <input className="input" type="date" value={draft.valid_from} data-testid="discount-valid-from" data-date-range="discount-valid" onChange={(e) => set({ valid_from: e.target.value })} />
              </label>
              <label style={field}>{t('validTo')}
                <input className="input" type="date" value={draft.valid_to} data-testid="discount-valid-to" data-date-range="discount-valid" onChange={(e) => set({ valid_to: e.target.value })} />
              </label>
            </div>
            <span style={{ fontSize: 13, color: 'rgb(var(--muted))', marginTop: -8 }}>{t('validHelper')}</span>

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
              <input type="checkbox" checked={draft.active} data-testid="discount-form-active" onChange={(e) => set({ active: e.target.checked })} />
              {t('active')}
            </label>

            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" disabled={busy} data-testid="discount-save" onClick={save}>{t('save')}</button>
              <button type="button" className="btn btn-secondary" disabled={busy} data-testid="discount-cancel" onClick={() => { setDraft(null); setMsg(null) }}>{t('cancel')}</button>
            </div>
          </div>
        )}

        <p className="helper-text" style={{ margin: 0 }}>{t('note')}</p>
        {msg && <span role="status" data-testid="discounts-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </section>
  )
}
