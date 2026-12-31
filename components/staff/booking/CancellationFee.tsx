'use client'

import { useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { loadEarnings, BOOKING_TOTAL_CHANGED } from '@/lib/finance/bookingTotal'
import { formatMoney, round2 } from '@/lib/booking/pricing'
import { cancellationFee, cancellationRow, cancellationTiers, daysBeforePickup, type CancellationTier } from '@/lib/booking/cancellation'

// Migration 193: when staff set a booking to Cancelled, the company's cancellation scale gives the
// fee (days before pickup, company date) and a suggested refund of what was paid (deposits aside).
// A suggestion only: nothing is refunded or saved here; staff use Payments. Reads under RLS,
// scoped to the company. Migration 199: a row can keep a fixed amount, and a % row can leave
// fees and packages out (they are refunded in full).

export default function CancellationFee({ bookingId, companyId }: { bookingId: string; companyId: string }) {
  const t = useTranslations('cancellationFee')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const reload = () => setVersion((v) => v + 1)
    window.addEventListener(BOOKING_TOTAL_CHANGED, reload)
    return () => window.removeEventListener(BOOKING_TOTAL_CHANGED, reload)
  }, [])
  const [data, setData] = useState<{ tiers: CancellationTier[]; currency: string; total: number | null; feesAndPackages: number; today: string; pickupDate: string | null; paid: number } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const [{ data: s }, earnings, { data: pays }, { data: lines }] = await Promise.all([
        supabase.from('company_settings').select('cancellation_tiers, booking_currency').eq('id', companyId).maybeSingle(),
        loadEarnings(supabase, companyId, '', '', bookingId).catch(() => null),
        supabase.from('booking_payments').select('kind, paid_amount, refunded_amount').eq('booking_id', bookingId).eq('company_id', companyId).neq('status', 'cancelled'), // 238: a released voucher is not paid
        supabase.from('booking_extras').select('amount').eq('booking_id', bookingId).eq('company_id', companyId).in('kind', ['fee', 'package']),
      ])
      if (!alive) return
      const row = earnings?.rows.find((r) => r.id === bookingId)
      const paid = ((pays ?? []) as { kind: string; paid_amount: unknown; refunded_amount: unknown }[])
        .filter((p) => p.kind !== 'deposit')
        .reduce((a, p) => a + Number(p.paid_amount ?? 0) - Number(p.refunded_amount ?? 0), 0)
      setData({
        tiers: cancellationTiers((s as { cancellation_tiers?: unknown } | null)?.cancellation_tiers),
        currency: String((s as { booking_currency?: string } | null)?.booking_currency ?? 'EUR'),
        total: row?.amount ?? null,
        feesAndPackages: round2(((lines ?? []) as { amount: unknown }[]).reduce((a, l) => a + Number(l.amount ?? 0), 0)),
        today: earnings?.today ?? appNow().toISOString().slice(0, 10),
        pickupDate: row?.pickupDate ?? null,
        paid: round2(Math.max(0, paid)),
      })
    })()
    return () => { alive = false }
  }, [supabase, bookingId, companyId, version])

  if (!data || !data.tiers.length || !data.pickupDate) return null
  const days = daysBeforePickup(data.today, data.pickupDate)
  const tier = cancellationRow(data.tiers, Math.max(0, days))
  if (!tier) return null
  const percent = tier.percent ?? null
  const fee = data.total != null ? cancellationFee(tier, data.total, data.feesAndPackages) : null
  const money = (n: number) => formatMoney(n, data.currency, locale)
  const base = data.total != null && tier.rental_only ? round2(Math.max(0, data.total - data.feesAndPackages)) : data.total
  const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14 }

  return (
    <div data-testid="cancellation-fee" data-percent={percent ?? ''} data-amount={tier.amount ?? ''} data-fee={fee ?? ''} data-refund={fee != null ? round2(Math.max(0, data.paid - fee)) : ''}
      style={{ marginTop: 8, padding: 12, border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={row}><span>{t('when', { days: Math.max(0, days) })}</span><strong>{tier.amount != null ? t('keptAmount', { amount: money(tier.amount) }) : t('kept', { percent: percent ?? 0 })}</strong></div>
      {fee != null ? (
        <>
          <div style={row}><span>{tier.rental_only ? t('feeRental', { total: money(base!) }) : t('fee', { total: money(data.total!) })}</span><strong data-testid="cancellation-fee-amount">{money(fee)}</strong></div>
          <div style={row}><span>{t('paid')}</span><strong>{money(data.paid)}</strong></div>
          {data.paid >= fee
            ? <div style={row}><span>{t('refund')}</span><strong data-testid="cancellation-refund">{money(round2(data.paid - fee))}</strong></div>
            : <div style={row}><span>{t('owed')}</span><strong data-testid="cancellation-owed">{money(round2(fee - data.paid))}</strong></div>}
        </>
      ) : <span style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('noTotal')}</span>}
      <p style={{ margin: 0, fontSize: 12, color: 'rgb(var(--muted))' }}>{t('note')}</p>
    </div>
  )
}
