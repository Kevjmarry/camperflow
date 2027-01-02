'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'
import type { IssueOwnerShared } from '@/components/staff/jobs/IssueOwner'

// Workshop jobs (migration 252, Kevin 2027-01-02): a side service next to the rental. Mechanical
// work on the company's own vans and on customers' vans, kept basic: what job, on what vehicle,
// when, who. Off until a manager switches it on for the company; then managers and mechanics add
// jobs, a mechanic takes one and says when, a manager can give it to someone, one tap marks it done.
// Every read and write is scoped to the company (company_id on top of RLS).

type Job = {
  id: string; title: string; vehicle_id: string | null
  customer_vehicle: string | null; customer_plate: string | null; customer_name: string | null; customer_phone: string | null
  notes: string | null; assigned_profile_id: string | null; planned_at: string | null
  done: boolean; done_at: string | null
  vehicles: { name: string | null; registration_plate: string | null } | null
}
type Van = { id: string; name: string | null; registration_plate: string | null }
const COLUMNS = 'id, title, vehicle_id, customer_vehicle, customer_plate, customer_name, customer_phone, notes, assigned_profile_id, planned_at, done, done_at, vehicles(name, registration_plate)'
const DONE_DAYS = 14
const muted: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: 13 }
const pad = (n: number) => String(n).padStart(2, '0')
const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null)
const EMPTY = { title: '', whose: 'own' as 'own' | 'customer', vehicle_id: '', customer_vehicle: '', customer_plate: '', customer_name: '', customer_phone: '', notes: '', planned: '', who: '' }

