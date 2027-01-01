'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { appNowMs } from '@/lib/time/appNow'
import { zonedInput } from '@/lib/time/zonedInput'
import { useTheme } from '@/contexts/ThemeContext'
import { TIME_OFF_COLS, dayState, type TimeOff } from '@/lib/staff/availability'
import type { Job, Problem } from './JobBoard'

// Who works when (Kevin 2027-01-01): managers see one row per person and seven days, each day with
// the jobs and van problems planned for that person and their time off. Empty trade people stay in
// the list so a manager sees who is free; days with nobody on a job that needs one are not shown here
// (the "Unassigned" filter above lists those).

type Person = { profile_id: string; name: string | null; email: string | null; can_clean: boolean | null; can_mechanical: boolean | null; is_trainee: boolean }
type Item = { key: string; label: string; kind: 'cleaning' | 'mechanical' | 'problem' }

const DAY = 86_400_000
const KIND_BG: Record<Item['kind'], string> = {
  cleaning: 'rgb(var(--brand) / 0.14)',
  mechanical: 'rgb(var(--success) / 0.16)',
  problem: 'rgb(var(--warning) / 0.2)',
}

export default function TeamWeekGrid({ companyId, locale, jobs, problems, people }: { companyId: string; locale: string; jobs: Job[]; problems: Problem[]; people: Person[] }) {
  const t = useTranslations('staffJobs.week')
  const tz = useTheme().company?.company_timezone || undefined
  const supabase = useMemo(() => createClient(), [])
  const [offset, setOffset] = useState(0)
  const [blocks, setBlocks] = useState<TimeOff[]>([])
  const [owners, setOwners] = useState<Person[]>([])
  // Rendered only in the browser, after the job board loaded (the company clock, a frozen date on demo
  // companies, is read on every render, so a late clock still moves the grid to the right week).
  const start: string = zonedInput(appNowMs(), tz).slice(0, 10)

  const days = useMemo(() => {
    const base = Date.parse(`${start}T12:00:00Z`) + offset * 7 * DAY
    return Array.from({ length: 7 }, (_, i) => new Date(base + i * DAY).toISOString().slice(0, 10))
  }, [start, offset])

  useEffect(() => {
    if (!days.length) return
    let off = false
    supabase.from('staff_unavailability').select(TIME_OFF_COLS).eq('company_id', companyId)
      .lte('start_date', days[6]).gte('end_date', days[0]).in('status', ['approved', 'pending']).limit(500)
      .then(({ data }) => { if (!off) setBlocks((data ?? []) as TimeOff[]) })
    return () => { off = true }
  }, [supabase, companyId, days])

  // Problem owners may be managers without a trade: fetch their names too.
  useEffect(() => {
    const known = new Set(people.map((p) => p.profile_id))
    const ids = [...new Set(problems.map((p) => p.assigned_profile_id).filter((x): x is string => !!x && !known.has(x)))]
    if (!ids.length) return
    let off = false
    supabase.from('staff_profiles').select('profile_id, name, email, can_clean, can_mechanical, is_trainee')
      .eq('company_id', companyId).in('profile_id', ids).then(({ data }) => { if (!off) setOwners((data ?? []) as Person[]) })
    return () => { off = true }
  }, [supabase, companyId, people, problems])

  if (!days.length) return null
  const dayOf = (iso: string) => zonedInput(Date.parse(iso), tz).slice(0, 10)
  const time = (iso: string) => zonedInput(Date.parse(iso), tz).slice(11, 16)
  const known = new Set(people.map((p) => p.profile_id))
  const ownerIds = new Set(problems.map((p) => p.assigned_profile_id).filter(Boolean))
  const rows = [...people, ...owners.filter((o) => !known.has(o.profile_id) && ownerIds.has(o.profile_id))]
  const items = new Map<string, Item[]>()
  const put = (profile: string, day: string, item: Item) => {
    const k = `${profile}|${day}`
    items.set(k, [...(items.get(k) ?? []), item])
  }
  for (const j of jobs) {
    for (const c of j.claims) {
      if (c.status !== 'active') continue
      put(c.profile_id, dayOf(c.planned_at), { key: `${j.instance_id}:${c.id}`, kind: j.job_type, label: `${time(c.planned_at)} ${j.vehicle_name ?? ''}`.trim() })
    }
  }
  for (const p of problems) {
    if (p.assigned_profile_id && p.planned_at) {
      put(p.assigned_profile_id, dayOf(p.planned_at), { key: p.id, kind: 'problem', label: `${time(p.planned_at)} ${p.vehicles?.name ?? ''}`.trim() })
    }
  }
  const head = (d: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`))
  const range = `${head(days[0])} – ${head(days[6])}`

  return (
    <div data-testid="jobs-week" data-start={days[0]} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>{t('title')}</span>
        <button type="button" className="btn btn-secondary" aria-label={t('prev')} data-testid="jobs-week-prev" onClick={() => setOffset((o) => o - 1)}>‹</button>
        <span style={{ fontSize: 13 }} data-testid="jobs-week-range">{range}</span>
        <button type="button" className="btn btn-secondary" aria-label={t('next')} data-testid="jobs-week-next" onClick={() => setOffset((o) => o + 1)}>›</button>
      </div>
      {rows.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>{t('nobody')}</p> : (
        <div style={{ overflowX: 'auto' }} tabIndex={0} role="region" aria-label={t('title')}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640, fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: 4 }}>{t('person')}</th>
                {days.map((d) => <th key={d} style={{ textAlign: 'left', padding: 4, textTransform: 'capitalize' }}>{head(d)}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const mine = blocks.filter((b) => b.profile_id === p.profile_id)
                return (
                  <tr key={p.profile_id} data-testid="jobs-week-row" data-profile-id={p.profile_id} style={{ borderTop: '1px solid rgb(var(--border))' }}>
                    <td style={{ padding: 4, fontWeight: 600, whiteSpace: 'nowrap' }}>{p.name || p.email || '?'}</td>
                    {days.map((d) => {
                      const list = items.get(`${p.profile_id}|${d}`) ?? []
                      const state = dayState(mine, d)
                      return (
                        <td key={d} data-testid="jobs-week-cell" data-date={d} data-count={list.length} data-off={state}
                          style={{ padding: 4, verticalAlign: 'top', background: state === 'off' ? 'rgb(var(--muted) / 0.12)' : undefined }}>
                          {state !== 'free' && <div style={{ color: 'rgb(var(--muted))' }}>{t(`off.${state}`)}</div>}
                          {list.map((it) => (
                            <div key={it.key} style={{ marginTop: 2, padding: '1px 4px', borderRadius: 4, background: KIND_BG[it.kind], whiteSpace: 'nowrap' }}>{it.label}</div>
                          ))}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <span style={{ fontSize: 12, color: 'rgb(var(--muted))' }}>
        <span style={{ padding: '0 4px', borderRadius: 4, background: KIND_BG.cleaning }}>{t('legend.cleaning')}</span>{' '}
        <span style={{ padding: '0 4px', borderRadius: 4, background: KIND_BG.mechanical }}>{t('legend.mechanical')}</span>{' '}
        <span style={{ padding: '0 4px', borderRadius: 4, background: KIND_BG.problem }}>{t('legend.problem')}</span>
      </span>
    </div>
  )
}
