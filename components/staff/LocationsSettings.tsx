'use client'

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Migration 194, on Company settings → Company: the company's pickup sites and the one-way price for
// each pair. With one site nothing changes anywhere; adding a second one first saves the company's
// current address as site 1. A pair without a price = one-way not offered. Managers save (RLS);
// every query is scoped to the company.

type Site = { id: string; name: string; address: string; map_link: string; pickup_time: string; return_time: string; active: boolean; sort_order: number }
type Draft = Omit<Site, 'id' | 'sort_order'>

const EMPTY: Draft = { name: '', address: '', map_link: '', pickup_time: '', return_time: '', active: true }
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const key = (from: string, to: string) => `${from}>${to}`

interface Props {
  companyId: string
  isAdmin: boolean
  companyName: string
  companyAddress: string
  pickupPlace?: string // "Pickup and return place" (company_settings.contract_pickup_place): wins over the company address
  companyMapLink: string
}

export default function LocationsSettings({ companyId, isAdmin, companyName, companyAddress, pickupPlace = '', companyMapLink }: Props) {
  const place = pickupPlace.trim() || companyAddress.trim()
  const t = useTranslations('locations')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const supabase = useMemo(() => createClient(), [])
  const [sites, setSites] = useState<Site[]>([])
  const [fees, setFees] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [adding, setAdding] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const [{ data: s }, { data: f }] = await Promise.all([
      supabase.from('company_locations').select('id, name, address, map_link, pickup_time, return_time, active, sort_order')
        .eq('company_id', companyId).order('sort_order').order('name'),
      supabase.from('company_location_fees').select('from_location_id, to_location_id, fee').eq('company_id', companyId),
    ])
    const hhmm = (v: unknown) => (typeof v === 'string' ? v.slice(0, 5) : '')
    setSites(((s ?? []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id), name: String(r.name ?? ''), address: String(r.address ?? ''), map_link: String(r.map_link ?? ''),
      pickup_time: hhmm(r.pickup_time), return_time: hhmm(r.return_time), active: r.active !== false, sort_order: Number(r.sort_order) || 0,
    })))
    setFees(Object.fromEntries(((f ?? []) as { from_location_id: string; to_location_id: string; fee: number }[])
      .map((r) => [key(r.from_location_id, r.to_location_id), String(Number(r.fee))])))
    setLoaded(true)
  }, [supabase, companyId])

  useEffect(() => { void load() }, [load])

  const problem = (d: Draft): string | null => {
    if (!d.name.trim() || d.name.trim().length > 80) return t('errors.name')
    if (d.address.length > 300) return t('errors.address')
    if (d.map_link.trim() && !/^https?:\/\/\S+$/i.test(d.map_link.trim())) return t('errors.mapLink')
    if ((d.pickup_time && !TIME_RE.test(d.pickup_time)) || (d.return_time && !TIME_RE.test(d.return_time))) return t('errors.time')
    return null
  }
  const row = (d: Draft) => ({
    name: d.name.trim(), address: d.address.trim() || null, map_link: d.map_link.trim() || null,
    pickup_time: d.pickup_time || null, return_time: d.return_time || null, active: d.active,
  })

  const saveSite = async (s: Site) => {
    const p = problem(s)
    if (p) { setMsg({ ok: false, text: p }); return }
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_locations').update({ ...row(s), updated_at: new Date().toISOString() })
      .eq('id', s.id).eq('company_id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: error?.code === '23505' ? t('errors.duplicate') : t('errors.save') } : { ok: true, text: t('saved') })
  }

  const addSite = async () => {
    if (!adding) return
    const p = problem(adding)
    if (p) { setMsg({ ok: false, text: p }); return }
    setBusy(true); setMsg(null)
    const inserts: Record<string, unknown>[] = []
    // First extra site: the company's current place becomes site 1, so nothing it shows today is lost.
    if (sites.length === 0) {
      inserts.push({ company_id: companyId, name: (companyName.trim() || t('firstSite')).slice(0, 80), address: place || null,
        map_link: /^https?:\/\/\S+$/i.test(companyMapLink.trim()) ? companyMapLink.trim() : null,
        // Same columns as the new site's row: in a two-row insert a missing column is sent as NULL, not its default.
        pickup_time: null, return_time: null, active: true, sort_order: 0 })
    }
    inserts.push({ company_id: companyId, ...row(adding), sort_order: Math.min(999, (sites.at(-1)?.sort_order ?? 0) + 1) })
    const { error } = await supabase.from('company_locations').insert(inserts)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.code === '23505' ? t('errors.duplicate') : t('errors.save') }); return }
    setAdding(null)
    setMsg({ ok: true, text: t('saved') })
    await load()
  }

  const removeSite = async (s: Site) => {
    if (!(await askConfirm(t('removeConfirm', { name: s.name }), { danger: true }))) return
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('company_locations').delete().eq('id', s.id).eq('company_id', companyId)
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('errors.save') }); return }
    await load()
  }

  const saveFees = async () => {
    const entries = Object.entries(fees).map(([k, v]) => ({ k, v: v.trim().replace(',', '.') }))
    if (entries.some((e) => e.v !== '' && !(/^\d{1,6}(\.\d{1,2})?$/.test(e.v) && Number(e.v) <= 100000))) {
      setMsg({ ok: false, text: t('errors.fee') }); return
    }
    setBusy(true); setMsg(null)
    const ids = new Set(sites.map((s) => s.id))
    const keep = entries.filter((e) => e.v !== '').map((e) => {
      const [from, to] = e.k.split('>')
      return { company_id: companyId, from_location_id: from, to_location_id: to, fee: Number(e.v), updated_at: new Date().toISOString() }
    }).filter((r) => ids.has(r.from_location_id) && ids.has(r.to_location_id) && r.from_location_id !== r.to_location_id)
    const drop = entries.filter((e) => e.v === '').map((e) => e.k.split('>'))
    let failed = false
    if (keep.length) {
      const { error } = await supabase.from('company_location_fees').upsert(keep, { onConflict: 'from_location_id,to_location_id' })
      failed ||= !!error
    }
    for (const [from, to] of drop) {
      const { error } = await supabase.from('company_location_fees').delete()
        .eq('company_id', companyId).eq('from_location_id', from).eq('to_location_id', to)
      failed ||= !!error
    }
    setBusy(false)
    setMsg(failed ? { ok: false, text: t('errors.save') } : { ok: true, text: t('feesSaved') })
    if (!failed) await load()
  }

  const disabled = !isAdmin || busy || !loaded
  const field: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: 'var(--space-3)' }
  const setSite = (id: string, patch: Partial<Site>) => { setSites((ss) => ss.map((s) => (s.id === id ? { ...s, ...patch } : s))); setMsg(null) }

  const fieldsFor = (d: Draft, on: (patch: Partial<Draft>) => void, testPrefix: string) => (
    <div style={grid}>
      <label style={field}>{t('fields.name')}
        <input className="input" data-testid={`${testPrefix}-name`} value={d.name} maxLength={80} disabled={disabled} onChange={(e) => on({ name: e.target.value })} />
      </label>
      <label style={field}>{t('fields.address')}
        <input className="input" data-testid={`${testPrefix}-address`} value={d.address} maxLength={300} disabled={disabled} onChange={(e) => on({ address: e.target.value })} />
      </label>
      <label style={field}>{t('fields.mapLink')}
        <input className="input" type="url" data-testid={`${testPrefix}-map`} value={d.map_link} maxLength={500} disabled={disabled} onChange={(e) => on({ map_link: e.target.value })} />
      </label>
      <label style={field}>{t('fields.pickupTime')}
        <input className="input" type="time" data-testid={`${testPrefix}-pickup-time`} value={d.pickup_time} disabled={disabled} onChange={(e) => on({ pickup_time: e.target.value })} />
      </label>
      <label style={field}>{t('fields.returnTime')}
        <input className="input" type="time" data-testid={`${testPrefix}-return-time`} value={d.return_time} disabled={disabled} onChange={(e) => on({ return_time: e.target.value })} />
      </label>
    </div>
  )

  return (
    <section id="locations" data-testid="locations-settings" data-loaded={loaded ? 'true' : 'false'} data-count={sites.length}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {confirmDialog}
      <div>
        <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
        <p className="helper-text" style={{ margin: 0 }}>{t('help')}</p>
      </div>

      {loaded && sites.length === 0 && (
        <p data-testid="locations-single" style={{ margin: 0, fontSize: 14 }}>
          {t('single', { place: place || companyName.trim() || t('firstSite') })}
        </p>
      )}

      {sites.map((s) => (
        <div key={s.id} data-testid="location-row" data-id={s.id}
          style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', opacity: s.active ? 1 : 0.7 }}>
          {fieldsFor(s, (patch) => setSite(s.id, patch), 'location')}
          <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
              <input type="checkbox" data-testid="location-active" checked={s.active} disabled={disabled} onChange={(e) => setSite(s.id, { active: e.target.checked })} />
              {t('fields.active')}
            </label>
            <button type="button" className="btn btn-secondary" data-testid="location-save" disabled={disabled} onClick={() => void saveSite(s)}>{t('save')}</button>
            <button type="button" className="btn btn-secondary" data-testid="location-remove" {...hint(tHint('locationRemove'))} disabled={disabled} onClick={() => void removeSite(s)}>{t('remove')}</button>
          </div>
        </div>
      ))}

      {isAdmin && loaded && (adding ? (
        <div data-testid="location-new" style={{ border: '1px dashed rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {sites.length === 0 && <p className="helper-text" style={{ margin: 0 }}>{t('firstNote')}</p>}
          {fieldsFor(adding, (patch) => { setAdding((a) => (a ? { ...a, ...patch } : a)); setMsg(null) }, 'location-new')}
          <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
            <button type="button" className="btn btn-primary" data-testid="location-new-save" disabled={disabled} onClick={() => void addSite()}>{t('add')}</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setAdding(null)}>{t('cancel')}</button>
          </div>
        </div>
      ) : (
        <div>
          <button type="button" className="btn btn-secondary" data-testid="location-add" disabled={disabled} onClick={() => { setAdding({ ...EMPTY }); setMsg(null) }}>
            {sites.length === 0 ? t('addSecond') : t('addSite')}
          </button>
        </div>
      ))}

      {sites.length >= 2 && (
        <div data-testid="location-fees" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <h3 style={{ fontSize: 16, margin: 0 }}>{t('feesTitle')}</h3>
          <p className="helper-text" style={{ margin: 0 }}>{t('feesHelp')}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            {sites.flatMap((a) => sites.filter((b) => b.id !== a.id).map((b) => (
              <label key={key(a.id, b.id)} data-testid="location-fee" data-from={a.id} data-to={b.id}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', fontSize: 14 }}>
                <span style={{ minWidth: 220 }}>{t('pair', { from: a.name, to: b.name })}</span>
                <input className="input" inputMode="decimal" data-testid="location-fee-input" style={{ width: 120 }} disabled={disabled}
                  placeholder={t('notOffered')} value={fees[key(a.id, b.id)] ?? ''}
                  onChange={(e) => { setFees((f) => ({ ...f, [key(a.id, b.id)]: e.target.value })); setMsg(null) }} />
              </label>
            )))}
          </div>
          <div>
            <button type="button" className="btn btn-primary" data-testid="location-fees-save" disabled={disabled} onClick={() => void saveFees()}>{t('saveFees')}</button>
          </div>
        </div>
      )}

      {msg && (
        <p role="status" data-testid="locations-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ margin: 0, fontSize: 14, color: msg.ok ? 'rgb(var(--success, 22 163 74))' : 'rgb(var(--danger, 220 38 38))' }}>{msg.text}</p>
      )}
    </section>
  )
}
