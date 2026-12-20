import { getTranslations } from 'next-intl/server'
import { cancellationTexts, type CancellationTier } from '@/lib/booking/cancellation'
import { formatMoney } from '@/lib/booking/pricing'

// Migration 193: the company's cancellation scale on the guest's trip page (read-only).

export default async function CancellationCard({ tiers, locale, currency }: { tiers: CancellationTier[]; locale: string; currency: string }) {
  const t = await getTranslations({ locale, namespace: 'widget.quote' })
  // Fixed amounts (migration 199) in the company's booking currency.
  const lines = cancellationTexts(tiers, (k, v) => t(k, v), (n) => formatMoney(n, currency, locale))
  if (!lines.length) return null
  return (
    <section className="surface" data-testid="guest-cancellation" style={{ padding: 'var(--space-4)', marginTop: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h3 style={{ fontSize: '18px', marginBottom: 'var(--space-1)' }}>{t('cancelTitle')}</h3>
      {lines.map((l) => <div key={l} style={{ fontSize: 14 }}>{l}</div>)}
    </section>
  )
}
