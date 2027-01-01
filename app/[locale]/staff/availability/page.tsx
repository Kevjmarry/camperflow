'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { TIME_OFF_COLS, TIME_OFF_PARTS, dayState, hhmm, monthDays, needsAvailability, type TimeOff, type TimeOffPart } from '@/lib/staff/availability'
import TeamAvailability from '@/components/staff/availability/TeamAvailability'
import JobBoard, { type JobView } from '@/components/staff/jobs/JobBoard'
import MyEarnings from '@/components/staff/jobs/MyEarnings'
import { Legend, STATE_COLORS } from '@/components/staff/availability/shared'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Staff availability (migration 177): every staff member blocks the days or part days they can't
// work. Managers also see the team calendar, the blocks waiting for approval and the company switch.
// Admins and managers have no availability of their own unless they also clean or fix vans (Kevin 2026-12-24).
// Two tabs for managers (Kevin 2027-01-01): "Mine" is what a cleaner or mechanic sees (my jobs, my
// problems, my pay, my time off); "Team" is the manager's part (setting, everyone's jobs and problems,
// giving out, who works when, time off to approve). ?tab=team opens Team. Staff see Mine only.

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px', minWidth: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 14 }
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14, minWidth: 0 }

export default function AvailabilityPage() {
  const t = useTranslations('staffAvailability')
  const tHint = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const { locale } = useParams<{ locale: string }>()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id

  const [me, setMe] = useState<{ profileId: string; manager: boolean; needs: boolean } | null>(null)
  const [mine, setMine] = useState<TimeOff[]>([])
  const [loaded, setLoaded] = useState(false)
  // The first render uses the real clock, like the server; the company clock (frozen demo date)
  // follows right after mounting. Reading it during render broke hydration (React #418).
  const [today, setToday] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [month, setMonth] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() } })
  useEffect(() => {
    const d = appNow()
    setToday(d.toLocaleDateString('en-CA'))
    setMonth({ y: d.getFullYear(), m: d.getMonth() })
  }, [])

  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [part, setPart] = useState<TimeOffPart>('full')
  const [fromTime, setFromTime] = useState('08:00')
  const [toTime, setToTime] = useState('12:00')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string; status?: string } | null>(null)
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
    const { data } = await supabase.from('staff_unavailability').select(TIME_OFF_COLS)
      .eq('company_id', companyId).eq('profile_id', profile.profile_id)
      .order('start_date', { ascending: false }).limit(200)
    setMine((data ?? []) as TimeOff[])
    setLoaded(true)
  }, [supabase, companyId, locale, router])

  useEffect(() => { load() }, [load])

  const submit = async () => {
    setMsg(null)
    if (!start || (end && end < start)) { setMsg({ ok: false, text: t('errors.invalid_dates') }); return }
    setBusy(true)
    const { data, error } = await supabase.rpc('request_time_off', {
      p_start: start, p_end: end || start, p_part: part,
      p_start_time: part === 'hours' ? fromTime : null, p_end_time: part === 'hours' ? toTime : null,
      p_note: note.trim() || null,
    })
    setBusy(false)
    const res = data as { id?: string; status?: string; error?: string } | null
    if (error || !res?.id) {
      const code = res?.error && ['invalid_dates', 'invalid_time', 'note_too_long'].includes(res.error) ? res.error : 'failed'
      setMsg({ ok: false, text: t(`errors.${code}`) })
      return
    }
    setMsg({ ok: true, status: res.status, text: res.status === 'pending' ? t('sentPending') : t('sentApproved') })
    setStart(''); setEnd(''); setNote(''); setPart('full')
    load()
  }

  const cancel = async (id: string) => {
    if (!(await askConfirm(t('confirmCancel'), { danger: true }))) return
    const { data } = await supabase.rpc('cancel_time_off', { p_id: id })
    if ((data as { ok?: boolean } | null)?.ok) load()
  }

  const days = monthDays(month.y, month.m)
  const lead = (new Date(Date.UTC(month.y, month.m, 1)).getUTCDay() + 6) % 7 // Monday first
  const monthLabel = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(month.y, month.m, 1)))
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + i))))
  const fmt = (d: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
  const when = (b: TimeOff) => {
    const dates = b.start_date === b.end_date ? fmt(b.start_date) : `${fmt(b.start_date)} – ${fmt(b.end_date)}`
    const p = b.part === 'hours' ? `${hhmm(b.start_time)}–${hhmm(b.end_time)}` : t(`part.${b.part}`)
    return `${dates} · ${p}`
  }
  const shift = (n: number) => setMonth(({ y, m }) => { const d = new Date(Date.UTC(y, m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() } })
  const view: JobView = me?.manager ? (tab ?? 'mine') : 'mine'
  const upcoming = mine.filter((b) => b.end_date >= today)
  const past = mine.filter((b) => b.end_date < today).slice(0, 10)

  return (
    <PageContainer maxWidth="1400px">
      {confirmDialog}
      <div data-testid="avail-page" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>{t('title')}</h1>
            {view === 'mine' && (me && !me.needs
              ? <p data-testid="avail-not-needed" style={muted}>{t('notNeeded')}</p>
              : <p style={muted}>{t('intro')}</p>)}
          </div>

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

          {/* My earnings (240): own counted jobs, owed, paid, still to pay. */}
          {view === 'mine' && <MyEarnings />}

          {view === 'mine' && (!me || me.needs) && (<>
          {/* Block time */}
          <section data-testid="avail-form" style={card}>
            <strong>{t('form.title')}</strong>
            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <label style={{ ...label, flex: '1 1 140px' }}>{t('form.from')}
                <input className="input" type="date" min={today} value={start} data-testid="avail-start"
                  onChange={(e) => { setStart(e.target.value); if (end && end < e.target.value) setEnd('') }} />
              </label>
              <label style={{ ...label, flex: '1 1 140px' }}>{t('form.to')}
                <input className="input" type="date" min={start || today} value={end} data-testid="avail-end" onChange={(e) => setEnd(e.target.value)} />
              </label>
              <label style={{ ...label, flex: '1 1 160px' }}>{t('form.part')}
                <select className="input" value={part} data-testid="avail-part" onChange={(e) => setPart(e.target.value as TimeOffPart)}>
                  {TIME_OFF_PARTS.map((p) => <option key={p} value={p}>{t(`part.${p}`)}</option>)}
                </select>
              </label>
            </div>
            {part === 'hours' && (
              <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                <label style={{ ...label, flex: '1 1 120px' }}>{t('form.fromTime')}
                  <input className="input" type="time" value={fromTime} data-testid="avail-from-time" onChange={(e) => setFromTime(e.target.value)} />
                </label>
                <label style={{ ...label, flex: '1 1 120px' }}>{t('form.toTime')}
                  <input className="input" type="time" value={toTime} data-testid="avail-to-time" onChange={(e) => setToTime(e.target.value)} />
                </label>
              </div>
            )}
            <label style={label}>{t('form.note')}
              <input className="input" type="text" maxLength={200} value={note} placeholder={t('form.notePlaceholder')} data-testid="avail-note" onChange={(e) => setNote(e.target.value)} />
            </label>
            <p style={muted}>{t('form.help')}</p>
            <div>
              <button type="button" className="btn btn-primary" disabled={busy || !start} data-testid="avail-submit" {...hint(tHint('timeOffRequest'))} onClick={submit}>{t('form.submit')}</button>
            </div>
            {msg && (
              <p role="status" data-testid="avail-msg" data-ok={msg.ok ? 'true' : 'false'} data-status={msg.status ?? ''}
                style={{ ...muted, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>
            )}
          </section>

          {/* My month */}
          <section style={card}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary" data-testid="avail-prev" onClick={() => shift(-1)} aria-label={t('prev')}>‹</button>
              <strong data-testid="avail-month" style={{ flex: 1, textAlign: 'center', textTransform: 'capitalize' }}>{monthLabel}</strong>
              <button type="button" className="btn btn-secondary" data-testid="avail-next" onClick={() => shift(1)} aria-label={t('next')}>›</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
              {weekdays.map((w, i) => <div key={i} style={{ textAlign: 'center', fontSize: 12, color: 'rgb(var(--muted))' }}>{w}</div>)}
              {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} />)}
              {days.map((d) => {
                const s = dayState(mine, d)
                return (
                  <div key={d} data-testid="avail-day" data-date={d} data-state={s} title={s === 'free' ? undefined : t(`state.${s}`)}
                    style={{ textAlign: 'center', padding: '8px 0', borderRadius: 6, fontSize: 14, background: STATE_COLORS[s],
                      outline: d === today ? '2px solid rgb(var(--brand) / 0.6)' : undefined, opacity: d < today ? 0.5 : 1 }}>
                    {Number(d.slice(8))}
                  </div>
                )
              })}
            </div>
            <Legend t={t} />
          </section>

          {/* My blocks */}
          <section data-testid="avail-mine" style={card}>
            <strong>{t('mine.title')}</strong>
            {upcoming.length === 0 && <p style={muted}>{t('mine.none')}</p>}
            {[...upcoming].reverse().map((b) => (
              <div key={b.id} data-testid={`avail-item-${b.id}`} data-status={b.status}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-2)' }}>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{when(b)}</div>
                  {b.note && <div style={{ ...muted, fontSize: 13 }}>{b.note}</div>}
                  {b.status === 'declined' && b.decline_reason && <div style={{ ...muted, fontSize: 13 }}>{t('mine.reason', { reason: b.decline_reason })}</div>}
                </div>
                <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgb(var(--muted) / 0.12)' }}>{t(`status.${b.status}`)}</span>
                {(b.status === 'pending' || b.status === 'approved') && (
                  <button {...hint(tHint('timeOffCancel'))} type="button" className="btn btn-secondary" data-testid={`avail-cancel-${b.id}`} onClick={() => cancel(b.id)}>{t('mine.cancel')}</button>
                )}
              </div>
            ))}
            {past.length > 0 && (
              <details>
                <summary style={{ cursor: 'pointer', fontSize: 14 }}>{t('mine.past')}</summary>
                {past.map((b) => <p key={b.id} style={{ ...muted, fontSize: 13 }}>{when(b)} · {t(`status.${b.status}`)}</p>)}
              </details>
            )}
          </section>
          </>)}
          </div>
        </div>

        {me?.manager && view === 'team' && companyId && <TeamAvailability companyId={companyId} locale={locale} />}
      </div>
    </PageContainer>
  )
}
