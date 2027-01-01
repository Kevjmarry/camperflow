'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import IssueOwner, { loadIssueOwnerShared, type IssueOwnerShared } from '@/components/staff/jobs/IssueOwner'
import type { Problem } from '@/components/staff/jobs/JobBoard'

// Problems (Cowork staff plan, Kevin 2027-01-01): every open van problem in one list, mine first,
// then the ones nobody is fixing, then the rest. Each row says who is fixing it and when; mechanics
// and managers take it, managers give it out (set_issue_owner, 245). "Fixed" is on the van page.
// Speed: who I am and the people are loaded once for the whole list, not once per row.

type Group = 'mine' | 'nobody' | 'others'
const GROUPS: Group[] = ['mine', 'nobody', 'others']
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }

export default function ProblemsPage() {
  const t = useTranslations('staffJobs')
  const { locale } = useParams<{ locale: string }>()
  const supabase = useMemo(() => createClient(), [])
  const companyId = useTheme().company?.id
  const [shared, setShared] = useState<IssueOwnerShared | null>(null)
  const [problems, setProblems] = useState<Problem[] | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (!companyId) return
    let off = false
    const run = async () => {
      const [who, { data }] = await Promise.all([
        loadIssueOwnerShared(supabase, companyId).catch(() => null),
        supabase.from('vehicle_issues').select('id, title, blocking, vehicle_id, assigned_profile_id, planned_at, vehicles(name, registration_plate)')
          .eq('company_id', companyId).eq('resolved', false).order('blocking', { ascending: false }).order('created_at', { ascending: false }).limit(200),
      ])
      return { who, list: (data ?? []) as unknown as Problem[] }
    }
    run().then((res) => { if (!off) { setShared(res.who); setProblems(res.list) } })
    return () => { off = true }
  }, [supabase, companyId, tick])

  const myId = shared?.me.profile_id ?? null
  const groupOf = (p: Problem): Group => (p.assigned_profile_id && p.assigned_profile_id === myId ? 'mine' : !p.assigned_profile_id ? 'nobody' : 'others')
  const van = (p: Problem) => [p.vehicles?.name, p.vehicles?.registration_plate].filter(Boolean).join(' · ') || '–'

  return (
    <PageContainer maxWidth="1000px">
      <div data-testid="problems-page" data-loaded={problems ? 'true' : 'false'} className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22 }}>{t('problemsPage.title')}</h1>
          <p style={{ ...muted, fontSize: 14 }}>{t('problemsPage.intro')}</p>
        </div>
        {problems && problems.length === 0 && <p data-testid="problems-empty" style={muted}>{t('problemsPage.empty')}</p>}
        {problems && GROUPS.map((g) => {
          const list = problems.filter((p) => groupOf(p) === g)
          if (!list.length) return null
          return (
            <section key={g} data-testid={`problems-group-${g}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>{t(`problemsPage.group.${g}`)} ({list.length})</h2>
              {list.map((p) => (
                <div key={p.id} data-testid="problems-row" data-issue-id={p.id} data-blocking={p.blocking ? 'true' : 'false'}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 'var(--space-3)', borderRadius: 10, border: `1px solid ${p.blocking ? 'rgb(var(--error) / 0.5)' : 'rgb(var(--border))'}` }}>
                  <span style={{ fontSize: 14, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                    <strong>{p.title || t('problem.untitled')}</strong>
                    <Link href={`/${locale}/staff/vehicles/${p.vehicle_id}#issues`} data-testid="problems-van" style={{ color: 'rgb(var(--brand))', textDecoration: 'none' }}>{van(p)}</Link>
                    {p.blocking && <span style={{ fontSize: 12, fontWeight: 600, color: 'rgb(var(--error))' }}>{t('problem.blocking')}</span>}
                  </span>
                  <IssueOwner key={`${p.id}:${p.assigned_profile_id ?? ''}:${p.planned_at ?? ''}`} issueId={p.id} locale={locale} onChange={reload}
                    shared={shared} initial={{ assigned_profile_id: p.assigned_profile_id, planned_at: p.planned_at }} />
                </div>
              ))}
            </section>
          )
        })}
      </div>
    </PageContainer>
  )
}
