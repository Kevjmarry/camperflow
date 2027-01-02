'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import PageContainer from '@/components/PageContainer'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { needsAvailability } from '@/lib/staff/availability'
import JobBoard, { type JobView } from '@/components/staff/jobs/JobBoard'

// My jobs. Two tabs for managers (Kevin 2027-01-01): "Mine" is what a cleaner or mechanic sees (my
// jobs and my problems); "Team" is everyone's jobs and problems and giving them out. ?tab=team opens
// Team. Staff see Mine only.
// Cowork staff plan (Kevin 2027-01-01): one question per page. Time off (/staff/time-off) and My pay
// (/staff/pay) have their own pages; the job setting, who works when and time-off approvals are on
// the Team page.

const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 14 }
const linkStyle: React.CSSProperties = { color: 'rgb(var(--brand))', fontSize: 14, fontWeight: 600, textDecoration: 'none' }

export default function AvailabilityPage() {
  const t = useTranslations('staffAvailability')
  const th = useTranslations('hints')
  const { locale } = useParams<{ locale: string }>()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id

  const [me, setMe] = useState<{ profileId: string; manager: boolean; needs: boolean } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [tab, setTab] = useState<JobView | null>(null)

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.replace(`/${locale}/staff/login`); return }
    if (!companyId) return
    const { data: profile } = await supabase.from('staff_profiles').select('profile_id, role, can_manage, can_clean, can_mechanical')
      .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle()
    if (!profile) return
    const manager = profile.role === 'admin' || profile.can_manage === true
    const needs = needsAvailability(profile)
    setMe({ profileId: profile.profile_id, manager, needs })
    // Default tab: Team for a manager with no trade of their own (nothing of theirs on Mine), else Mine.
    const asked = new URLSearchParams(window.location.search).get('tab')
    setTab((cur) => cur ?? (manager && (asked === 'team' || (asked !== 'mine' && !needs)) ? 'team' : 'mine'))
    setLoaded(true)
  }, [supabase, companyId, locale, router])

  useEffect(() => { load() }, [load])

  const view: JobView = me?.manager ? (tab ?? 'mine') : 'mine'

  return (
    <PageContainer maxWidth="1400px">
      <div data-testid="avail-page" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: 22 }}>{t('title')}</h1>
            {view === 'mine' && (
              <nav aria-label={t('moreLabel')} style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                {(!me || me.needs) && <Link href={`/${locale}/staff/time-off`} data-testid="jobs-link-time-off" {...hint(th('opsMineTimeOff'))} style={linkStyle}>{t('linkTimeOff')}</Link>}
                <Link href={`/${locale}/staff/pay`} data-testid="jobs-link-pay" {...hint(th('opsMinePay'))} style={linkStyle}>{t('linkPay')}</Link>
              </nav>
            )}
          </div>
          {view === 'team' && (
            <p style={muted}>{t('teamHint')}{' '}
              <Link href={`/${locale}/staff/team`} data-testid="jobs-link-team" style={linkStyle}>{t('teamLink')}</Link>
            </p>
          )}

          {me?.manager && (
            <div role="tablist" aria-label={t('tabs.label')} data-testid="jobs-tabs" data-tab={view} style={{ display: 'flex', gap: 4, borderBottom: '1px solid rgb(var(--border))' }}>
              {(['mine', 'team'] as JobView[]).map((v) => (
                <button key={v} type="button" role="tab" id={`jobs-tab-${v}`} aria-selected={view === v} aria-controls="jobs-tabpanel" data-testid={`jobs-tab-${v}`}
                  tabIndex={view === v ? 0 : -1}
                  onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const next: JobView = v === 'mine' ? 'team' : 'mine'; setTab(next); document.getElementById(`jobs-tab-${next}`)?.focus() } }}
                  onClick={() => setTab(v)}
                  style={{ padding: '8px 14px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 600,
                    color: view === v ? 'rgb(var(--brand))' : 'rgb(var(--muted))', borderBottom: view === v ? '2px solid rgb(var(--brand))' : '2px solid transparent', marginBottom: -1 }}>
                  {t(`tabs.${v}`)}
                </button>
              ))}
            </div>
          )}

          {/* My jobs (239) / Team jobs: the board shows the part of the chosen tab (after the profile is
              known, so a manager without a trade doesn't load Mine first). */}
          <div id="jobs-tabpanel" role={me?.manager ? 'tabpanel' : undefined} aria-labelledby={me?.manager ? `jobs-tab-${view}` : undefined}
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {me && <JobBoard key={view} locale={locale} view={view} />}
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
