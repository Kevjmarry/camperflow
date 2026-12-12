'use client'

import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { ADDON_PRICES, type PaidAddon } from '@/lib/billing/catalog'

// Shown where a feature belongs to a paid add-on the company does not have (Online booking,
// Digital contracts): what it is, which add-on it belongs to, the starting price, and a link to
// Your plan. Replaces features silently disappearing. Display only: the database still enforces
// add-ons itself (company_has_addon).

export type LockedFeature = 'contracts' | 'requests' | 'pricing' | 'reports' | 'attribution'

export default function AddonLocked({ addon, feature, variant = 'card', testId }: {
  addon: PaidAddon; feature: LockedFeature; variant?: 'card' | 'inline'; testId?: string
}) {
  const t = useTranslations('addonLocked')
  const tp = useTranslations('yourPlan')
  const locale = useLocale()
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(ADDON_PRICES[addon].starter)
  const link = (
    <Link href={`/${locale}/staff/settings/billing`} className={variant === 'card' ? 'btn btn-primary' : undefined}
      data-testid="addon-locked-upgrade" style={variant === 'card' ? { alignSelf: 'flex-start' } : undefined}>
      {t('cta')}
    </Link>
  )

  if (variant === 'inline') {
    return (
      <p role="note" className="helper-text" data-testid={testId ?? 'addon-locked'} data-addon={addon} style={{ margin: 0 }}>
        {t('inline', { feature: t(`feature.${feature}`), addon: tp(`addons.${addon}`) })} {link}
      </p>
    )
  }
  return (
    <div className="surface" role="note" data-testid={testId ?? 'addon-locked'} data-addon={addon}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderStyle: 'dashed' }}>
      <strong>🔒 {t(`feature.${feature}`)}</strong>
      <p style={{ margin: 0, fontSize: 14 }}>{t(`pitch.${addon}`)}</p>
      <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('partOf', { addon: tp(`addons.${addon}`), price: money })}</p>
      {link}
    </div>
  )
}
