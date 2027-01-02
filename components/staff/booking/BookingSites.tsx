'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { BOOKING_TOTAL_CHANGED, loadEarnings } from '@/lib/finance/bookingTotal'
import { hint } from '@/lib/ui/hint'

// Migration 194, on the booking page: the pickup and return sites. Staff can change them; the
// one-way fee for the new pair is suggested and stored with the booking, but the booking price is
// never changed automatically. Hidden for companies with fewer than 2 sites (unless the booking has
// sites). Scoped to the company; RLS does the rest.
// 2026-12-17: a note when the van's home site isn't the pickup site (it has to be moved there), and,
// when the price is fixed (confirmed from a request or agreed), the new one-way fee is offered as
// "Add to the price" (managers) instead of being left out silently.

interface Props {
  bookingId: string; companyId: string; canManage?: boolean
  /** Speed (Kevin 2026-12-25): what the booking page already read (booking sites, the van's home site,
   *  currency); without it the card reads them. The site list and fees are always read here. */
  preload?: { pickupLocationId: string | null; returnLocationId: string | null; oneWayFee: number | null; vanHome: string | null; currency: string | null }
}

const round2 = (n: number) => Math.round(n * 100) / 100

export default function BookingSites({ bookingId, companyId, canManage = false, preload }: Props) {
  const t = useTranslations('locations.booking')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [sites, setSites] = useState<{ id: string; name: string }[]>([])
  const [fees, setFees] = useState<{ from_location_id: string; to_location_id: string; fee: number }[]>([])
  const [payNote, setPayNote] = useState(false) // 238: open payment requests were made before a fee change
  const [saved, setSaved] = useState<{ pickup: string; ret: string; fee: number | null }>({ pickup: '', ret: '', fee: null })
  const [pickup, setPickup] = useState('')
  const [ret, setRet] = useState('')
  const [editing, setEditing] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [currency, setCurrency] = useState('EUR')
  const [state, setState] = useState<'' | 'saving' | 'saved' | 'error'>('')
  const [vanHome, setVanHome] = useState<string | null>(null)
  const [offer, setOffer] = useState<{ fee: number; price: number } | null>(null)
  const [offerState, setOfferState] = useState<'' | 'saving' | 'done' | 'error'>('')
  const [newPrice, setNewPrice] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    Promise.all([
      supabase.from('company_locations').select('id, name').eq('company_id', companyId).order('sort_order').order('name'),
      supabase.from('company_location_fees').select('from_location_id, to_location_id, fee').eq('company_id', companyId),
      preload
        ? Promise.resolve({ data: { pickup_location_id: preload.pickupLocationId, return_location_id: preload.returnLocationId, one_way_fee: preload.oneWayFee, vehicle: { home_location_id: preload.vanHome } } })
        : supabase.from('bookings').select('pickup_location_id, return_location_id, one_way_fee, vehicle:vehicles(home_location_id)').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
      preload
        ? Promise.resolve({ data: { booking_currency: preload.currency } })
        : supabase.from('company_settings').select('booking_currency').eq('id', companyId).maybeSingle(),
    ]).then(([{ data: s }, { data: f }, { data: b }, { data: cs }]) => {
      if (!alive) return
      setCurrency((cs as { booking_currency?: string | null } | null)?.booking_currency || 'EUR')
      const row = b as { pickup_location_id: string | null; return_location_id: string | null; one_way_fee: number | null; vehicle?: { home_location_id: string | null } | { home_location_id: string | null }[] | null } | null
      const van = Array.isArray(row?.vehicle) ? row?.vehicle[0] : row?.vehicle
      setVanHome(van?.home_location_id ?? null)
      setSites((s ?? []) as { id: string; name: string }[])
      setFees(((f ?? []) as { from_location_id: string; to_location_id: string; fee: number }[]).map((x) => ({ ...x, fee: Number(x.fee) })))
      const cur = { pickup: row?.pickup_location_id ?? '', ret: row?.return_location_id ?? '', fee: row?.one_way_fee != null ? Number(row.one_way_fee) : null }
      setSaved(cur); setPickup(cur.pickup); setRet(cur.ret)
      setLoaded(true)
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the page's data is for the first load only
  }, [supabase, companyId, bookingId])

  if (!loaded || (sites.length < 2 && !saved.pickup && !saved.ret)) return null

  const nameOf = (id: string) => sites.find((s) => s.id === id)?.name ?? '–'
  const money = (n: number) => formatMoney(n, currency, locale)
  const pairFee = (from: string, to: string): number | null =>
    !from || !to || from === to ? null : fees.find((x) => x.from_location_id === from && x.to_location_id === to)?.fee ?? null
  const suggested = pairFee(pickup, ret)
  const oneWay = !!pickup && !!ret && pickup !== ret
  // The van lives at another site: it has to be brought to the pickup site first.
  const shownPickup = editing ? pickup : saved.pickup
  const vanElsewhere = !!vanHome && !!shownPickup && vanHome !== shownPickup && sites.some((x) => x.id === vanHome)

  const save = async () => {
    setState('saving'); setOffer(null); setOfferState('')
    const pairChanged = pickup !== saved.pickup || ret !== saved.ret
    const { data, error } = await supabase.from('bookings')
      .update({ pickup_location_id: pickup || null, return_location_id: ret || null, one_way_fee: oneWay ? suggested : null })
      .eq('id', bookingId).eq('company_id', companyId).select('id')
    if (error || !data?.length) { setState('error'); return }
    setSaved({ pickup, ret, fee: oneWay ? suggested : null })
    setState('saved'); setEditing(false)
    window.dispatchEvent(new Event(BOOKING_TOTAL_CHANGED)) // the one-way fee can change the total
    // 238: the draft contract follows by itself (database); open payment requests don't.
    const feeChanged = (oneWay ? suggested : null) !== saved.fee
    if (feeChanged) {
      const { count } = await supabase.from('booking_payments').select('id', { count: 'exact', head: true })
        .eq('booking_id', bookingId).eq('company_id', companyId).in('status', ['requested', 'partly_paid'])
      setPayNote((count ?? 0) > 0)
    } else setPayNote(false)
    // A fixed price (confirmed from a request, or agreed) doesn't take the fee by itself: offer it.
    if (oneWay && suggested != null && suggested > 0 && pairChanged) {
      const e = await loadEarnings(supabase, companyId, '', '', bookingId).catch(() => null)
      const r = e?.rows.find((x) => x.id === bookingId)
      if (r && (r.source === 'confirmed' || r.source === 'agreed') && r.amount != null) setOffer({ fee: suggested, price: r.amount })
    }
  }

  const addFee = async () => {
    if (!offer) return
    setOfferState('saving')
    const price = round2(offer.price + offer.fee)
    const { data, error } = await supabase.from('bookings').update({ agreed_price: price })
      .eq('id', bookingId).eq('company_id', companyId).select('id')
    if (error || !data?.length) { setOfferState('error'); return }
    setNewPrice(price); setOfferState('done')
    window.dispatchEvent(new Event(BOOKING_TOTAL_CHANGED))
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
          <button type="button" className="btn btn-secondary" data-testid="booking-sites-edit" {...hint(tHint('bkSitesChange'))} onClick={() => setEditing(true)}>{t('change')}</button>
        )}
      </div>
      {vanElsewhere && (
        <p data-testid="booking-sites-van-elsewhere" role="note" style={{ margin: 0, fontSize: 13, padding: '6px 10px', borderRadius: 'var(--radius-sm)', background: 'rgb(var(--warning) / 0.12)', color: 'rgb(var(--text))' }}>
          {t('vanElsewhere', { home: nameOf(vanHome!), pickup: nameOf(shownPickup) })}
        </p>
      )}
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
      {state === 'saved' && payNote && <p role="note" data-testid="booking-sites-check-payments" style={{ margin: 0, fontSize: 13, padding: '6px 10px', borderRadius: 'var(--radius-sm)', background: 'rgb(var(--warning) / 0.12)', color: 'rgb(var(--text))' }}>{t('checkPayments')}</p>}
      {offer && (
        <div data-testid="booking-sites-fee-offer" data-fee={offer.fee} data-state={offerState}
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)', fontSize: 13 }}>
          {offerState === 'done' && newPrice != null
            ? <span role="status">{t('feeAdded', { price: money(newPrice) })}</span>
            : <>
                <span>{t('feeNotInPrice', { price: money(offer.price), fee: money(offer.fee) })}</span>
                {canManage && (
                  <button {...hint(tHint('sitesAddFee'))} type="button" className="btn btn-secondary" data-testid="booking-sites-add-fee" disabled={offerState === 'saving'}
                    onClick={() => void addFee()}>{t('addFee', { fee: money(offer.fee) })}</button>
                )}
                {offerState === 'error' && <span role="status" style={{ color: 'rgb(var(--danger))' }}>{t('addFeeFailed')}</span>}
              </>}
        </div>
      )}
      {state === 'error' && <p role="status" data-testid="booking-sites-msg" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--danger))' }}>{t('error')}</p>}
    </div>
  )
}
