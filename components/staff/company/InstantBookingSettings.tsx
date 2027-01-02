'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { useCompanyAddon } from '@/components/staff/useCompanyAddon'
import { useSectionSave } from './SaveRegistry'

// Instant booking with a deposit (migration 189, Kevin 2026-12-15), on Company → Payments under
// guest payments. The widget shows "Book now" instead of "Request booking" for all or chosen vans;
// the guest pays the deposit by card on the company's own Stripe account and the booking is
// confirmed at once. Works only with Online booking, guest payments + card on and Stripe connected:
// until then the switch is off and the box says what's missing. Saves with the page's one Save.
// Scoped to the company (RLS: managers write company_settings).

type Form = { on: boolean; allVans: boolean; vans: string[]; type: 'percent' | 'fixed' | 'full'; value: string; minDays: string }
type Needs = { addon: boolean; requests: boolean; payments: boolean; card: boolean; connect: boolean }

export default function InstantBookingSettings({ companyId, isAdmin, locale }: { companyId: string; isAdmin: boolean; locale: string }) {
  const t = useTranslations('instantBooking')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const addon = useCompanyAddon('online_booking')
  const [f, setF] = useState<Form | null>(null)
  const [base, setBase] = useState('')
  const [needs, setNeeds] = useState<Omit<Needs, 'addon'> | null>(null)
  const [vehicles, setVehicles] = useState<{ id: string; name: string }[]>([])
  const [currency, setCurrency] = useState('EUR')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    Promise.all([
      supabase.from('company_settings')
        .select('instant_booking_enabled, instant_booking_vehicle_ids, instant_deposit_type, instant_deposit_value, instant_min_days, booking_requests_enabled, payments_enabled, payment_card_enabled, booking_currency')
        .eq('id', companyId).maybeSingle(),
      supabase.from('companies').select('stripe_connect_status').eq('id', companyId).maybeSingle(),
      supabase.from('vehicles').select('id, name, retired_at').eq('company_id', companyId).order('name'),
    ]).then(([s, c, v]) => {
      if (!alive || !s.data) return
      const r = s.data as Record<string, unknown>
      const ids = Array.isArray(r.instant_booking_vehicle_ids) ? (r.instant_booking_vehicle_ids as string[]) : null
      const form: Form = {
        on: r.instant_booking_enabled === true, allVans: ids === null, vans: ids ?? [],
        type: (['percent', 'fixed', 'full'].includes(String(r.instant_deposit_type)) ? r.instant_deposit_type : 'percent') as Form['type'],
        value: r.instant_deposit_value == null ? '30' : String(Number(r.instant_deposit_value)),
        minDays: String(r.instant_min_days ?? 0),
      }
      setF(form); setBase(JSON.stringify(form))
      setNeeds({
        requests: r.booking_requests_enabled === true, payments: r.payments_enabled === true, card: r.payment_card_enabled === true,
        connect: (c.data as { stripe_connect_status?: string } | null)?.stripe_connect_status === 'active',
      })
      setCurrency(String(r.booking_currency || 'EUR'))
      setVehicles(((v.data ?? []) as { id: string; name: string; retired_at: string | null }[]).filter((x) => !x.retired_at).map(({ id, name }) => ({ id, name })))
    })
    return () => { alive = false }
  }, [supabase, companyId])

  const dirty = !!f && JSON.stringify(f) !== base
  useSectionSave('instant-booking', isAdmin && dirty, save)

  if (!f || !needs || addon === null) return <div id="instant-booking" data-testid="instant-booking" data-loaded="false" />
  const all: Needs = { addon, ...needs }
  const missing = (Object.keys(all) as (keyof Needs)[]).filter((k) => !all[k])
  const ready = missing.length === 0
  const ro = !isAdmin || busy
  const set = (patch: Partial<Form>) => { setF({ ...f, ...patch }); setMsg(null) }

  async function save(): Promise<boolean> {
    if (!f) return true
    setMsg(null)
    const value = Number(f.value.replace(',', '.'))
    if (f.type !== 'full' && !(value > 0 && value <= 1000000 && (f.type !== 'percent' || value <= 100))) { setMsg({ ok: false, text: t('errors.deposit') }); return false }
    const minDays = Number(f.minDays)
    if (!Number.isInteger(minDays) || minDays < 0 || minDays > 365) { setMsg({ ok: false, text: t('errors.minDays') }); return false }
    if (f.on && !f.allVans && f.vans.length === 0) { setMsg({ ok: false, text: t('errors.vans') }); return false }
    setBusy(true)
    const saved = JSON.stringify(f)
    const { data, error } = await supabase.from('company_settings').update({
      instant_booking_enabled: f.on,
      instant_booking_vehicle_ids: f.allVans ? null : f.vans,
      instant_deposit_type: f.type,
      instant_deposit_value: f.type === 'full' ? 100 : value,
      instant_min_days: minDays,
    }).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('errors.save') }); return false }
    setBase(saved)
    setMsg({ ok: true, text: t('saved') })
    return true
  }

  const links: Record<keyof Needs, string> = {
    addon: `/${locale}/staff/settings/billing#your-plan-addons`,
    requests: `/${locale}/staff/addons`,
    payments: '#payments', card: '#payments', connect: '#payments',
  }
  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }
  const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-2)', alignItems: 'center', fontSize: 14, minHeight: 32 }

  return (
    <div id="instant-booking" data-testid="instant-booking" data-loaded="true" data-ready={ready ? 'true' : 'false'} data-dirty={dirty ? 'true' : 'false'}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)' }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>{t('title')}</h3>
      <p style={{ margin: 0, fontSize: 14, color: 'rgb(var(--muted))' }}>{t('help')}</p>

      {!ready && (
        <div role="note" data-testid="instant-missing" style={{ padding: 'var(--space-3)', borderRadius: 'var(--radius)', background: 'rgb(var(--warning) / 0.12)', border: '1px solid rgb(var(--warning) / 0.4)', fontSize: 14 }}>
          <p style={{ margin: '0 0 6px' }}>{t('needsTitle')}</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {missing.map((k) => (
              <li key={k} data-testid={`instant-missing-${k}`}><a href={links[k]} {...hint(th('stInstantNeed'))}>{t(`needs.${k}`)}</a></li>
            ))}
          </ul>
        </div>
      )}

      <label style={row}>
        <input type="checkbox" checked={f.on} disabled={ro || (!ready && !f.on)} data-testid="instant-on" onChange={(e) => set({ on: e.target.checked })} style={{ width: 18, height: 18 }} />
        <span>{t('switch')}</span>
      </label>

      {f.on && (<>
        <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <legend style={{ fontSize: 14, fontWeight: 600, padding: 0, marginBottom: 4 }}>{t('vans')}</legend>
          <label style={row}>
            <input type="radio" name="instant-vans" checked={f.allVans} disabled={ro} data-testid="instant-vans-all" onChange={() => set({ allVans: true })} />
            <span>{t('vansAll')}</span>
          </label>
          <label style={row}>
            <input type="radio" name="instant-vans" checked={!f.allVans} disabled={ro} data-testid="instant-vans-chosen" onChange={() => set({ allVans: false })} />
            <span>{t('vansChosen')}</span>
          </label>
          {!f.allVans && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 'var(--space-5)' }}>
              {vehicles.map((v) => (
                <label key={v.id} style={row}>
                  <input type="checkbox" checked={f.vans.includes(v.id)} disabled={ro} data-testid={`instant-van-${v.id}`}
                    onChange={(e) => set({ vans: e.target.checked ? [...f.vans, v.id] : f.vans.filter((x) => x !== v.id) })} />
                  <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{v.name}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          <label style={{ ...field, flex: '1 1 180px', minWidth: 0 }}>
            <span>{t('deposit')}</span>
            <select className="input" value={f.type} disabled={ro} data-testid="instant-deposit-type" onChange={(e) => set({ type: e.target.value as Form['type'] })}>
              <option value="percent">{t('depositPercent')}</option>
              <option value="fixed">{t('depositFixed', { currency })}</option>
              <option value="full">{t('depositFull')}</option>
            </select>
          </label>
          {f.type !== 'full' && (
            <label style={{ ...field, flex: '1 1 120px', minWidth: 0 }}>
              <span>{f.type === 'percent' ? t('valuePercent') : t('valueFixed', { currency })}</span>
              <input className="input" type="number" min={0} step="0.01" inputMode="decimal" value={f.value} disabled={ro} data-testid="instant-deposit-value"
                onChange={(e) => set({ value: e.target.value })} />
            </label>
          )}
          <label style={{ ...field, flex: '1 1 160px', minWidth: 0 }}>
            <span>{t('minDays')}</span>
            <input className="input" type="number" min={0} max={365} step={1} inputMode="numeric" value={f.minDays} disabled={ro} data-testid="instant-min-days"
              onChange={(e) => set({ minDays: e.target.value })} />
          </label>
        </div>
        <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('minDaysHelp')}</p>
        <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('rest')}</p>
        <p data-testid="instant-refund-note" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('refunds')}</p>
      </>)}

      {msg && <span role="status" data-testid="instant-msg" data-ok={msg.ok ? 'true' : 'false'} style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
