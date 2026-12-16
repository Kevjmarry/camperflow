import { getTranslations } from 'next-intl/server'
import { formatMoney } from '@/lib/booking/pricing'
import { includedKm, type TripInfo } from '@/lib/guest/tripInfo'

// Guest portal PR 2 (migration 120): km included, price per extra km, odometer at handover.
// Rendered only when the company set an allowance or an extra-km price (see hasMileage).

export default async function MileageCard({ mileage, locale }: { mileage: TripInfo['mileage']; locale: string }) {
  const t = await getTranslations({ locale, namespace: 'guestPortal.mileage' })
  const total = includedKm(mileage)
  const km = (n: number) => `${n.toLocaleString(locale)} km`
  const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: 14 }

  return (
    <section className="surface" data-testid="guest-mileage" style={{ padding: 'var(--space-4)', marginTop: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h3 style={{ fontSize: '18px', marginBottom: 'var(--space-1)' }}>{t('title')}</h3>
      {mileage.km_per_day != null && !mileage.unlimited ? (
        <div style={row} data-testid="mileage-included">
          <span>{t('included')}</span>
          <strong>{total != null ? t('includedTotal', { total: km(total), perDay: km(mileage.km_per_day) }) : t('perDay', { perDay: km(mileage.km_per_day) })}</strong>
        </div>
      ) : (
        <div style={row} data-testid="mileage-included"><span>{t('included')}</span><strong>{t('unlimited')}</strong></div>
      )}
      {mileage.extra_km_price != null && !mileage.unlimited && (
        <div style={row} data-testid="mileage-extra">
          <span>{t('extra')}</span>
          <strong>{t('perKm', { price: formatMoney(Number(mileage.extra_km_price), mileage.currency, locale) })}</strong>
        </div>
      )}
      {mileage.handover_km != null && (
        <div style={row} data-testid="mileage-handover">
          <span>{t('handover')}</span>
          <strong>{km(mileage.handover_km)}</strong>
        </div>
      )}
    </section>
  )
}
