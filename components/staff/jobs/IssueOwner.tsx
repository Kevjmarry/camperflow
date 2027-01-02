'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { appNowMs } from '@/lib/time/appNow'
import { zonedInput, zonedInputToIso } from '@/lib/time/zonedInput'
import { useTheme } from '@/contexts/ThemeContext'

// 245 (Kevin 2027-01-01): a van problem becomes a job. Shows who is fixing it and when; mechanics
// and managers take it ("I'll fix it"), managers give it to a mechanic or manager, the owner or a
// manager drops it. The database (set_issue_owner) checks every rule; this only asks.

type Me = { profile_id: string; manager: boolean; mechanic: boolean }
type Person = { profile_id: string; name: string | null; email: string | null }
export type IssueOwnerState = { assigned_profile_id: string | null; planned_at: string | null }
/** A list of problems (Problems page, Team tab) loads "me" and the people once for every row. */
export type IssueOwnerShared = { me: Me; people: Person[] }

/** Who I am and who can fix problems (mechanics and managers) in this company: one load for a whole list. */
export async function loadIssueOwnerShared(supabase: ReturnType<typeof createClient>, companyId: string): Promise<IssueOwnerShared | null> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const [{ data: p }, { data: list }] = await Promise.all([
    supabase.from('staff_profiles').select('profile_id, role, can_manage, can_mechanical')
      .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle(),
    supabase.from('staff_profiles').select('profile_id, name, email, role, can_manage, can_mechanical')
      .eq('company_id', companyId).eq('active', true).order('name'),
  ])
  if (!p) return null
  const me = p as { profile_id: string; role: string | null; can_manage: boolean | null; can_mechanical: boolean | null }
  return {
    me: { profile_id: me.profile_id, manager: me.role === 'admin' || me.can_manage === true, mechanic: me.can_mechanical === true },
    people: ((list ?? []) as (Person & { role: string; can_manage: boolean | null; can_mechanical: boolean | null })[])
      .filter((x) => x.can_mechanical || x.can_manage || x.role === 'admin'),
  }
}

const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }
const OWNER_ERRORS = ['not_allowed', 'not_found', 'resolved', 'taken', 'cannot_fix', 'bad_time']

