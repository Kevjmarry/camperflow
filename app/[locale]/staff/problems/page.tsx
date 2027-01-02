'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import PageContainer from '@/components/PageContainer'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import IssueOwner, { loadIssueOwnerShared, type IssueOwnerShared } from '@/components/staff/jobs/IssueOwner'
import FixProblem, { canFixProblem } from '@/components/staff/jobs/FixProblem'
import type { Problem } from '@/components/staff/jobs/JobBoard'
import WorkshopJobs from '@/components/staff/jobs/WorkshopJobs'

// Problems (Cowork staff plan, Kevin 2027-01-01): every open van problem in one list, mine first,
// then the ones nobody is fixing, then the rest. Each row says who is fixing it and when; mechanics
// and managers take it, managers give it out (set_issue_owner, 245).
// 249: "Fixed" is on every row for the person on it, mechanics and managers (optional note);
// managers also see what was fixed in the last 14 days and can put a problem back ("Not fixed after all").
// Speed: who I am and the people are loaded once for the whole list, not once per row.

type Group = 'mine' | 'nobody' | 'others'
const GROUPS: Group[] = ['mine', 'nobody', 'others']
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }
type FixedRow = { id: string; title: string | null; vehicle_id: string; fix_note: string | null; resolved_at: string | null; resolved_by: string | null; vehicles: { name: string | null; registration_plate: string | null } | null }
const FIXED_DAYS = 14

export default function ProblemsPage() {
  const t = useTranslations('staffJobs')
  const th = useTranslations('hints')
  const { locale } = useParams<{ locale: string }>()
  const supabase = useMemo(() => createClient(), [])
  const companyId = useTheme().company?.id
  const [shared, setShared] = useState<IssueOwnerShared | null>(null)
  const [problems, setProblems] = useState<Problem[] | null>(null)
  const [fixedRows, setFixedRows] = useState<FixedRow[]>([])
  // resolved_by is stamped by the database and may hold the sign-in id, not the profile id: match both.
  const [fixers, setFixers] = useState<{ profile_id: string; auth_user_id: string | null; name: string | null; email: string | null }[]>([])
  const [reopening, setReopening] = useState<string | null>(null)
  const [reopenFailed, setReopenFailed] = useState<string | null>(null)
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
      // Managers: what was fixed lately, with the note, so a wrong "Fixed" can be put back.
      let fixed: FixedRow[] = []
      let staff: { profile_id: string; auth_user_id: string | null; name: string | null; email: string | null }[] = []
      if (who?.me.manager) {
        const since = new Date(Date.now() - FIXED_DAYS * 86_400_000).toISOString()
        const { data: f } = await supabase.from('vehicle_issues').select('id, title, vehicle_id, fix_note, resolved_at, resolved_by, vehicles(name, registration_plate)')
          .eq('company_id', companyId).eq('resolved', true).gte('resolved_at', since).order('resolved_at', { ascending: false }).limit(30)
        fixed = (f ?? []) as unknown as FixedRow[]
        if (fixed.length) {
          const { data: st } = await supabase.from('staff_profiles').select('profile_id, auth_user_id, name, email').eq('company_id', companyId)
          staff = (st ?? []) as typeof staff
        }
      }
      return { who, list: (data ?? []) as unknown as Problem[], fixed, staff }
    }
    run().then((res) => { if (!off) { setShared(res.who); setProblems(res.list); setFixedRows(res.fixed); setFixers(res.staff) } })
    return () => { off = true }
  }, [supabase, companyId, tick])

  const myId = shared?.me.profile_id ?? null
  const groupOf = (p: Problem): Group => (p.assigned_profile_id && p.assigned_profile_id === myId ? 'mine' : !p.assigned_profile_id ? 'nobody' : 'others')
  const van = (p: { vehicles?: { name: string | null; registration_plate: string | null } | null }) => [p.vehicles?.name, p.vehicles?.registration_plate].filter(Boolean).join(' · ') || '–'
  const personName = (id: string | null) => {
    const x = id ? fixers.find((q) => q.profile_id === id || q.auth_user_id === id) : undefined
    return x ? (x.name || x.email || null) : null
  }
  const reopen = async (id: string) => {
    setReopening(id)
    setReopenFailed(null)
    const { data, error } = await supabase.rpc('reopen_issue', { p_issue_id: id })
    setReopening(null)
    if (error || !(data as { ok?: boolean } | null)?.ok) { setReopenFailed(id); return }
    reload()
  }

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
                    <Link href={`/${locale}/staff/vehicles/${p.vehicle_id}#issues`} data-testid="problems-van" {...hint(th('tmProblemVan'))} style={{ color: 'rgb(var(--brand))', textDecoration: 'none' }}>{van(p)}</Link>
                    {p.blocking && <span style={{ fontSize: 12, fontWeight: 600, color: 'rgb(var(--error))' }}>{t('problem.blocking')}</span>}
                  </span>
                  <IssueOwner key={`${p.id}:${p.assigned_profile_id ?? ''}:${p.planned_at ?? ''}`} issueId={p.id} locale={locale} onChange={reload}
                    shared={shared} initial={{ assigned_profile_id: p.assigned_profile_id, planned_at: p.planned_at }} />
                  {canFixProblem(shared?.me, p.assigned_profile_id) && (
                    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <FixProblem issueId={p.id} testId="problems-fixed" small onDone={reload} />
                    </span>
                  )}
                </div>
              ))}
            </section>
          )
        })}
        {problems && shared?.me.manager && fixedRows.length > 0 && (
          <section data-testid="problems-fixed-lately" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>{t('fix.latelyTitle', { days: FIXED_DAYS })} ({fixedRows.length})</h2>
            {fixedRows.map((f) => (
              <div key={f.id} data-testid="problems-fixed-row" data-issue-id={f.id}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 'var(--space-3)', borderRadius: 10, border: '1px solid rgb(var(--border))' }}>
                <span style={{ fontSize: 14, minWidth: 0 }}>
                  <strong>{f.title || t('problem.untitled')}</strong> · {van(f)}
                  <span style={{ ...muted, display: 'block' }}>
                    {(() => {
                      const date = f.resolved_at ? new Date(f.resolved_at).toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : ''
                      const name = personName(f.resolved_by)
                      return name ? t('fix.fixedBy', { name, date }) : t('fix.fixedOn', { date })
                    })()}
                  </span>
                  {f.fix_note && <span data-testid="problems-fix-note" style={{ ...muted, display: 'block' }}>{t('fix.note', { note: f.fix_note })}</span>}
                </span>
                <button type="button" className="btn" disabled={reopening === f.id} data-testid="problems-reopen" {...hint(th('tmProblemReopen'))} onClick={() => reopen(f.id)}>{t('fix.reopen')}</button>
                {reopenFailed === f.id && <span role="alert" style={{ fontSize: 13, color: 'rgb(var(--error))' }}>{t('fix.errors.failed')}</span>}
              </div>
            ))}
          </section>
        )}
        {/* Workshop jobs (252): own and customers' vehicles; only when the company switched it on. */}
        {problems && companyId && <WorkshopJobs companyId={companyId} locale={locale} shared={shared} />}
      </div>
    </PageContainer>
  )
}