export default function WorkshopJobs({ companyId, locale, shared }: { companyId: string; locale: string; shared: IssueOwnerShared | null }) {
  const t = useTranslations('workshopJobs')
  const th = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState<boolean | null>(null)
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [doneJobs, setDoneJobs] = useState<Job[]>([])
  const [vans, setVans] = useState<Van[]>([])
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [removeAsk, setRemoveAsk] = useState<string | null>(null)
  const [when, setWhen] = useState<Record<string, string>>({})
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  const me = shared?.me ?? null
  const allowed = !!me && (me.manager || me.mechanic)

  useEffect(() => {
    if (!companyId || !allowed) return
    let alive = true
    void supabase.from('company_settings').select('workshop_jobs_enabled').eq('id', companyId).maybeSingle()
      .then(({ data }) => { if (alive) setOn(!!(data as { workshop_jobs_enabled?: boolean } | null)?.workshop_jobs_enabled) })
    return () => { alive = false }
  }, [supabase, companyId, allowed])

  useEffect(() => {
    if (!companyId || !allowed || on !== true) return
    let alive = true
    const since = new Date(Date.now() - DONE_DAYS * 86_400_000).toISOString()
    void Promise.all([
      supabase.from('workshop_jobs').select(COLUMNS).eq('company_id', companyId).eq('done', false)
        .order('planned_at', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }).limit(200),
      supabase.from('workshop_jobs').select(COLUMNS).eq('company_id', companyId).eq('done', true).gte('done_at', since)
        .order('done_at', { ascending: false }).limit(30),
      supabase.from('vehicles').select('id, name, registration_plate').eq('company_id', companyId).eq('lifecycle_status', 'active').order('name'),
    ]).then(([open, done, v]) => {
      if (!alive) return
      setJobs((open.data ?? []) as unknown as Job[])
      setDoneJobs((done.data ?? []) as unknown as Job[])
      setVans((v.data ?? []) as Van[])
    })
    return () => { alive = false }
  }, [supabase, companyId, allowed, on, tick])

  if (!allowed || on === null) return null
  // Off: only a manager sees the switch; nobody else sees anything.
  if (!on && !me!.manager) return null

  const flip = async (next: boolean) => {
    // Saved first, shown after: the list is read only once the database has the switch on, and a
    // save the database did not take (no row changed) is not shown as done.
    setError('')
    const { data, error: e } = await supabase.from('company_settings').update({ workshop_jobs_enabled: next }).eq('id', companyId).select('id')
    if (e || !data?.length) { setError(t('saveFailed')); return }
    setOn(next)
    reload()
  }

  const change = async (id: string, patch: Record<string, unknown>) => {
    setBusy(id); setError('')
    const { error: e } = await supabase.from('workshop_jobs').update(patch).eq('id', id).eq('company_id', companyId)
    setBusy(null)
    if (e) { setError(t('saveFailed')); return }
    reload()
  }

  const remove = async (id: string) => {
    setBusy(id); setError('')
    const { error: e } = await supabase.from('workshop_jobs').delete().eq('id', id).eq('company_id', companyId)
    setBusy(null); setRemoveAsk(null)
    if (e) { setError(t('saveFailed')); return }
    reload()
  }

  const canSave = form.title.trim() !== '' && (form.whose === 'own' ? form.vehicle_id !== '' : form.customer_vehicle.trim() !== '')
  const add = async () => {
    if (!canSave) return
    setBusy('new'); setError('')
    const own = form.whose === 'own'
    const { error: e } = await supabase.from('workshop_jobs').insert({
      company_id: companyId,
      title: form.title.trim(),
      vehicle_id: own ? form.vehicle_id : null,
      customer_vehicle: own ? null : form.customer_vehicle,
      customer_plate: own ? null : form.customer_plate,
      customer_name: own ? null : form.customer_name,
      customer_phone: own ? null : form.customer_phone,
      notes: form.notes,
      planned_at: fromLocalInput(form.planned),
      assigned_profile_id: form.who || null,
    })
    setBusy(null)
    if (e) { setError(t('saveFailed')); return }
    setForm(EMPTY); setAdding(false); reload()
  }

  const person = (id: string | null) => {
    const p = id ? shared?.people.find((x) => x.profile_id === id) : undefined
    return p ? (p.name || p.email || t('someone')) : null
  }
  const vehicleText = (j: Job) => (j.vehicle_id || j.vehicles
    ? [j.vehicles?.name, j.vehicles?.registration_plate].filter(Boolean).join(' · ') || '–'
    : [j.customer_vehicle, j.customer_plate].filter(Boolean).join(' · ') || '–')
  const whenText = (iso: string | null) => (iso
    ? new Date(iso).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : t('noTime'))
  const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: '1 1 180px', minWidth: 0 }
  const row: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 12 }

  return (
    <section data-testid="workshop-jobs" data-on={on ? 'true' : 'false'} data-loaded={!on || jobs ? 'true' : 'false'}
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-4)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{t('title')}</h2>
          <p style={{ ...muted, fontSize: 14 }}>{t('intro')}</p>
        </div>
        {on && !adding && (
          <button type="button" className="btn btn-primary" data-testid="workshop-add" {...hint(th('wsAdd'))} onClick={() => { setAdding(true); setError('') }}>{t('add')}</button>
        )}
      </div>

      {me!.manager && (
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', fontSize: 14, cursor: 'pointer' }}>
          <input type="checkbox" data-testid="workshop-switch" checked={on} onChange={(e) => flip(e.target.checked)} style={{ marginTop: 3 }} />
          <span><strong>{t('switch')}</strong><br /><span style={{ color: 'rgb(var(--muted))' }}>{t('switchHelp')}</span></span>
        </label>
      )}
      {error && <p role="alert" data-testid="workshop-error" style={{ margin: 0, color: 'rgb(var(--error))', fontSize: 14 }}>{error}</p>}

      {on && adding && (
        <div data-testid="workshop-form" style={row}>
          <label style={{ ...field, flex: '1 1 100%' }}>
            {t('job')}
            <input className="input" data-testid="workshop-title" value={form.title} maxLength={200} placeholder={t('jobExample')}
              onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <div role="radiogroup" aria-label={t('whose')} style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', fontSize: 14 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input type="radio" name="workshop-whose" data-testid="workshop-own" checked={form.whose === 'own'} onChange={() => setForm({ ...form, whose: 'own' })} />{t('ownVan')}
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input type="radio" name="workshop-whose" data-testid="workshop-customer" checked={form.whose === 'customer'} onChange={() => setForm({ ...form, whose: 'customer' })} />{t('customerVan')}
            </label>
          </div>
          {form.whose === 'own' ? (
            <label style={field}>
              {t('van')}
              <select className="input" data-testid="workshop-van" value={form.vehicle_id} onChange={(e) => setForm({ ...form, vehicle_id: e.target.value })}>
                <option value="">{t('chooseVan')}</option>
                {vans.map((v) => <option key={v.id} value={v.id}>{[v.name, v.registration_plate].filter(Boolean).join(' · ')}</option>)}
              </select>
            </label>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
              <label style={field}>{t('vehicle')}
                <input className="input" data-testid="workshop-customer-vehicle" value={form.customer_vehicle} maxLength={120} placeholder={t('vehicleExample')} onChange={(e) => setForm({ ...form, customer_vehicle: e.target.value })} />
              </label>
              <label style={field}>{t('plate')}
                <input className="input" data-testid="workshop-customer-plate" value={form.customer_plate} maxLength={40} onChange={(e) => setForm({ ...form, customer_plate: e.target.value })} />
              </label>
              <label style={field}>{t('customerName')}
                <input className="input" data-testid="workshop-customer-name" value={form.customer_name} maxLength={120} autoComplete="off" onChange={(e) => setForm({ ...form, customer_name: e.target.value })} />
              </label>
              <label style={field}>{t('customerPhone')}
                <input className="input" type="tel" data-testid="workshop-customer-phone" value={form.customer_phone} maxLength={40} autoComplete="off" onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} />
              </label>
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
            <label style={field}>{t('when')}
              <input className="input" type="datetime-local" data-testid="workshop-when" value={form.planned} onChange={(e) => setForm({ ...form, planned: e.target.value })} />
            </label>
            <label style={field}>{t('who')}
              <select className="input" data-testid="workshop-who" value={form.who} onChange={(e) => setForm({ ...form, who: e.target.value })}>
                <option value="">{t('nobodyYet')}</option>
                {(shared?.people ?? []).map((p) => <option key={p.profile_id} value={p.profile_id}>{p.name || p.email}</option>)}
              </select>
            </label>
          </div>
          <label style={{ ...field, flex: '1 1 100%' }}>{t('notes')}
            <textarea className="input" data-testid="workshop-notes" rows={2} value={form.notes} maxLength={2000} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
            <button type="button" className="btn btn-primary" data-testid="workshop-save" disabled={!canSave || busy === 'new'} onClick={add}>{t('save')}</button>
            <button type="button" className="btn" data-testid="workshop-cancel" onClick={() => { setAdding(false); setForm(EMPTY) }}>{t('cancel')}</button>
          </div>
        </div>
      )}

      {on && jobs && jobs.length === 0 && !adding && <p data-testid="workshop-empty" style={muted}>{t('empty')}</p>}
      {on && jobs?.map((j) => {
        const mine = !!j.assigned_profile_id && j.assigned_profile_id === me!.profile_id
        const whenValue = when[j.id] ?? toLocalInput(j.planned_at)
        return (
          <div key={j.id} data-testid="workshop-row" data-job-id={j.id} data-mine={mine ? 'true' : 'false'} style={row}>
            <div style={{ minWidth: 0 }}>
              <strong data-testid="workshop-row-title" style={{ overflowWrap: 'anywhere' }}>{j.title}</strong>
              <span data-testid="workshop-row-vehicle" style={{ ...muted, display: 'block', fontSize: 14, overflowWrap: 'anywhere' }}>
                {vehicleText(j)}{!j.vehicle_id && !j.vehicles ? ` · ${t('customerTag')}` : ''}
              </span>
              {(j.customer_name || j.customer_phone) && (
                <span data-testid="workshop-row-customer" style={{ ...muted, display: 'block', overflowWrap: 'anywhere' }}>
                  {j.customer_name}{j.customer_name && j.customer_phone ? ' · ' : ''}
                  {j.customer_phone && <a href={`tel:${j.customer_phone.replace(/[^\d+]/g, '')}`} style={{ color: 'rgb(var(--brand))' }}>{j.customer_phone}</a>}
                </span>
              )}
              {j.notes && <span style={{ ...muted, display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{j.notes}</span>}
              <span data-testid="workshop-row-who" style={{ display: 'block', fontSize: 14, marginTop: 4 }}>
                {j.assigned_profile_id ? t('whoWhen', { who: mine ? t('me') : person(j.assigned_profile_id) ?? t('someone'), when: whenText(j.planned_at) }) : t('nobodyWhen', { when: whenText(j.planned_at) })}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 'var(--space-2)' }}>
              <label style={{ ...field, flex: '0 1 220px' }}>{t('when')}
                <input className="input" type="datetime-local" data-testid="workshop-row-when" value={whenValue}
                  onChange={(e) => setWhen({ ...when, [j.id]: e.target.value })} />
              </label>
              {!mine && (
                <button type="button" className="btn btn-primary" data-testid="workshop-take" disabled={busy === j.id} {...hint(th('wsTake'))}
                  onClick={() => change(j.id, { assigned_profile_id: me!.profile_id, planned_at: fromLocalInput(whenValue) })}>{t('take')}</button>
              )}
              {(mine || (me!.manager && !!j.assigned_profile_id)) && whenValue !== toLocalInput(j.planned_at) && (
                <button type="button" className="btn btn-primary" data-testid="workshop-save-when" disabled={busy === j.id}
                  onClick={() => change(j.id, { planned_at: fromLocalInput(whenValue) })}>{t('saveWhen')}</button>
              )}
              {me!.manager && (
                <label style={{ ...field, flex: '0 1 200px' }}>{t('giveTo')}
                  <select className="input" data-testid="workshop-give" value={j.assigned_profile_id ?? ''} disabled={busy === j.id} {...hint(th('wsGive'))}
                    onChange={(e) => change(j.id, { assigned_profile_id: e.target.value || null, planned_at: fromLocalInput(whenValue) })}>
                    <option value="">{t('nobodyYet')}</option>
                    {(shared?.people ?? []).map((p) => <option key={p.profile_id} value={p.profile_id}>{p.name || p.email}</option>)}
                  </select>
                </label>
              )}
              <button type="button" className="btn" data-testid="workshop-done" disabled={busy === j.id} {...hint(th('wsDone'))}
                onClick={() => change(j.id, { done: true })}>{t('done')}</button>
              {removeAsk === j.id ? (
                <>
                  <button type="button" className="btn" data-testid="workshop-remove-yes" disabled={busy === j.id} style={{ color: 'rgb(var(--error))' }} onClick={() => remove(j.id)}>{t('removeYes')}</button>
                  <button type="button" className="btn" data-testid="workshop-remove-no" onClick={() => setRemoveAsk(null)}>{t('cancel')}</button>
                </>
              ) : (
                <button type="button" className="btn" data-testid="workshop-remove" {...hint(th('wsRemove'))} onClick={() => setRemoveAsk(j.id)}>{t('remove')}</button>
              )}
            </div>
          </div>
        )
      })}

      {on && doneJobs.length > 0 && (
        <details data-testid="workshop-done-lately">
          <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 600 }}>{t('doneLately', { n: doneJobs.length, days: DONE_DAYS })}</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
            {doneJobs.map((j) => (
              <div key={j.id} data-testid="workshop-done-row" data-job-id={j.id} style={{ ...row, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong>{j.title}</strong>
                  <span style={{ ...muted, display: 'block' }}>{vehicleText(j)} · {whenText(j.done_at)}{person(j.assigned_profile_id) ? ` · ${person(j.assigned_profile_id)}` : ''}</span>
                </span>
                <button type="button" className="btn" data-testid="workshop-reopen" disabled={busy === j.id} {...hint(th('wsReopen'))} onClick={() => change(j.id, { done: false })}>{t('reopen')}</button>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
