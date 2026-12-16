import { getTranslations } from 'next-intl/server'
import { cancellationLines, type CancellationTier } from '@/lib/booking/cancellation'

// Migration 193: the company's cancellation scale on the guest's trip page (read-only).

export default async function CancellationCard({ tiers, locale }: { tiers: CancellationTier[]; locale: string }) {
  const t = await getTranslations({ locale, namespace: 'widget.quote' })
  const lines = cancellationLines(tiers, {
    from: (days, percent) => t('cancelFrom', { days, percent }),
    range: (from, to, percent) => t('cancelRange', { from, to, percent }),
  })
  if (!lines.length) return null
  return (
    <section className="surface" data-testid="guest-cancellation" style={{ padding: 'var(--space-4)', marginTop: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h3 style={{ fontSize: '18px', marginBottom: 'var(--space-1)' }}>{t('cancelTitle')}</h3>
      {lines.map((l) => <div key={l} style={{ fontSize: 14 }}>{l}</div>)}
    </section>
  )
}
