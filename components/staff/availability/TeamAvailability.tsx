'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { TIME_OFF_COLS, dayState, hhmm, monthDays, type TimeOff } from '@/lib/staff/availability'
import { Legend, STATE_COLORS } from './shared'

// Staff availability (177), managers only: the company switch (time off needs approval), the blocks
// waiting for approval (approve / decline with a reason) and the team calendar (people × days),
// filtered by job (the existing Cleaning / Mechanical capabilities, or managers).

type Person = { profile_id: string; name: string; email: string; role: string; can_manage: boolean; can_clean: boolean; can_mechanical: boolean }
type Job = 'all' | 'cleaning' | 'mechanical' | 'managers'

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px', minWidth: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 14 }

export default function TeamAvailability({ companyId, locale }: { companyId: string; locale: string }) {
  const t = useTranslations('staffAvailability')
  const supabase = useMemo(() => createClient(), [])
  const [people, setPeople] = useState<Person[]>([])
  const [blocks, setBlocks] = useState<TimeOff[]>([])
  const [approval, setApproval] = useState<boolean | null>(null)
  const [approvalMsg, setApprovalMsg] = useState('')
  const [job, setJob] = useState<Job>('all')
  const [month, setMonth] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() } })
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    const today = new Date().toLocaleDateString('en-CA')
    const from = new Date(Date.UTC(month.y, month.m, 1)).toISOString().slice(0, 10)
    const to = new Date(Date.UTC(month.y, month.m + 1, 0)).toISOString().slice(0, 10)
    const [pRes, bRes, pendRes, sRes] = await Promise.all([
      supabase.from('staff_profiles').select('profile_id, name, email, role, can_manage, can_clean, can_mechanical')
        .eq('company_id', companyId).eq('active', true).order('name'),
      supabase.from('staff_unavailability').select(TIME_OFF_COLS).eq('company_id', companyId)
        .lte('start_date', to).gte('end_date', from).in('status', ['approved', 'pending']),
      supabase.from('staff_unavailability').select(TIME_OFF_COLS).eq('company_id', companyId)
        .eq('status', 'pending').gte('end_date', today).order('start_date'),
      supabase.from('company_settings').select('staff_time_off_approval').eq('id', companyId).maybeSingle(),
    ])
    setPeople((pRes.data ?? []) as Person[])
    const monthRows = (bRes.data ?? []) as TimeOff[]
    const pendingRows = (pendRes.data ?? []) as TimeOff[]
    const byId = new Map<string, TimeOff>()
    for (const b of [...monthRows, ...pendingRows]) byId.set(b.id, b)
    setBlocks(Array.from(byId.values()))
    setApproval(!!(sRes.data as { staff_time_off_approval?: boolean } | null)?.staff_time_off_approval)
    setLoaded(true)
  }, [supabase, companyId, month])

  useEffect(() => { load() }, [load])

  const saveApproval = async (on: boolean) => {
    setApprovalMsg('')
    setApproval(on) // show the change at once; put it back if the save fails
    const { error } = await supabase.from('company_settings').update({ staff_time_off_approval: on }).eq('id', companyId)
    if (error) { setApproval(!on); setApprovalMsg(t('team.saveFailed')); return }
    setApprovalMsg(t('team.saved'))
  }

  const decide = async (id: string, approve: boolean) => {
    setBusyId(id)
    const { data } = await supabase.rpc('decide_time_off', { p_id: id, p_approve: approve, p_reason: approve ? null : (reasons[id]?.trim() || null) })
    setBusyId(null)
    if ((data as { ok?: boolean } | null)?.ok) load()
  }

  const nameOf = (id: string) => { const p = people.find((x) => x.profile_id === id); return p ? (p.name?.trim() || p.email) : '—' }
  const fmt = (d: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
  const when = (b: TimeOff) => {
    const dates = b.start_date === b.end_date ? fmt(b.start_date) : `${fmt(b.start_date)} – ${fmt(b.end_date)}`
    return `${dates} · ${b.part === 'hours' ? `${hhmm(b.start_time)}–${hhmm(b.end_time)}` : t(`part.${b.part}`)}`
  }
  const shown = people.filter((p) => job === 'all'
    || (job === 'cleaning' && p.can_clean) || (job === 'mechanical' && p.can_mechanical)
    || (job === 'managers' && (p.role === 'admin' || p.can_manage)))
  const days = monthDays(month.y, month.m)
  const today = new Date().toLocaleDateString('en-CA')
  const pending = blocks.filter((b) => b.status === 'pending' && b.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date))
  const monthLabel = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(month.y, month.m, 1)))
  const shift = (n: number) => setMonth(({ y, m }) => { const d = new Date(Date.UTC(y, m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() } })

  return (
    <div data-testid="avail-team-section" data-loaded={loaded ? 'true' : 'false'} className="surface page-surface" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 19 }}>{t('team.title')}</h2>
        <p style={muted}>{t('team.intro')}</p>
      </div>

      {/* Company switch */}
      <section id="availability-approval" style={card}>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: 14, cursor: 'pointer' }}>
          <input type="checkbox" data-testid="avail-approval" checked={approval === true} disabled={approval === null}
            onChange={(e) => saveApproval(e.target.checked)} style={{ marginTop: 3 }} />
          <span><strong>{t('team.approval')}</strong><br /><span style={muted}>{t('team.approvalHelp')}</span></span>
        </label>
        {approvalMsg && <p role="status" data-testid="avail-approval-msg" style={muted}>{approvalMsg}</p>}
      </section>

      {/* Waiting for approval */}
      <section data-testid="avail-pending" data-count={pending.length} style={card}>
        <strong>{t('team.pendingTitle', { n: pending.length })}</strong>
        {pending.length === 0 && <p style={muted}>{t('team.pendingNone')}</p>}
        {pending.map((b) => (
          <div key={b.id} data-testid={`avail-pending-${b.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-2)' }}>
            <div style={{ fontSize: 14 }}><strong>{nameOf(b.profile_id)}</strong> · {when(b)}</div>
            {b.note && <div style={{ ...muted, fontSize: 13 }}>{b.note}</div>}
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn btn-primary" disabled={busyId === b.id} data-testid={`avail-approve-${b.id}`} onClick={() => decide(b.id, true)}>{t('team.approve')}</button>
              <input className="input" type="text" maxLength={200} placeholder={t('team.reasonPlaceholder')} value={reasons[b.id] ?? ''}
                data-testid={`avail-reason-${b.id}`} onChange={(e) => setReasons((r) => ({ ...r, [b.id]: e.target.value }))} style={{ flex: '1 1 160px', width: 'auto', minWidth: 0 }} />
              <button type="button" className="btn btn-secondary" disabled={busyId === b.id} data-testid={`avail-decline-${b.id}`} onClick={() => decide(b.id, false)}>{t('team.decline')}</button>
            </div>
          </div>
        ))}
      </section>

      {/* Team calendar */}
      <section style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" data-testid="avail-team-prev" onClick={() => shift(-1)} aria-label={t('prev')}>‹</button>
          <strong data-testid="avail-team-month" style={{ flex: 1, textAlign: 'center', textTransform: 'capitalize' }}>{monthLabel}</strong>
          <button type="button" className="btn btn-secondary" data-testid="avail-team-next" onClick={() => shift(1)} aria-label={t('next')}>›</button>
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14, maxWidth: 260 }}>{t('team.job')}
          <select className="input" value={job} data-testid="avail-job" onChange={(e) => setJob(e.target.value as Job)}>
            {(['all', 'cleaning', 'mechanical', 'managers'] as const).map((j) => <option key={j} value={j}>{t(`team.jobs.${j}`)}</option>)}
          </select>
        </label>
        <div style={{ overflowX: 'auto' }}>
          <table data-testid="avail-team" style={{ borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr>
                <th style={{ position: 'sticky', left: 0, background: 'rgb(var(--surface))', textAlign: 'left', padding: '4px 8px', minWidth: 120 }}>{t('team.person')}</th>
                {days.map((d) => <th key={d} style={{ padding: '4px 2px', minWidth: 24, fontWeight: d === today ? 800 : 500 }}>{Number(d.slice(8))}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const own = blocks.filter((b) => b.profile_id === p.profile_id)
                return (
                  <tr key={p.profile_id} data-testid={`avail-team-row-${p.profile_id}`}>
                    <td style={{ position: 'sticky', left: 0, background: 'rgb(var(--surface))', padding: '4px 8px', whiteSpace: 'nowrap' }}>{p.name?.trim() || p.email}</td>
                    {days.map((d) => {
                      const s = dayState(own, d)
                      return <td key={d} data-testid="avail-team-cell" data-profile={p.profile_id} data-date={d} data-state={s}
                        title={s === 'free' ? undefined : t(`state.${s}`)}
                        style={{ height: 22, background: STATE_COLORS[s], border: '1px solid rgb(var(--border) / 0.6)' }} />
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {shown.length === 0 && <p style={muted}>{t('team.nobody')}</p>}
        <Legend t={t} />
      </section>
    </div>
  )
}
