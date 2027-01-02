'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { zonedInputToIso } from '@/lib/time/zonedInput'
import { useCanManage } from '@/components/staff/useCanManage'
import { useConfirm } from '@/components/ui/useConfirm'

// Booking page (migration 239): who is on this booking's cleaning / mechanical job, and when.
// Managers (243, Kevin 2026-12-31): add, remove or swap a person, before or after the work; after
// the work the change also changes pay (the database does that). Nothing shown to staff when nobody
// is on a job; managers always see the jobs so they can put someone on.

type JobType = 'cleaning' | 'mechanical'
type Row = {
  id: string; profile_id: string; checklist_instance_id: string; job_type: JobType; planned_at: string; status: string; is_trainee: boolean
  window_end: string | null; assigned: boolean
  staff: { name: string | null; email: string | null } | null
}
type Inst = { id: string; checklist_type: JobType; status: string }
type Person = { profile_id: string; name: string | null; email: string | null; can_clean: boolean | null; can_mechanical: boolean | null; is_trainee: boolean | null }

const ERRORS = ['full', 'trainee_full', 'already_on', 'cannot_do', 'not_allowed', 'not_found', 'bad_window']
const small: React.CSSProperties = { fontSize: 13, padding: '4px 10px', minHeight: 32 }

export default function BookingJobClaims({ bookingId, companyId, locale }: { bookingId: string; companyId: string; locale: string }) {
  const t = useTranslations('staffJobs')
  const th = useTranslations('hints')
  const tz = useTheme().company?.company_timezone || undefined
  const canManage = useCanManage()
  const [confirmDialog, askConfirm] = useConfirm()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[] | null>(null)
  const [insts, setInsts] = useState<Inst[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ job: string; ok: boolean; text: string } | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    let off = false
    supabase.from('job_claims')
      .select('id, profile_id, checklist_instance_id, job_type, planned_at, status, is_trainee, window_end, assigned, staff:staff_profiles!job_claims_profile_id_fkey(name, email)')
      .eq('company_id', companyId).eq('booking_id', bookingId).in('status', ['active', 'needs_reply'])
      .order('planned_at')
      .then(({ data }) => { if (!off) setRows((data ?? []) as unknown as Row[]) })
    return () => { off = true }
  }, [supabase, bookingId, companyId, tick])

  // Managers: the booking's jobs and the people who can be put on them.
  useEffect(() => {
    if (canManage !== true) return
    let off = false
    Promise.all([
      supabase.from('checklist_instances').select('id, checklist_type, status')
        .eq('company_id', companyId).eq('booking_id', bookingId).in('checklist_type', ['cleaning', 'mechanical']),
      supabase.from('staff_profiles').select('profile_id, name, email, can_clean, can_mechanical, is_trainee')
        .eq('company_id', companyId).eq('active', true).order('name'),
    ]).then(([{ data: i }, { data: p }]) => {
      if (off) return
      setInsts((i ?? []) as Inst[])
      setPeople(((p ?? []) as Person[]).filter((x) => x.can_clean || x.can_mechanical || x.is_trainee))
    })
    return () => { off = true }
  }, [supabase, bookingId, companyId, canManage, tick])

  const manage = async (inst: Inst, action: 'add' | 'remove' | 'swap', profileId?: string, claim?: Row) => {
    const fromV = pick[`from:${inst.id}`] || '', toV = pick[`to:${inst.id}`] || ''
    if (action === 'add' && (!!fromV !== !!toV)) { setMsg({ job: inst.id, ok: false, text: t('manageErrors.bad_window') }); return }
    const who = (p?: Person) => p?.name || p?.email || '?'
    const claimName = claim?.staff?.name || claim?.staff?.email || '?'
    const person = people.find((p) => p.profile_id === profileId)
    const question = action === 'remove' ? t('manageConfirmRemove', { name: claimName })
      : action === 'swap' ? t('manageConfirmSwap', { from: claimName, to: who(person) })
      : t('manageConfirmAdd', { name: who(person) })
    const doneNote = inst.status === 'completed' ? `\n${t('manageDoneNote')}` : ''
    if (!(await askConfirm(question + doneNote, { danger: action === 'remove' }))) return
    setBusy(true); setMsg(null)
    // 244: Add with a from/to time gives the person that window (assign_job); without, the job's time.
    const win = action === 'add' && fromV && toV ? { from: fromV, to: toV } : null
    const { data, error } = win
      ? await supabase.rpc('assign_job', {
          p_instance_id: inst.id, p_profile_id: profileId ?? null,
          p_start: zonedInputToIso(win.from, tz), p_end: zonedInputToIso(win.to, tz),
        })
      : await supabase.rpc('manage_job_claim', {
          p_instance_id: inst.id, p_action: action, p_profile_id: profileId ?? null, p_claim_id: claim?.id ?? null,
        })
    setBusy(false)
    const res = data as { ok?: boolean; error?: string } | null
    if (error || !res?.ok) {
      const code = res?.error && ERRORS.includes(res.error) ? res.error : 'failed'
      setMsg({ job: inst.id, ok: false, text: t(`manageErrors.${code}`) })
      return
    }
    setPick((all) => ({ ...all, [inst.id]: '', [`swap:${claim?.id}`]: '', [`from:${inst.id}`]: '', [`to:${inst.id}`]: '' }))
    setMsg({ job: inst.id, ok: true, text: t('manageSaved') })
    reload()
  }

  if (!rows) return null
  const manager = canManage === true
  if (rows.length === 0 && !(manager && insts.length > 0)) return null
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  const nameOf = (r: Row) => r.staff?.name || r.staff?.email || '?'
  const hhmm = (iso: string) => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  // 244: an assigned window shows as "Fri 3 May, 10:00–13:00"; a person a manager put on is marked.
  const when = (r: Row) => (r.window_end ? t('windowTime', { from: time(r.planned_at), to: hhmm(r.window_end) }) : time(r.planned_at))
    + (r.assigned ? ` (${t('assignedTag')})` : '')
  const canDo = (p: Person, type: JobType) => type === 'cleaning' ? !!(p.can_clean || p.is_trainee) : !!p.can_mechanical

  // Staff view (and jobs without a checklist row for managers): one line per job.
  const line = (type: JobType) => {
    const mine = rows.filter((r) => r.job_type === type)
    if (!mine.length) return null
    const names = mine.filter((r) => !r.is_trainee)
      .map((r) => `${nameOf(r)} ${when(r)}${r.status === 'needs_reply' ? ` (${t('asked')})` : ''}`).join(', ')
    const trainees = mine.filter((r) => r.is_trainee).length
    return (
      <div key={type} data-testid={`booking-job-${type}`} style={{ fontSize: 14 }}>
        <strong>{t(type === 'mechanical' ? 'typeMechanical' : 'typeCleaning')}:</strong> {names || '–'}
        {trainees > 0 ? ` (${t('plusTrainees', { count: trainees })})` : ''}
      </div>
    )
  }

  const managed = (inst: Inst) => {
    const type = inst.checklist_type
    const mine = rows.filter((r) => r.checklist_instance_id === inst.id)
    const places = type === 'mechanical' ? 1 : 2
    const regular = mine.filter((r) => !r.is_trainee).length
    const hasTrainee = mine.some((r) => r.is_trainee)
    const onJob = new Set(mine.map((r) => r.profile_id))
    const free = people.filter((p) => canDo(p, type) && !onJob.has(p.profile_id))
    const asTrainee = (p: Person) => type === 'cleaning' && !!p.is_trainee
    const addable = free.filter((p) => asTrainee(p) ? !hasTrainee : regular < places)
    return (
      <div key={inst.id} data-testid={`booking-job-${type}`} data-job-id={inst.id} data-done={inst.status === 'completed' ? 'true' : 'false'}
        style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
        <strong>
          {t(type === 'mechanical' ? 'typeMechanical' : 'typeCleaning')}
          <span style={{ fontWeight: 400, color: 'rgb(var(--muted))' }}> · {t('places', { taken: regular, places })}{hasTrainee ? ` · ${t('plusTrainees', { count: 1 })}` : ''}</span>
        </strong>
        {inst.status === 'completed' && <span data-testid="booking-job-done-note" style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>{t('manageDoneNote')}</span>}
        {mine.length === 0 && <span style={{ color: 'rgb(var(--muted))' }}>{t('manageNobody')}</span>}
        {mine.map((r) => {
          const swapKey = `swap:${r.id}`
          // Who can take this place: the person leaving frees their own kind of place.
          const swapTo = free.filter((p) => r.is_trainee
            ? (asTrainee(p) || regular < places)
            : (asTrainee(p) ? !hasTrainee : true))
          return (
            <div key={r.id} data-testid="booking-job-person" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <span style={{ minWidth: 0 }}>
                {nameOf(r)}{r.is_trainee ? ` (${t('traineeTag')})` : ''} · {when(r)}{r.status === 'needs_reply' ? ` (${t('asked')})` : ''}
              </span>
              <button type="button" className="btn" style={small} disabled={busy} data-testid="booking-job-remove" {...hint(th('tmJobRemove'))} onClick={() => manage(inst, 'remove', undefined, r)}>
                {t('manageRemove')}
              </button>
              {swapTo.length > 0 && (
                <select className="input" aria-label={t('manageSwap')} data-testid="booking-job-swap" disabled={busy} value={pick[swapKey] ?? ''}
                  style={{ ...small, maxWidth: 200 }}
                  onChange={(e) => { const v = e.target.value; setPick((all) => ({ ...all, [swapKey]: v })); if (v) void manage(inst, 'swap', v, r) }}>
                  <option value="">{t('manageSwap')}</option>
                  {swapTo.map((p) => <option key={p.profile_id} value={p.profile_id}>{p.name || p.email}{p.is_trainee ? ` (${t('traineeTag')})` : ''}</option>)}
                </select>
              )}
            </div>
          )
        })}
        {addable.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <select className="input" aria-label={t('managePick')} data-testid="booking-job-add-pick" disabled={busy} value={pick[inst.id] ?? ''}
              style={{ ...small, maxWidth: 220 }} onChange={(e) => setPick((all) => ({ ...all, [inst.id]: e.target.value }))}>
              <option value="">{t('managePick')}</option>
              {addable.map((p) => <option key={p.profile_id} value={p.profile_id}>{p.name || p.email}{p.is_trainee ? ` (${t('traineeTag')})` : ''}</option>)}
            </select>
            <input type="datetime-local" className="input" aria-label={t('assignFrom')} data-testid="booking-job-add-from" disabled={busy}
              value={pick[`from:${inst.id}`] ?? ''} style={{ ...small, maxWidth: 200 }}
              onChange={(e) => setPick((all) => ({ ...all, [`from:${inst.id}`]: e.target.value }))} />
            <input type="datetime-local" className="input" aria-label={t('assignTo')} data-testid="booking-job-add-to" disabled={busy}
              value={pick[`to:${inst.id}`] ?? ''} style={{ ...small, maxWidth: 200 }}
              onChange={(e) => setPick((all) => ({ ...all, [`to:${inst.id}`]: e.target.value }))} />
            <button type="button" className="btn btn-secondary" style={small} disabled={busy || !pick[inst.id]} data-testid="booking-job-add" {...hint(th('tmJobAdd'))}
              onClick={() => manage(inst, 'add', pick[inst.id])}>
              {t('manageAdd')}
            </button>
          </div>
        )}
        {msg?.job === inst.id && (
          <span role="status" data-testid="booking-job-msg" style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>
        )}
      </div>
    )
  }

  return (
    <div data-testid="booking-job-claims" data-manage={manager ? 'true' : 'false'}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-3) var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      {confirmDialog}
      {manager && insts.length > 0
        ? [...insts].sort((a, b) => a.checklist_type.localeCompare(b.checklist_type)).map(managed)
        : <>{line('cleaning')}{line('mechanical')}</>}
      <Link {...hint(th('opsMineJobs'))} href={`/${locale}/staff/availability`} style={{ fontSize: 13, color: 'rgb(var(--brand))' }}>{t('openMyJobs')}</Link>
    </div>
  )
}