// shared + initial (speed, Kevin 2027-01-01): a list passes what it already loaded, and the row loads nothing.
export default function IssueOwner({ issueId, locale, onChange, shared, initial }: {
  issueId: string; locale: string; onChange?: (s: IssueOwnerState) => void
  shared?: IssueOwnerShared | null; initial?: IssueOwnerState
}) {
  const t = useTranslations('staffJobs.problem')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const company = useTheme().company
  const companyId = company?.id
  const tz = company?.company_timezone || undefined
  const given = !!shared && !!initial
  const [me, setMe] = useState<Me | null>(() => (given ? shared!.me : null))
  const [people, setPeople] = useState<Person[]>(() => (given ? shared!.people : []))
  const [state, setState] = useState<IssueOwnerState | null>(() => (given ? initial! : null))
  const [when, setWhen] = useState('')
  const [who, setWho] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // Loads after mounting (the box only renders in the browser: "…" until then). The state is set in
  // the promise callbacks, like the Jobs board.
  useEffect(() => {
    if (!companyId || given) return
    let off = false
    const run = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || off) return null
      const [{ data: p }, { data: issue }, { data: list }] = await Promise.all([
        supabase.from('staff_profiles').select('profile_id, role, can_manage, can_mechanical')
          .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle(),
        supabase.from('vehicle_issues').select('assigned_profile_id, planned_at')
          .eq('id', issueId).eq('company_id', companyId).maybeSingle(),
        // Names of the people who can fix problems (mechanics and managers): owner line and "Give to".
        supabase.from('staff_profiles').select('profile_id, name, email, role, can_manage, can_mechanical')
          .eq('company_id', companyId).eq('active', true).order('name'),
      ])
      return { p, issue, list }
    }
    run().then((res) => {
      if (off || !res?.p) return
      const p = res.p as { profile_id: string; role: string | null; can_manage: boolean | null; can_mechanical: boolean | null }
      setMe({ profile_id: p.profile_id, manager: p.role === 'admin' || p.can_manage === true, mechanic: p.can_mechanical === true })
      setState((res.issue as IssueOwnerState | null) ?? { assigned_profile_id: null, planned_at: null })
      setPeople(((res.list ?? []) as (Person & { role: string; can_manage: boolean | null; can_mechanical: boolean | null })[])
        .filter((x) => x.can_mechanical || x.can_manage || x.role === 'admin'))
    })
    return () => { off = true }
  }, [supabase, companyId, issueId, given])

  if (!me || !state) return <div data-testid="issue-owner" data-loaded="false" style={muted}>…</div>

  const owner = state.assigned_profile_id
  const ownerName = owner ? (people.find((x) => x.profile_id === owner)?.name || people.find((x) => x.profile_id === owner)?.email || t('someone')) : null
  const fmt = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso))
  const mine = owner === me.profile_id
  const canTake = (me.mechanic || me.manager) && !mine && (!owner || me.manager)
  const canDrop = !!owner && (mine || me.manager)

  // Default time: now on the company clock (frozen date on demo companies).
  const whenValue = when || zonedInput(appNowMs(), tz)
  const save = async (profileId: string | null) => {
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('set_issue_owner', {
      p_issue_id: issueId, p_profile_id: profileId, // Only a time the user picked is sent; otherwise the database uses the company clock (the demo
      // clock reaches the page a moment after it loads).
      p_planned_at: profileId && when ? zonedInputToIso(when, tz) : null,
    })
    setBusy(false)
    const res = data as { ok?: boolean; error?: string; assigned_profile_id?: string | null; planned_at?: string | null } | null
    if (error || !res?.ok) {
      const code = res?.error && OWNER_ERRORS.includes(res.error) ? res.error : 'failed'
      setMsg({ ok: false, text: t(`errors.${code}`) })
      return
    }
    const next = { assigned_profile_id: res.assigned_profile_id ?? null, planned_at: res.planned_at ?? null }
    setState(next)
    setWho('')
    setMsg({ ok: true, text: profileId ? t('saved') : t('dropped') })
    onChange?.(next)
  }

  return (
    <div data-testid="issue-owner" data-loaded="true" data-owner={owner ?? ''} data-mine={mine ? 'true' : 'false'}
      style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px dashed rgb(var(--border))', minWidth: 0 }}>
      <span data-testid="issue-owner-line" style={{ fontSize: 13, fontWeight: 600, color: 'rgb(var(--text))' }}>
        {owner
          ? mine
            ? t('ownerYou', { time: state.planned_at ? fmt(state.planned_at) : '–' })
            : t('owner', { name: ownerName ?? '', time: state.planned_at ? fmt(state.planned_at) : '–' })
          : t('nobody')}
      </span>
      {(canTake || me.manager) && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="datetime-local" className="input" aria-label={t('whenLabel')} data-testid="issue-when" value={whenValue}
            onChange={(e) => setWhen(e.target.value)} style={{ maxWidth: 220 }} />
          {canTake && (
            <button type="button" className="btn btn-primary" disabled={busy} data-testid="issue-take" {...hint(th('tmIssueTake'))} onClick={() => save(me.profile_id)}>{t('take')}</button>
          )}
          {mine && (
            <button type="button" className="btn" disabled={busy} data-testid="issue-move" {...hint(th('tmIssueMove'))} onClick={() => save(me.profile_id)}>{t('move')}</button>
          )}
          {me.manager && (
            <>
              <select className="input" aria-label={t('givePerson')} data-testid="issue-give-person" value={who} style={{ maxWidth: 200 }}
                onChange={(e) => setWho(e.target.value)}>
                <option value="">{t('givePerson')}</option>
                {people.filter((x) => x.profile_id !== owner).map((x) => <option key={x.profile_id} value={x.profile_id}>{x.name || x.email || '?'}</option>)}
              </select>
              <button type="button" className="btn" disabled={busy || !who} data-testid="issue-give" {...hint(th('tmIssueGive'))} onClick={() => save(who)}>{t('give')}</button>
            </>
          )}
        </div>
      )}
      {canDrop && (
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} data-testid="issue-drop" {...hint(th('tmIssueDrop'))} onClick={() => save(null)}>{mine ? t('cantDo') : t('unassign')}</button>
        </div>
      )}
      {msg && <span data-testid="issue-owner-msg" role="status" data-ok={msg.ok ? 'true' : 'false'} style={{ fontSize: 13, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--error))' }}>{msg.text}</span>}
    </div>
  )
}
