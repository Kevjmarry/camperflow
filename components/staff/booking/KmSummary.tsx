'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'

// Pricing rules (migration 192): km driven against the booking's allowance, on the return
// checklist. The allowance and price come from get_booking_km_terms (staff of the booking's
// company); km driven is worked out here from the readings on screen, so it updates while typing.
// Shows nothing offline, without both readings, or when the booking has no km rules.

export type KmTermsRow = {
  unlimited: boolean; by_extra: boolean; allowance: number | null; extra_km_price: number | null; currency: string
  handover_km: number | null; return_km: number | null; driven: number | null; over_km: number | null; over_cost: number | null
}

export function useBookingKmTerms(bookingId: string | null | undefined, version = 0): KmTermsRow | null {
  const supabase = useMemo(() => createClient(), [])
  const [terms, setTerms] = useState<KmTermsRow | null>(null)
  useEffect(() => {
    if (!bookingId) return
    let alive = true
    supabase.rpc('get_booking_km_terms', { p_booking_id: bookingId }).then(({ data, error }) => {
      if (!alive || error || !data) return
      const r = data as Record<string, unknown>
      const n = (v: unknown) => (v == null ? null : Number(v))
      setTerms({
        unlimited: !!r.unlimited, by_extra: !!r.by_extra, allowance: n(r.allowance), extra_km_price: n(r.extra_km_price),
        currency: String(r.currency ?? 'EUR'), handover_km: n(r.handover_km), return_km: n(r.return_km),
        driven: n(r.driven), over_km: n(r.over_km), over_cost: n(r.over_cost),
      })
    })
    return () => { alive = false }
  }, [supabase, bookingId, version])
  return terms
}

export default function KmSummary({ bookingId, handoverKm, returnKm }: {
  bookingId: string | null | undefined; handoverKm: string; returnKm: string
}) {
  const t = useTranslations('kmSummary')
  const locale = useLocale()
  const terms = useBookingKmTerms(bookingId)
  const hand = Number.parseInt(handoverKm, 10)
  const ret = Number.parseInt(returnKm, 10)
  if (!terms || !Number.isFinite(hand) || !Number.isFinite(ret) || ret < hand) return null
  if (terms.unlimited && terms.extra_km_price == null && !terms.by_extra) return null
  const driven = ret - hand
  const over = terms.unlimited || terms.allowance == null ? 0 : Math.max(0, driven - terms.allowance)
  const cost = over > 0 && terms.extra_km_price != null ? Math.round(over * terms.extra_km_price * 100) / 100 : null
  const km = (v: number) => `${v.toLocaleString(locale)} km`
  const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14 }

  return (
    <div data-testid="km-summary" data-over={over} data-cost={cost ?? ''}
      style={{ marginTop: 12, padding: 12, border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={row}><span>{t('driven')}</span><strong data-testid="km-driven">{km(driven)}</strong></div>
      <div style={row}>
        <span>{t('included')}</span>
        <strong>{terms.unlimited ? t(terms.by_extra ? 'unlimitedExtra' : 'unlimited') : km(terms.allowance ?? 0)}</strong>
      </div>
      {over > 0 && (
        <div style={{ ...row, color: 'rgb(var(--danger))' }} data-testid="km-over">
          <span>{t('over', { km: km(over) })}</span>
          <strong>{cost != null ? formatMoney(cost, terms.currency, locale) : t('noPrice')}</strong>
        </div>
      )}
      {over > 0 && cost != null && <p style={{ margin: 0, fontSize: 12, color: 'rgb(var(--muted))' }}>{t('depositHint')}</p>}
    </div>
  )
}
