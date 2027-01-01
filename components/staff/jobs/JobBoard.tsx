'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { appNowMs } from '@/lib/time/appNow'
import { zonedInput, zonedInputToIso } from '@/lib/time/zonedInput'
import { useTheme } from '@/contexts/ThemeContext'
import IssueOwner from './IssueOwner'
import TeamWeekGrid from './TeamWeekGrid'

// My jobs (migration 239, Kevin 2026-12-31): cleaners and mechanics claim a booking's cleaning or
// mechanical job and say when they will do it, after the return and before the van's next handover.
// The database keeps the rules (places, earlier time wins, trainees on top); this lists and asks.

export type JobClaim = {
  id: string; profile_id: string; name: string | null; planned_at: string; status: 'active' | 'needs_reply'
  reply_by: string | null; is_trainee: boolean; mine: boolean
}
export type Job = {
  instance_id: string; job_type: 'cleaning' | 'mechanical'; started: boolean; booking_id: string; booking_number: string | null
  vehicle_name: string | null; registration_plate: string | null; return_at: string; next_pickup_at: string | null
  job_time: string | null; places: number; claims: JobClaim[]
}
type Board = { jobs: Job[]; me: { profile_id: string; can_clean: boolean; can_mechanical: boolean; is_trainee: boolean; can_manage: boolean } }
// 244: how the company gives out jobs; the people a manager can give a job to; per claim, the window
// end and whether a manager put the person on (they can't be bumped).
export type JobMode = 'assign' | 'first_come' | 'earliest'
type Person = { profile_id: string; name: string | null; email: string | null; can_clean: boolean | null; can_mechanical: boolean | null; is_trainee: boolean }
type ClaimExtra = { window_end: string | null; assigned: boolean }
const MODES: JobMode[] = ['assign', 'first_come', 'earliest']
// 245: an open van problem (vehicle_issues), with who is fixing it.
export type Problem = {
  id: string; title: string | null; blocking: boolean; vehicle_id: string; assigned_profile_id: string | null; planned_at: string | null
  vehicles: { name: string | null; registration_plate: string | null } | null
}
// Jobs page split (Kevin 2027-01-01): 'mine' = my own work (what a cleaner or mechanic sees),
// 'team' = the manager's part (setting, everyone's jobs, giving out, who works when).
export type JobView = 'mine' | 'team'
type Range = 'today' | 'week' | 'month' | 'all'
const RANGES: Range[] = ['today', 'week', 'month', 'all']
type TypeFilter = 'all' | 'cleaning' | 'mechanical' | 'problem'
const TYPE_FILTERS: TypeFilter[] = ['all', 'cleaning', 'mechanical', 'problem']
const ASSIGN_ERRORS = ['full', 'trainee_full', 'already_on', 'cannot_do', 'not_allowed', 'not_found', 'bad_window']

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px', minWidth: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }
const DAY = 86_400_000

