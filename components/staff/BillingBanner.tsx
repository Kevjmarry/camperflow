'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { daysLeft, type BillingStatus } from '@/lib/billing/catalog'
import { useStaffKind } from '@/components/staff/useCanManage'

// Plans & add-ons PR A (migration 160): one line at the top of every staff page while the trial
// ends within 7 days, during grace, when limited, or when a payment failed. Links to Your plan.
// Nothing for paying or exempt companies, or earlier in the trial.

// Speed (Kevin 2026-12-24): asked once per page load, not on every page change.
let billingOnce: Promise<BillingStatus | null> | null = null

export default function BillingBanner() {
  const t = useTranslations('billingBanner')
  const th = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [s, setS] = useState<BillingStatus | null>(null)
  const canSetup = useStaffKind()?.setup === true // 251: the billing page is a set-up page

  useEffect(() => {
    let alive = true
    billingOnce ??= Promise.resolve(supabase.rpc('my_billing_status')).then(({ data }) => (data as BillingStatus | null) ?? null, () => { billingOnce = null; return null })
    billingOnce.then((v) => { if (alive) setS(v) })
    return () => { alive = false }
  }, [supabase])

  if (!s || s.exempt) return null
  const trialDays = daysLeft(s.trial_ends_at)
  let text: string | null = null
  let tone: 'warn' | 'danger' = 'warn'
  if (s.state === 'trial' && trialDays <= 7) text = t('trialEnding', { days: trialDays })
  else if (s.state === 'grace') { text = t('grace', { days: daysLeft(s.grace_ends_at) }); tone = 'danger' }
  else if (s.state === 'limited') { text = t('limited'); tone = 'danger' }
  else if (s.state === 'past_due') { text = t('pastDue'); tone = 'danger' }
  if (!text) return null

  const color = tone === 'danger' ? 'var(--danger)' : 'var(--warning)'
  return (
    <div role="status" data-testid="billing-banner" data-state={s.state}
      style={{ margin: 'var(--space-2) auto', maxWidth: 1400, width: 'calc(100% - 2 * var(--space-3))', padding: 'var(--space-2) var(--space-3)',
        background: `rgb(${color} / 0.1)`, border: `1px solid rgb(${color} / 0.45)`, borderRadius: 'var(--radius)',
        display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap', fontSize: 14, boxSizing: 'border-box' }}>
      <span style={{ flex: '1 1 220px' }}>{text}</span>
      {canSetup && (
        <Link href={`/${locale}/staff/settings/billing`} className="btn btn-primary" data-testid="billing-banner-link" {...hint(th('stPlanLink'))} style={{ fontSize: 13, padding: '6px 12px', textDecoration: 'none' }}>
          {t('cta')}
        </Link>
      )}
    </div>
  )
}
