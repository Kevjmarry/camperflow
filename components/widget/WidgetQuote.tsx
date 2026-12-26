'use client'

import { Fragment } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { quote, formatMoney, localName, type PricingData } from '@/lib/booking/pricing'
import { cancellationTexts } from '@/lib/booking/cancellation'

// Booking system PR 3: estimated price under the enquiry form, once a vehicle and both
// dates are chosen. Shows nothing when the company hasn't turned prices on, the vehicle has
// no price, or the dates aren't complete — the form then works exactly as before.
// PR 5: also prices the extras and package picked in the request form.

interface Props {
  pricing: PricingData | null
  vehicleId: string
  pickupDate: string
  returnDate: string
  extras?: Record<string, number>
  packageId?: string | null
  /** Extra names by catalog id, in the guest's language (extras have no name of their own). */
  extraNames?: Record<string, string>
  /** Migration 112: guests and package parts left out. */
  adults?: number | null
  childCount?: number | null
  packageSkip?: string[]
  /** The chosen package's parts (the guest didn't add more of): listed under the package line as included. */
  included?: { id: string; qty: number }[]
}

export default function WidgetQuote({ pricing, vehicleId, pickupDate, returnDate, extras, packageId, extraNames, adults, childCount, packageSkip, included }: Props) {
  const t = useTranslations('widget.quote')
  const locale = useLocale()
  if (!pricing || !vehicleId || !pickupDate || !returnDate) return null

  // Returning-guest discount (migration 125) when the page came with a valid offer, and the company's
  // discounts (migration 172): the biggest one that fits is shown.
  const q = quote(pricing, { vehicleId, pickupDate, returnDate, extras, packageId, adults, children: childCount, packageSkip, discountPercent: pricing.rebook?.percent ?? null, autoDiscounts: true })
  if (!q.ok && q.reason !== 'min_stay') return null

  const box: React.CSSProperties = {
    border: '1px solid #e5e5e5', borderRadius: 8, padding: '12px 14px', background: '#fafafa',
    fontSize: 14, color: '#282828', display: 'flex', flexDirection: 'column', gap: 6,
  }

  if (!q.ok) {
    return (
      <div data-testid="widget-quote" data-state="min-stay" role="status" style={box}>
        {pricing.unit === 'day' ? t('minStayDays', { n: (q.minNights ?? 1) + 1 }) : t('minStay', { n: q.minNights ?? 1 })}
      </div>
    )
  }

  const money = (n: number) => formatMoney(n, q.currency, locale)
  const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12 }

  return (
    <div data-testid="widget-quote" data-state="ok" data-total={q.total.toFixed(2)} role="status" style={box}>
      <div style={{ fontWeight: 600 }}>{t('title')}</div>
      {/* Kevin 2026-12-26: free items ticked for preparation (calc "free") aren't priced lines. */}
      {q.lines.filter((l) => !(l.kind === 'extra' && l.amount === 0 && pricing.charges.some((c) => c.id === l.chargeId && c.calc === 'free'))).map((l, i) => (
        <Fragment key={i}>
        <div style={row} data-testid={`quote-line-${l.kind}`}>
          <span>
            {l.kind === 'rental'
              ? (q.unit === 'day' ? t('rentalDays', { count: q.units }) : t('rentalNights', { count: q.units }))
              : l.kind === 'extra'
                ? `${extraNames?.[l.catalogExtraId ?? ''] ?? ''} × ${(l.quantity + (l.included ?? 0)) * (l.persons ?? 1)}`
                : l.kind === 'discount'
                  ? (l.discountName ?? t('rebookDiscount', { percent: pricing.rebook?.percent ?? 0 }))
                : l.kind === 'one_way'
                  ? t('oneWay')
                : l.kind === 'extension'
                  ? t(q.unit === 'day' ? 'extensionDays' : 'extensionNights', {
                      name: extraNames?.[l.catalogExtraId ?? ''] ?? '', count: l.extraUnits ?? 0, pieces: l.quantity })
                  : `${localName(l.name, locale)}${l.kind === 'fee' && l.quantity > 1 ? ` × ${l.quantity}` : ''}`}
          </span>
          <span>{money(l.amount)}</span>
        </div>
        {l.kind === 'package' && (included ?? []).map((x) => (
          <div key={`inc-${x.id}`} style={{ ...row, paddingLeft: 12, fontSize: 13, color: '#555' }} data-testid="quote-line-included" data-id={x.id}>
            <span>{`· ${extraNames?.[x.id] ?? ''}${x.qty > 1 ? ` × ${x.qty}` : ''}`}</span>
            <span>{t('inPackage')}</span>
          </div>
        ))}
        </Fragment>
      ))}
      <div style={{ ...row, borderTop: '1px solid #e5e5e5', paddingTop: 6, fontWeight: 700 }}>
        <span>{t('total')}</span>
        <span data-testid="quote-total">{money(q.total)}</span>
      </div>
      {q.km && (
        <div style={{ fontSize: 13, color: '#555' }} data-testid="quote-km" data-unlimited={q.km.unlimited ? 'true' : 'false'}>
          {q.km.unlimited ? t('kmUnlimited') : t('kmIncluded', { km: (q.km.allowance ?? 0).toLocaleString(locale) })}
          {!q.km.unlimited && q.km.extraKmPrice != null ? ` · ${t('kmExtra', { price: money(q.km.extraKmPrice) })}` : ''}
        </div>
      )}
      {/* Migration 193: the company's cancellation scale. */}
      {(() => {
        const lines = cancellationTexts(pricing.rules?.cancellation, (k, v) => t(k, v), money)
        return lines.length ? (
          <div style={{ fontSize: 12, color: '#555' }} data-testid="quote-cancellation">
            <div style={{ fontWeight: 600 }}>{t('cancelTitle')}</div>
            {lines.map((l) => <div key={l}>{l}</div>)}
          </div>
        ) : null
      })()}
      <div style={{ fontSize: 12, color: '#666' }}>{t('note')}</div>
    </div>
  )
}
