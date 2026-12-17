'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { BOOKING_TOTAL_CHANGED } from '@/lib/finance/bookingTotal'

// Migration 194, on the booking page: the pickup and return sites. Staff can change them; the
// one-way fee for the new pair is suggested and stored with the booking, but the booking price is
// never changed automatically. Hidden for companies with fewer than 2 sites (unless the booking has
// sites). Scoped to the company; RLS does the rest.

interface Props { bookingId: string; companyId: string }

export default function BookingSites({ bookingId, companyId }: Props) {
  const t = useTranslations('locations.booking')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [sites, setSites] = useState<{ id: string; name: string }[]>([])
  const [fees, setFees] = useState<{ from_location_id: string; to_location_id: string; fee: number }[]>([])
  const [saved, setSaved] = useState<{ pickup: string; ret: string; fee: number | null }>({ pickup: '', ret: '', fee: null })
  const [pickup, setPickup] = useState('')
  const [ret, setRet] = useState('')
  const [editing, setEditing] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [currency, setCurrency] = useState('EUR')
  const [state, setState] = useState<'' | 'saving' | 'saved' | 'error'>('')

  useEffect(() => {
    let alive = true
    Promise.all([
      supabase.from('company_locations').select('id, name').eq('company_id', companyId).order('sort_order').order('name'),
      supabase.from('company_location_fees').select('from_location_id, to_location_id, fee').eq('company_id', companyId),
      supabase.from('bookings').select('pickup_location_id, return_location_id, one_way_fee').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
      supabase.from('company_settings').select('booking_currency').eq('id', companyId).maybeSingle(),
    ]).then(([{ data: s }, { data: f }, { data: b }, { data: cs }]) => {
      if (!alive) return
      setCurrency((cs as { booking_currency?: string | null } | null)?.booking_currency || 'EUR')
      const row = b as { pickup_location_id: string | null; return_location_id: string | null; one_way_fee: number | null } | null
      setSites((s ?? []) as { id: string; name: string }[])
      setFees(((f ?? []) as { from_location_id: string; to_location_id: string; fee: number }[]).map((x) => ({ ...x, fee: Number(x.fee) })))
      const cur = { pickup: row?.pickup_location_id ?? '', ret: row?.return_location_id ?? '', fee: row?.one_way_fee != null ? Number(row.one_way_fee) : null }
      setSaved(cur); setPickup(cur.pickup); setRet(cur.ret)
      setLoaded(true)
    })
    return () => { alive = false }
  }, [supabase, companyId, bookingId])

  if (!loaded || (sites.length < 2 && !saved.pickup && !saved.ret)) return null

  const nameOf = (id: string) => sites.find((s) => s.id === id)?.name ?? '–'
  const money = (n: number) => formatMoney(n, currency, locale)
  const pairFee = (from: string, to: string): number | null =>
    !from || !to || from === to ? null : fees.find((x) => x.from_location_id === from && x.to_location_id === to)?.fee ?? null
  const suggested = pairFee(pickup, ret)
  const oneWay = !!pickup && !!ret && pickup !== ret

  const save = async () => {
    setState('saving')
    const { data, error } = await supabase.from('bookings')
      .update({ pickup_location_id: pickup || null, return_location_id: ret || null, one_way_fee: oneWay ? suggested : null })
      .eq('id', bookingId).eq('company_id', companyId).select('id')
    if (error || !data?.length) { setState('error'); return }
    setSaved({ pickup, ret, fee: oneWay ? suggested : null })
    setState('saved'); setEditing(false)
    window.dispatchEvent(new Event(BOOKING_TOTAL_CHANGED)) // the one-way fee can change the total
  }

  const select = (value: string, on: (v: string) => void, testId: string) => (
    <select className="input" data-testid={testId} value={value} onChange={(e) => { on(e.target.value); setState('') }} style={{ width: '100%' }}>
      <option value="">{t('none')}</option>
      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  )

  return (
    <div data-testid="booking-sites" data-pickup={saved.pickup} data-return={saved.ret} data-fee={saved.fee ?? ''}
      style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 14 }} data-testid="booking-sites-summary">
          <strong>{t('title')}</strong>{' '}
          {saved.pickup || saved.ret
            ? (saved.ret && saved.ret !== saved.pickup
                ? t('oneWay', { from: nameOf(saved.pickup), to: nameOf(saved.ret) })
                : nameOf(saved.pickup || saved.ret))
            : t('notSet')}
          {saved.fee != null && saved.fee > 0 && <> · {t('fee', { fee: money(saved.fee) })}</>}
        </div>
        {!editing && sites.length > 0 && (
          <button type="button" className="btn btn-secondary" data-testid="booking-sites-edit" onClick={() => setEditing(true)}>{t('change')}</button>
        )}
      </div>
      {editing && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 'var(--space-3)' }}>
            <label className="label" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{t('pickup')}{select(pickup, setPickup, 'booking-sites-pickup')}</label>
            <label className="label" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{t('return')}{select(ret, setRet, 'booking-sites-return')}</label>
          </div>
          {oneWay && (
            <p className="helper-text" data-testid="booking-sites-suggested" data-fee={suggested ?? ''} style={{ margin: 0 }}>
              {suggested != null ? t('suggested', { fee: money(suggested) }) : t('noPairPrice')}
            </p>
          )}
          <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
            <button type="button" className="btn btn-primary" data-testid="booking-sites-save" disabled={state === 'saving'} onClick={() => void save()}>{t('save')}</button>
            <button type="button" className="btn btn-secondary" onClick={() => { setEditing(false); setPickup(saved.pickup); setRet(saved.ret); setState('') }}>{t('cancel')}</button>
          </div>
        </>
      )}
      {state === 'saved' && <p role="status" data-testid="booking-sites-msg" style={{ margin: 0, fontSize: 13 }}>{t('saved')}</p>}
      {state === 'error' && <p role="status" data-testid="booking-sites-msg" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--danger))' }}>{t('error')}</p>}
    </div>
  )
}
