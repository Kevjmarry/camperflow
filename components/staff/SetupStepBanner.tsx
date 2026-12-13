'use client'

import Link from 'next/link'
import { useParams, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'

// Epic setup (items 19–21): a page opened from the setup guide (?setup=<key>&step=<n>&of=<total>)
// says which step it is, what this step needs, and links back to the guide.
const KEYS = ['documents', 'company', 'addons', 'vehicles', 'prices', 'extras', 'terms', 'contract', 'checklists', 'guest', 'import', 'team', 'notifications', 'widget', 'website']

export default function SetupStepBanner() {
  const params = useSearchParams()
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('staff.setupGuide')
  const key = params.get('setup') ?? ''
  if (!KEYS.includes(key)) return null
  const step = Number(params.get('step'))
  const of = Number(params.get('of'))
  const counted = Number.isInteger(step) && Number.isInteger(of) && step > 0 && step <= of

  return (
    <div role="status" data-testid="setup-step-banner" data-step={key}
      style={{ margin: 'var(--space-2) auto', maxWidth: 1400, width: 'calc(100% - 2 * var(--space-3))', padding: 'var(--space-2) var(--space-3)',
        background: 'rgb(var(--brand) / 0.08)', border: '1px solid rgb(var(--brand) / 0.4)', borderRadius: 'var(--radius)',
        display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap', fontSize: 14, boxSizing: 'border-box' }}>
      <span style={{ flex: '1 1 240px' }}>
        <strong>{counted ? t('banner.stepOf', { step, of }) : t('banner.step')}: {t(`steps.${key}.title`)}</strong>
        <span style={{ display: 'block', color: 'rgb(var(--muted))', fontSize: 13 }}>{t(`steps.${key}.help`)}</span>
      </span>
      <Link href={`/${locale}/staff/setup`} className="btn btn-secondary" data-testid="setup-step-back"
        style={{ fontSize: 13, padding: '6px 12px', textDecoration: 'none' }}>
        {t('banner.back')}
      </Link>
    </div>
  )
}
