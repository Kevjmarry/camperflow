import { getTranslations } from 'next-intl/server'
import type { TripInfo } from '@/lib/guest/tripInfo'

// Migration 194: where the guest picks the van up and returns it (read-only, on the trip page).

type Site = { name: string; address: string | null; map_link: string | null }

export default async function LocationsCard({ locations, locale }: { locations: NonNullable<TripInfo['locations']>; locale: string }) {
  const t = await getTranslations({ locale, namespace: 'locations.guest' })
  const { pickup, return: ret } = locations
  if (!pickup && !ret) return null
  const same = !!pickup && !!ret && pickup.name === ret.name
  const site = (label: string, s: Site, testId: string) => (
    <div data-testid={testId} style={{ fontSize: 14, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <strong>{label}</strong>
      <span>{s.name}</span>
      {s.address && <span>{s.address}</span>}
      {s.map_link && /^https?:\/\//i.test(s.map_link) && (
        <a href={s.map_link} target="_blank" rel="noopener noreferrer">{t('map')}</a>
      )}
    </div>
  )
  return (
    <section className="surface" data-testid="guest-locations" style={{ padding: 'var(--space-4)', marginTop: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <h3 style={{ fontSize: '18px', marginBottom: 'var(--space-1)' }}>{t('title')}</h3>
      {same
        ? site(t('pickupReturn'), pickup!, 'guest-site-pickup')
        : <>
            {pickup && site(t('pickup'), pickup, 'guest-site-pickup')}
            {ret && site(t('return'), ret, 'guest-site-return')}
          </>}
    </section>
  )
}
