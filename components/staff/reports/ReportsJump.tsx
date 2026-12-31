'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useCanManage } from '@/components/staff/useCanManage'

// Usability audit PR 5 (Kevin 2026-12-31): one row of tabs above the reports; each jumps to its
// report on this page (all reports stay on the page, so links, tours and exports keep working).

const TABS = [
  { key: 'money', target: 'money-todo' },
  { key: 'earnings', target: 'earnings-report' },
  { key: 'occupancy', target: 'occupancy-report' },
  { key: 'payments', target: 'payments-tools' },
  { key: 'vouchers', target: 'vouchers-report' },
  { key: 'pay', target: 'job-pay-report' },
] as const

export default function ReportsJump() {
  const t = useTranslations('reports.jump')
  const canManage = useCanManage()
  const [present, setPresent] = useState<Set<string>>(new Set(TABS.map((x) => x.target)))

  // A report that is not shown (e.g. vouchers switched off) loses its tab once the page settles.
  useEffect(() => {
    if (canManage !== true) return
    const check = () => setPresent(new Set(TABS.filter((x) => document.querySelector(`[data-testid="${x.target}"]`)).map((x) => x.target)))
    const id = window.setTimeout(check, 2500)
    return () => window.clearTimeout(id)
  }, [canManage])

  if (canManage !== true) return null
  return (
    <nav aria-label={t('label')} data-testid="reports-jump"
      style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-5)' }}>
      {TABS.filter((x) => present.has(x.target)).map((x) => (
        <button key={x.key} type="button" className="btn" data-testid={`reports-jump-${x.key}`}
          onClick={() => document.querySelector(`[data-testid="${x.target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
          {t(x.key)}
        </button>
      ))}
    </nav>
  )
}
