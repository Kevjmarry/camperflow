'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { appNowMs } from '@/lib/time/appNow'
import { zonedInput, zonedInputToIso } from '@/lib/time/zonedInput'
import { useTheme } from '@/contexts/ThemeContext'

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

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px', minWidth: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }
const DAY = 86_400_000

export default function JobBoard({ locale }: { locale: string }) {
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
  const supabase = useMemo(() => createClient(), [])
  const [board, setBoard] = useState<Board | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)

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
      setBoard(res && !res.error && Array.isArray(res.jobs) ? res : null)
      setLoaded(true)
    })
    return () => { off = true }
  }, [supabase, tick])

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
      const code = res?.error && ['outside_window', 'time_off', 'full', 'trainee_full', 'already_claimed', 'not_allowed', 'job_done', 'booking_not_active'].includes(res.error) ? res.error : 'failed'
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
  const drop = async (claimId: string) => {
    setBusy(claimId)
    await supabase.rpc('withdraw_job_claim', { p_claim_id: claimId })
    setBusy(null)
    load()
  }

  if (!loaded) return <section data-testid="jobs-board" data-loaded="false" style={card}><p style={muted}>{t('loading')}</p></section>
  if (!board) return null
  const { me } = board
  if (!me.can_clean && !me.can_mechanical && !me.is_trainee && !me.can_manage) return null

  const mineOf = (j: Job) => j.claims.find((c) => c.mine)
  const asks = board.jobs.filter((j) => mineOf(j)?.status === 'needs_reply')
  const mine = board.jobs.filter((j) => mineOf(j)?.status === 'active')
  const open = board.jobs.filter((j) => !mineOf(j))
  const byDay = new Map<string, Job[]>()
  for (const j of open) { const k = dayKey(j.return_at); byDay.set(k, [...(byDay.get(k) ?? []), j]) }

  const van = (j: Job) => [j.vehicle_name, j.registration_plate].filter(Boolean).join(' · ') || j.booking_number || ''
  const windowText = (j: Job) => j.next_pickup_at
    ? t('window', { from: fmt(j.return_at), until: fmt(j.next_pickup_at) })
    : t('windowOpen', { from: fmt(j.return_at) })
  const people = (j: Job) => {
    const regular = j.claims.filter((c) => !c.is_trainee)
    const trainees = j.claims.filter((c) => c.is_trainee)
    const names = regular.map((c) => `${c.name ?? '?'}${c.status === 'needs_reply' ? ` (${t('asked')})` : ''}`).join(', ')
    const taken = t('places', { taken: regular.length, places: j.places })
    return [taken, names, trainees.length ? t('trainees', { count: trainees.length }) : ''].filter(Boolean).join(' · ')
  }
  const typeLabel = (j: Job) => t(j.job_type === 'mechanical' ? 'typeMechanical' : 'typeCleaning')

  return (
    <section data-testid="jobs-board" data-loaded="true" style={card}>
      <strong>{t('title')}</strong>
      <p style={muted}>{t('intro')}</p>

      {asks.length > 0 && (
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

      <div data-testid="jobs-mine" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <span style={{ fontWeight: 600, fontSize: 14 }}>{t('mineTitle')}</span>
        {mine.length === 0 && <p style={muted}>{t('mineEmpty')}</p>}
        {mine.map((j) => {
          const c = mineOf(j)!
          return (
            <div key={j.instance_id} data-testid="jobs-mine-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: 'var(--space-2) var(--space-3)', borderRadius: 10, background: 'rgb(var(--success) / 0.08)' }}>
              <span style={{ fontSize: 14, minWidth: 0 }}>
                <strong>{fmt(c.planned_at)}</strong> · {typeLabel(j)} · {van(j)}
                <span style={{ ...muted, display: 'block' }}>{windowText(j)} · {people(j)}</span>
              </span>
              <button type="button" className="btn" disabled={busy === c.id} data-testid="jobs-drop" onClick={() => drop(c.id)}>{t('drop')}</button>
            </div>
          )
        })}
      </div>

      <div data-testid="jobs-open" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <span style={{ fontWeight: 600, fontSize: 14 }}>{t('openTitle')}</span>
        {open.length === 0 && <p style={muted}>{t('openEmpty')}</p>}
        {[...byDay.entries()].map(([k, jobs]) => (
          <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'rgb(var(--text-secondary))', textTransform: 'capitalize' }}>{dayLabel(jobs[0].return_at)}</span>
            {jobs.map((j) => {
              const regular = j.claims.filter((c) => !c.is_trainee).length
              const canDo = j.job_type === 'cleaning' ? (me.can_clean || me.is_trainee) : me.can_mechanical
              const full = regular >= j.places
              const min = earliest(j)
              const max = j.next_pickup_at ? toLocalInput(Date.parse(j.next_pickup_at) - 60_000) : undefined
              const value = picked[j.instance_id] ?? defaultTime(j)
              const earlier = !me.is_trainee && beatsPlanned(j, value)
              return (
                <div key={j.instance_id} data-testid="jobs-open-row" data-job-type={j.job_type} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 'var(--space-3)', borderRadius: 10, border: '1px solid rgb(var(--border))' }}>
                  <span style={{ fontSize: 14 }}><strong>{typeLabel(j)}</strong> · {van(j)}</span>
                  <span style={muted}>{windowText(j)}</span>
                  <span style={muted} data-testid="jobs-people">{people(j)}{j.job_time ? ` · ${t('jobTime', { time: fmt(j.job_time) })}` : ''}</span>
                  {canDo && (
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
                  {canDo && earlier && (
                    <span data-testid="jobs-earlier-note" style={{ fontSize: 13, color: 'rgb(var(--warning))' }}>
                      {t(j.job_type === 'mechanical' ? 'earlierNoteMechanical' : 'earlierNote')}
                    </span>
                  )}
                  {msg?.id === j.instance_id && (
                    <span data-testid="jobs-msg" role="status" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}