export default function JobBoard({ locale, view = 'mine' }: { locale: string; view?: JobView }) {
  const t = useTranslations('staffJobs')
  // Times in the company's zone, like Operations (not the phone's).
  const tz = useTheme().company?.company_timezone || undefined
  const toLocalInput = (ms: number) => zonedInput(ms, tz)
  // Default time: the time already planned (joining it bumps nobody); else the earliest allowed.
  // An earlier time than the planned one is a deliberate choice: the others are asked to match it.
  const earliest = (j: Job) => toLocalInput(Math.max(Date.parse(j.return_at), appNowMs()))
  const defaultTime = (j: Job) => {
    const min = earliest(j)
    if (!j.job_time) return min
    const planned = toLocalInput(Date.parse(j.job_time))
    return planned > min ? planned : min
  }
  // 244: an assigned window ends 3 hours after it starts, or a minute before the next handover.
  const defaultEnd = (j: Job, from: string) => {
    const end = Date.parse(zonedInputToIso(from, tz)) + 3 * 3_600_000
    const cap = j.next_pickup_at ? Date.parse(j.next_pickup_at) - 60_000 : Infinity
    return toLocalInput(Math.min(end, cap))
  }
  const supabase = useMemo(() => createClient(), [])
  const [board, setBoard] = useState<Board | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const companyId = useTheme().company?.id
  const [mode, setMode] = useState<JobMode | null>(null)
  const [modeMsg, setModeMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [extras, setExtras] = useState<Record<string, ClaimExtra>>({})
  const [staffList, setStaffList] = useState<Person[]>([])
  const [assignPick, setAssignPick] = useState<Record<string, { who?: string; from?: string; to?: string }>>({})
  const [problems, setProblems] = useState<Problem[]>([])
  const [range, setRange] = useState<Range>('all')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  // Team tab: one line per job; the assign form opens for one job at a time.
  const [assignOpen, setAssignOpen] = useState<string | null>(null)

  // Reload after every claim, answer or drop-out.
  const [tick, setTick] = useState(0)
  const load = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    let off = false
    const now = appNowMs()
    supabase.rpc('list_job_board', {
      p_from: new Date(now - 14 * DAY).toISOString(), p_to: new Date(now + 90 * DAY).toISOString(),
    }).then(({ data }) => {
      if (off) return
      const res = data as (Board & { error?: string }) | null
      const ok = res && !res.error && Array.isArray(res.jobs) ? res : null
      setBoard(ok)
      setLoaded(true)
      // 244: window end + "put on by a manager" of the claims shown.
      const ids = (ok?.jobs ?? []).flatMap((j) => j.claims.map((c) => c.id))
      if (ids.length) {
        supabase.from('job_claims').select('id, window_end, assigned').in('id', ids).then(({ data: rows }) => {
          if (off) return
          setExtras(Object.fromEntries(((rows ?? []) as { id: string; window_end: string | null; assigned: boolean }[]).map((r) => [r.id, { window_end: r.window_end, assigned: r.assigned }])))
        })
      } else setExtras({})
    })
    return () => { off = true }
  }, [supabase, tick])

  // 244: the company's job mode, and (managers) who can be given a job.
  useEffect(() => {
    if (!companyId) return
    let off = false
    supabase.from('company_settings').select('job_mode').eq('id', companyId).maybeSingle().then(({ data }) => {
      if (!off) setMode(((data as { job_mode?: JobMode } | null)?.job_mode) ?? 'assign')
    })
    // 245: open van problems of the company (the Mine view keeps the ones given to me).
    supabase.from('vehicle_issues').select('id, title, blocking, vehicle_id, assigned_profile_id, planned_at, vehicles(name, registration_plate)')
      .eq('company_id', companyId).eq('resolved', false).order('created_at', { ascending: false }).limit(200).then(({ data }) => {
        if (!off) setProblems((data ?? []) as unknown as Problem[])
      })
    supabase.from('staff_profiles').select('profile_id, name, email, can_clean, can_mechanical, is_trainee')
      .eq('company_id', companyId).eq('active', true).order('name').then(({ data }) => {
        if (!off) setStaffList(((data ?? []) as Person[]).filter((x) => x.can_clean || x.can_mechanical || x.is_trainee))
      })
    return () => { off = true }
  }, [supabase, companyId, tick])

  const saveMode = async (next: JobMode) => {
    if (!companyId) return
    setModeMsg(null)
    const { data, error } = await supabase.from('company_settings').update({ job_mode: next }).eq('id', companyId).select('id')
    if (error || !data?.length) { setModeMsg({ ok: false, text: t('modeFailed') }); return }
    setMode(next)
    setModeMsg({ ok: true, text: t('modeSaved') })
  }

  const fmt = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  const dayKey = (iso: string) => toLocalInput(Date.parse(iso)).slice(0, 10)
  const dayLabel = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz }).format(new Date(iso))
  const beatsPlanned = (j: Job, value: string) => !!j.job_time && value < toLocalInput(Date.parse(j.job_time))

  const claim = async (job: Job) => {
    const value = picked[job.instance_id] || defaultTime(job)
    setBusy(job.instance_id); setMsg(null)
    const { data, error } = await supabase.rpc('claim_job', { p_instance_id: job.instance_id, p_planned_at: zonedInputToIso(value, tz) })
    setBusy(null)
    const res = data as { id?: string; error?: string } | null
    if (error || !res?.id) {
      const code = res?.error && ['outside_window', 'time_off', 'full', 'trainee_full', 'manager_assigns', 'already_claimed', 'not_allowed', 'job_done', 'booking_not_active'].includes(res.error) ? res.error : 'failed'
      setMsg({ id: job.instance_id, ok: false, text: t(`errors.${code}`) })
      return
    }
    setMsg({ id: job.instance_id, ok: true, text: t('claimed') })
    load()
  }
  const answer = async (claimId: string, accept: boolean) => {
    setBusy(claimId)
    const { data } = await supabase.rpc('answer_job_time', { p_claim_id: claimId, p_accept: accept })
    setBusy(null)
    const res = data as { status?: string; error?: string } | null
    if (res?.error === 'too_late') setMsg({ id: claimId, ok: false, text: t('errors.too_late') })
    load()
  }
  const assign = async (job: Job) => {
    const pick = assignPick[job.instance_id] ?? {}
    const from = pick.from || defaultTime(job)
    const to = pick.to || defaultEnd(job, from)
    if (!pick.who) { setMsg({ id: job.instance_id, ok: false, text: t('assignPickFirst') }); return }
    setBusy(job.instance_id); setMsg(null)
    const { data, error } = await supabase.rpc('assign_job', {
      p_instance_id: job.instance_id, p_profile_id: pick.who,
      p_start: zonedInputToIso(from, tz), p_end: zonedInputToIso(to, tz),
    })
    setBusy(null)
    const res = data as { ok?: boolean; error?: string } | null
    if (error || !res?.ok) {
      const code = res?.error && ASSIGN_ERRORS.includes(res.error) ? res.error : 'failed'
      setMsg({ id: job.instance_id, ok: false, text: t(`manageErrors.${code}`) })
      return
    }
    setAssignPick((all) => ({ ...all, [job.instance_id]: {} }))
    setAssignOpen(null)
    setMsg({ id: job.instance_id, ok: true, text: t('assignDone') })
    load()
  }
  // 245: "Fixed" on my own problem (same update as "Mark resolved" on the van page).
  const fixed = async (issueId: string) => {
    if (!companyId) return
    setBusy(issueId)
    const { error } = await supabase.from('vehicle_issues').update({ resolved: true, resolved_at: new Date().toISOString() })
      .eq('id', issueId).eq('company_id', companyId)
    setBusy(null)
    if (error) { setMsg({ id: issueId, ok: false, text: t('problem.errors.failed') }); return }
    load()
  }
  const dropProblem = async (issueId: string) => {
    setBusy(issueId)
    const { data } = await supabase.rpc('set_issue_owner', { p_issue_id: issueId, p_profile_id: null, p_planned_at: null })
    setBusy(null)
    if (!(data as { ok?: boolean } | null)?.ok) { setMsg({ id: issueId, ok: false, text: t('problem.errors.failed') }); return }
    load()
  }
  const drop = async (claimId: string) => {
    setBusy(claimId)
    await supabase.rpc('withdraw_job_claim', { p_claim_id: claimId })
    setBusy(null)
    load()
  }

  if (!loaded) return <section data-testid="jobs-board" data-loaded="false" data-view={view} style={card}><p style={muted}>{t('loading')}</p></section>
  if (!board) return null
  const { me } = board
  if (!me.can_clean && !me.can_mechanical && !me.is_trainee && !me.can_manage) return null
  if (view === 'team' && !me.can_manage) return null

  const assignMode = mode === 'assign'
  const mineOf = (j: Job) => j.claims.find((c) => c.mine)
  const asks = board.jobs.filter((j) => mineOf(j)?.status === 'needs_reply')
  const mine = board.jobs.filter((j) => mineOf(j)?.status === 'active')
  const open = board.jobs.filter((j) => !mineOf(j))
  const myProblems = problems.filter((p) => p.assigned_profile_id === me.profile_id)

  const van = (j: Job) => [j.vehicle_name, j.registration_plate].filter(Boolean).join(' · ') || j.booking_number || ''
  const problemVan = (p: Problem) => [p.vehicles?.name, p.vehicles?.registration_plate].filter(Boolean).join(' · ')
  const windowText = (j: Job) => j.next_pickup_at
    ? t('window', { from: fmt(j.return_at), until: fmt(j.next_pickup_at) })
    : t('windowOpen', { from: fmt(j.return_at) })
  const people = (j: Job) => {
    const regular = j.claims.filter((c) => !c.is_trainee)
    const trainees = j.claims.filter((c) => c.is_trainee)
    const names = regular.map((c) => `${c.name ?? '?'}${c.status === 'needs_reply' ? ` (${t('asked')})` : ''}${extras[c.id]?.assigned ? ` (${t('assignedTag')})` : ''}`).join(', ')
    const taken = t('places', { taken: regular.length, places: j.places })
    return [taken, names, trainees.length ? t('trainees', { count: trainees.length }) : ''].filter(Boolean).join(' · ')
  }
  const typeLabel = (j: Job) => t(j.job_type === 'mechanical' ? 'typeMechanical' : 'typeCleaning')
  const timeOnly = (iso: string) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  const claimTime = (c: JobClaim) => extras[c.id]?.window_end ? t('windowTime', { from: fmt(c.planned_at), to: timeOnly(extras[c.id]!.window_end!) }) : fmt(c.planned_at)
  const canDoJob = (p: Person, j: Job) => j.job_type === 'cleaning' ? !!(p.can_clean || p.is_trainee) : !!p.can_mechanical

  // Today / Week / Month on my own work: by the planned day in the company's zone; anything planned
  // before today and not done stays in every range (it is late).
  const todayKey = toLocalInput(appNowMs()).slice(0, 10)
  const rangeEnd = (r: Range) => r === 'all' ? null : toLocalInput(appNowMs() + (r === 'today' ? 0 : r === 'week' ? 6 : 30) * DAY).slice(0, 10)
  const inRange = (iso: string | null, r: Range) => {
    const end = rangeEnd(r)
    if (!end || !iso) return true
    return dayKey(iso) <= end
  }
  const mineIn = (r: Range) => mine.filter((j) => inRange(mineOf(j)!.planned_at, r))
  const problemsIn = (r: Range) => myProblems.filter((p) => inRange(p.planned_at, r))
  const monthKey = todayKey.slice(0, 7)
  const bookedThisMonth = mine.filter((j) => dayKey(mineOf(j)!.planned_at).slice(0, 7) === monthKey).length
    + myProblems.filter((p) => p.planned_at && dayKey(p.planned_at).slice(0, 7) === monthKey).length

  const unassigned = (j: Job) => !j.claims.some((c) => !c.is_trainee && c.status === 'active')
  const teamJobs = board.jobs.filter((j) => (typeFilter === 'all' || typeFilter === j.job_type) && (!onlyOpen || unassigned(j)))
  const teamProblems = problems.filter((p) => (typeFilter === 'all' || typeFilter === 'problem') && (!onlyOpen || !p.assigned_profile_id))
  const listJobs = view === 'team' ? teamJobs : open
  const byDay = new Map<string, Job[]>()
  for (const j of listJobs) { const k = dayKey(j.return_at); byDay.set(k, [...(byDay.get(k) ?? []), j]) }
  const canClaimAny = (me.can_clean || me.is_trainee || me.can_mechanical) && !assignMode
  const showOpen = view === 'team' || canClaimAny

  const jobRow = (j: Job) => {
    const regular = j.claims.filter((c) => !c.is_trainee).length
    const canDo = j.job_type === 'cleaning' ? (me.can_clean || me.is_trainee) : me.can_mechanical
    const full = regular >= j.places
    const min = earliest(j)
    const max = j.next_pickup_at ? toLocalInput(Date.parse(j.next_pickup_at) - 60_000) : undefined
    const value = picked[j.instance_id] ?? defaultTime(j)
    const earlier = mode === 'earliest' && !me.is_trainee && beatsPlanned(j, value)
    const claimable = view === 'mine' && canDo && mode && !assignMode
    const team = view === 'team'
    const canAssign = team && me.can_manage
    const isOpen = canAssign && assignOpen === j.instance_id
    const peopleText = `${people(j)}${j.job_time ? ` · ${t('jobTime', { time: fmt(j.job_time) })}` : ''}`
    return (
      <div key={j.instance_id} data-testid="jobs-open-row" data-job-type={j.job_type} data-unassigned={unassigned(j) ? 'true' : 'false'} data-open={isOpen ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: team ? 4 : 6, padding: team ? 'var(--space-2) var(--space-3)' : 'var(--space-3)', borderRadius: 10, border: `1px solid ${team && unassigned(j) ? 'rgb(var(--warning) / 0.6)' : 'rgb(var(--border))'}` }}>
        {team ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, flex: '1 1 220px', minWidth: 0 }}>
              <strong>{typeLabel(j)}</strong> · {van(j)} <span style={muted}>· {windowText(j)} · <span data-testid="jobs-people">{peopleText}</span></span>
            </span>
            {canAssign && (
              <button type="button" className="btn" style={{ padding: '4px 12px', fontSize: 13 }} data-testid="jobs-assign-open" aria-expanded={isOpen}
                onClick={() => setAssignOpen(isOpen ? null : j.instance_id)}>{t('assignButton')}</button>
            )}
          </div>
        ) : (
          <>
            <span style={{ fontSize: 14 }}><strong>{typeLabel(j)}</strong> · {van(j)}</span>
            <span style={muted}>{windowText(j)}</span>
            <span style={muted} data-testid="jobs-people">{peopleText}</span>
          </>
        )}
        {claimable && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="datetime-local" className="input" aria-label={t('whenLabel')} data-testid="jobs-when"
              min={min} max={max} value={value}
              onChange={(e) => setPicked((all) => ({ ...all, [j.instance_id]: e.target.value }))} style={{ maxWidth: 230 }} />
            <button type="button" className="btn btn-primary" disabled={busy === j.instance_id} data-testid="jobs-claim"
              data-earlier={earlier ? 'true' : 'false'} onClick={() => claim(j)}>
              {earlier ? t('claimEarlier') : j.job_type === 'mechanical' ? t('claimMechanical') : t('claimCleaning')}
            </button>
            {full && !me.is_trainee && !earlier && <span style={muted}>{t('fullHint')}</span>}
          </div>
        )}
        {claimable && earlier && (
          <span data-testid="jobs-earlier-note" style={{ fontSize: 13, color: 'rgb(var(--warning))' }}>
            {t(j.job_type === 'mechanical' ? 'earlierNoteMechanical' : 'earlierNote')}
          </span>
        )}
        {isOpen && (() => {
          const pick = assignPick[j.instance_id] ?? {}
          const from = pick.from || defaultTime(j)
          const to = pick.to || defaultEnd(j, from)
          const onJob = new Set(j.claims.map((c) => c.profile_id))
          const choices = staffList.filter((p) => canDoJob(p, j) && !onJob.has(p.profile_id))
          const set = (patch: { who?: string; from?: string; to?: string }) => setAssignPick((all) => ({ ...all, [j.instance_id]: { ...all[j.instance_id], ...patch } }))
          return (
            <div data-testid="jobs-assign-box" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', paddingTop: 4, borderTop: '1px dashed rgb(var(--border))' }}>
              <select className="input" aria-label={t('assignPerson')} data-testid="jobs-assign-person" value={pick.who ?? ''} style={{ maxWidth: 200 }}
                onChange={(e) => set({ who: e.target.value || undefined })}>
                <option value="">{t('assignPerson')}</option>
                {choices.map((p) => <option key={p.profile_id} value={p.profile_id}>{(p.name || p.email || '?') + (p.is_trainee && j.job_type === 'cleaning' ? ` (${t('traineeTag')})` : '')}</option>)}
              </select>
              <input type="datetime-local" className="input" aria-label={t('assignFrom')} data-testid="jobs-assign-from" value={from}
                onChange={(e) => set({ from: e.target.value })} style={{ maxWidth: 210 }} />
              <input type="datetime-local" className="input" aria-label={t('assignTo')} data-testid="jobs-assign-to" value={to}
                onChange={(e) => set({ to: e.target.value })} style={{ maxWidth: 210 }} />
              <button type="button" className="btn" disabled={busy === j.instance_id} data-testid="jobs-assign" onClick={() => assign(j)}>{t('assignButton')}</button>
            </div>
          )
        })()}
        {msg?.id === j.instance_id && (
          <span data-testid="jobs-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>
        )}
      </div>
    )
  }

  return (
    <section data-testid="jobs-board" data-loaded="true" data-view={view} style={card}>
      <strong>{view === 'team' ? t('teamTitle') : t('title')}</strong>
      <p style={muted}>{view === 'team' ? t('teamIntro') : assignMode && !me.can_manage ? t('introAssign') : t('intro')}</p>

      {view === 'team' && mode && (
        <div data-testid="jobs-mode" data-mode={mode} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 'var(--space-3)', borderRadius: 10, background: 'rgb(var(--surface-2, var(--border)) / 0.35)' }}>
          <label htmlFor="jobs-mode-select" style={{ fontWeight: 600, fontSize: 14 }}>{t('modeLabel')}</label>
          <select id="jobs-mode-select" className="input" data-testid="jobs-mode-select" value={mode} style={{ maxWidth: 360 }}
            onChange={(e) => saveMode(e.target.value as JobMode)}>
            {MODES.map((m) => <option key={m} value={m}>{t(`modes.${m}`)}</option>)}
          </select>
          <span style={muted}>{t(`modeHelp.${mode}`)}</span>
          {modeMsg && <span data-testid="jobs-mode-msg" role="status" style={{ fontSize: 13, color: modeMsg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{modeMsg.text}</span>}
        </div>
      )}

      {view === 'mine' && asks.length > 0 && (
        <div data-testid="jobs-asks" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {asks.map((j) => {
            const c = mineOf(j)!
            return (
              <div key={j.instance_id} data-testid="jobs-ask" style={{ padding: 'var(--space-3)', borderRadius: 10, border: '1px solid rgb(var(--warning) / 0.5)', background: 'rgb(var(--warning) / 0.08)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 14 }}>{t('askText', { type: typeLabel(j), van: van(j), time: j.job_time ? fmt(j.job_time) : '–' })}</span>
                {c.reply_by && <span style={muted}>{t('replyBy', { time: fmt(c.reply_by) })}</span>}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-primary" disabled={busy === c.id} data-testid="jobs-accept" onClick={() => answer(c.id, true)}>{t('accept')}</button>
                  <button type="button" className="btn" disabled={busy === c.id} data-testid="jobs-decline" onClick={() => answer(c.id, false)}>{t('decline')}</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {view === 'mine' && (
      <div data-testid="jobs-mine" data-range={range} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: 14 }}>{t('mineTitle')}</span>
          <div role="group" aria-label={t('rangeLabel')} style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {RANGES.map((r) => (
              <button key={r} type="button" className={range === r ? 'btn btn-primary' : 'btn btn-secondary'} aria-pressed={range === r}
                data-testid={`jobs-range-${r}`} style={{ fontSize: 13, padding: '4px 10px' }} onClick={() => setRange(r)}>
                {t(`range.${r}`)} ({mineIn(r).length + problemsIn(r).length})
              </button>
            ))}
          </div>
        </div>
        <span style={muted} data-testid="jobs-booked-month" data-count={bookedThisMonth}>{t('bookedMonth', { count: bookedThisMonth })}</span>
        {mineIn(range).length === 0 && problemsIn(range).length === 0 && <p style={muted}>{t('mineEmpty')}</p>}
        {mineIn(range).map((j) => {
          const c = mineOf(j)!
          const late = dayKey(c.planned_at) < todayKey
          return (
            <div key={j.instance_id} data-testid="jobs-mine-row" data-late={late ? 'true' : 'false'} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 'var(--space-2) var(--space-3)', borderRadius: 10, background: late ? 'rgb(var(--warning) / 0.1)' : 'rgb(var(--success) / 0.08)' }}>
              <span style={{ fontSize: 14, minWidth: 0 }}>
                <strong data-testid="jobs-mine-time">{claimTime(c)}</strong> · {typeLabel(j)} · {van(j)}
                <span style={{ ...muted, display: 'block' }}>{windowText(j)} · {people(j)}</span>
              </span>
              <button type="button" className="btn" disabled={busy === c.id} data-testid="jobs-drop" onClick={() => drop(c.id)}>{assignMode || extras[c.id]?.assigned ? t('cantDo') : t('drop')}</button>
            </div>
          )
        })}
        {problemsIn(range).map((p) => (
          <div key={p.id} data-testid="jobs-problem-row" data-issue-id={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 'var(--space-2) var(--space-3)', borderRadius: 10, background: p.blocking ? 'rgb(var(--error) / 0.08)' : 'rgb(var(--warning) / 0.08)' }}>
            <span style={{ fontSize: 14, minWidth: 0 }}>
              <strong>{p.planned_at ? fmt(p.planned_at) : '–'}</strong> · {t('typeProblem')} · {problemVan(p)}
              <span style={{ ...muted, display: 'block' }}>{p.title || t('problem.untitled')}{p.blocking ? ` · ${t('problem.blocking')}` : ''}</span>
            </span>
            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" disabled={busy === p.id} data-testid="jobs-problem-fixed" onClick={() => fixed(p.id)}>{t('problem.fixed')}</button>
              <button type="button" className="btn" disabled={busy === p.id} data-testid="jobs-problem-drop" onClick={() => dropProblem(p.id)}>{t('cantDo')}</button>
            </span>
            {msg?.id === p.id && <span data-testid="jobs-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>}
          </div>
        ))}
      </div>
      )}

      {view === 'team' && (
        <div data-testid="jobs-filters" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className={onlyOpen ? 'btn btn-primary' : 'btn btn-secondary'} aria-pressed={onlyOpen}
            data-testid="jobs-filter-unassigned" style={{ fontSize: 13, padding: '4px 10px' }} onClick={() => setOnlyOpen((v) => !v)}>
            {t('filterUnassigned')}
          </button>
          <select className="input" aria-label={t('filterTypeLabel')} data-testid="jobs-filter-type" value={typeFilter} style={{ maxWidth: 200 }}
            onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}>
            {TYPE_FILTERS.map((f) => <option key={f} value={f}>{t(`filterType.${f}`)}</option>)}
          </select>
        </div>
      )}

      {view === 'team' && teamProblems.length > 0 && (
        <div data-testid="jobs-team-problems" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <span style={{ fontWeight: 600, fontSize: 14 }}>{t('problemsTitle')}</span>
          {teamProblems.map((p) => (
            <div key={p.id} data-testid="jobs-team-problem" data-issue-id={p.id} data-unassigned={p.assigned_profile_id ? 'false' : 'true'}
              style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 'var(--space-3)', borderRadius: 10, border: `1px solid ${p.blocking ? 'rgb(var(--error) / 0.5)' : 'rgb(var(--border))'}` }}>
              <span style={{ fontSize: 14 }}><strong>{p.title || t('problem.untitled')}</strong> · {problemVan(p)}{p.blocking ? ` · ${t('problem.blocking')}` : ''}</span>
              <IssueOwner issueId={p.id} locale={locale} onChange={() => load()} />
            </div>
          ))}
        </div>
      )}

      {showOpen && (
      <div data-testid="jobs-open" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <span style={{ fontWeight: 600, fontSize: 14 }}>{view === 'team' ? t('teamJobsTitle') : t('openTitle')}</span>
        {byDay.size === 0 && <p style={muted}>{t('openEmpty')}</p>}
        {[...byDay.entries()].map(([k, jobs]) => (
          <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'rgb(var(--text-secondary))', textTransform: 'capitalize' }}>{dayLabel(jobs[0].return_at)}</span>
            {jobs.map(jobRow)}
          </div>
        ))}
      </div>
      )}

      {view === 'team' && companyId && (
        <TeamWeekGrid companyId={companyId} locale={locale} jobs={board.jobs} problems={problems} people={staffList} />
      )}
    </section>
  )
}
