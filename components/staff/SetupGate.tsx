'use client'

import Link from 'next/link'
import { useParams, usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useStaffKind } from './useCanManage'
import { isSetupPath } from '@/lib/staff/setupPaths'

// Set-up pages (251): a manager without the "Can edit set-up and prices" tick gets a plain note
// instead of the page. Workers keep what each page already does for them.
export default function SetupGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('setupGate')
  const kind = useStaffKind()
  if (!isSetupPath(pathname) || !kind || !kind.manager || kind.setup) return <>{children}</>
  return (
    <div data-testid="setup-gate" style={{ maxWidth: 560, margin: '0 auto', padding: 'var(--space-6) var(--space-4)' }}>
      <h1 style={{ fontSize: 20, margin: '0 0 var(--space-2)' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 var(--space-4)', color: 'rgb(var(--text-secondary))' }}>{t('body')}</p>
      <Link className="btn btn-primary" data-testid="setup-gate-back" href={`/${locale}/staff/operations`}>{t('back')}</Link>
    </div>
  )
}
