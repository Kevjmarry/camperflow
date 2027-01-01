'use client'

import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import MyEarnings from '@/components/staff/jobs/MyEarnings'

// My pay (Cowork staff plan, Kevin 2027-01-01): the person's own counted jobs, owed, paid and still
// to pay (migration 240), on its own page (was part of My jobs). Managers see everyone's under
// Reports -> Staff pay.
export default function MyPayPage() {
  const t = useTranslations('jobPay')
  return (
    <PageContainer maxWidth="1000px">
      <div data-testid="pay-page" className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>{t('myPageTitle')}</h1>
        <MyEarnings showEmpty />
      </div>
    </PageContainer>
  )
}
