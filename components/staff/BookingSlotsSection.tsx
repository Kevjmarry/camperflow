'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { WEEKDAYS, generateSlotTimes } from '@/lib/guest/slots'
import { useSectionSave } from '@/components/staff/company/SaveRegistry'
import { useConfirm } from '@/components/ui/useConfirm'
import { hint } from '@/lib/ui/hint'

// Guest portal PR 4 (migration 122): the company's pickup and return slots, on the Company settings
// page. Guests choose from them on their trip page. Managers edit (RLS); everyone else reads.
// Scoped to the company. Adding, removing or switching a slot saves at once; the change deadline is
// saved by the page's one Save button.

interface Slot { id: string; kind: 'pickup' | 'return'; weekday: number; start_time: string; capacity: number; active: boolean }

// Epic staging check (2026-12-18): the generator was pre-filled with the same times for every
// company. With slots already saved, start from them instead: earliest and latest pickup and
// return, and the handover length from the shortest gap between slots on one day. "Until" is the
// end of the last handover, so it is the latest start plus that length.
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5))
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
function genFromSlots(all: Slot[]): { pickupFrom?: string; pickupTo?: string; returnFrom?: string; returnTo?: string; minutes?: string } | null {
  const use = all.some((s) => s.active) ? all.filter((s) => s.active) : all
  if (use.length === 0) return null
  let gap = Infinity
  for (const kind of ['pickup', 'return'] as const) {
    for (const d of WEEKDAYS) {
      const mins = use.filter((s) => s.kind === kind && s.weekday === d).map((s) => toMin(s.start_time)).sort((a, b) => a - b)
      for (let i = 1; i < mins.length; i++) if (mins[i] > mins[i - 1]) gap = Math.min(gap, mins[i] - mins[i - 1])
    }
  }
  const minutes = gap >= 10 && gap <= 720 ? gap : 30
  const out: { pickupFrom?: string; pickupTo?: string; returnFrom?: string; returnTo?: string; minutes?: string } = { minutes: String(minutes) }
  for (const kind of ['pickup', 'return'] as const) {
    const mins = use.filter((s) => s.kind === kind).map((s) => toMin(s.start_time))
    if (mins.length === 0) continue
    const from = toHHMM(Math.min(...mins))
    const to = toHHMM(Math.min(Math.max(...mins) + minutes, 23 * 60 + 59))
    if (kind === 'pickup') { out.pickupFrom = from; out.pickupTo = to } else { out.returnFrom = from; out.returnTo = to }
  }
  return out
}

export default function BookingSlotsSection({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('bookingSlots')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [confirmDialog, askConfirm] = useConfirm()
  const genPrefilled = useRef(false)
  const [slots, setSlots] = useState<Slot[]>([])
  const [hours, setHours] = useState('24')
  const [baseHours, setBaseHours] = useState('24')
  const baseHoursRef = useRef('24')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [form, setForm] = useState({ kind: 'pickup' as 'pickup' | 'return', days: [1, 2, 3, 4, 5] as number[], time: '15:00', capacity: '1' })
  const disabled = !isAdmin || busy || !loaded
  // Item 4: fill the week from opening hours instead of adding slots one by one.
  const [gen, setGen] = useState({ pickupFrom: '14:00', pickupTo: '18:00', returnFrom: '08:00', returnTo: '11:00', minutes: '30', staff: '1', days: [1, 2, 3, 4, 5, 6, 7] as number[], replace: false })
  const genPickup = generateSlotTimes(gen.pickupFrom, gen.pickupTo, Math.floor(Number(gen.minutes)))
  const genReturn = generateSlotTimes(gen.returnFrom, gen.returnTo, Math.floor(Number(gen.minutes)))

  const load = useCallback(async () => {
    const [{ data: rows }, { data: s }] = await Promise.all([
      supabase.from('booking_slots').select('id, kind, weekday, start_time, capacity, active').eq('company_id', companyId).order('weekday').order('start_time'),
      supabase.from('company_settings').select('slot_change_hours').eq('id', companyId).maybeSingle(),
    ])
    setSlots((rows ?? []) as Slot[])
    if (!genPrefilled.current) { // once, on the first load: later reloads keep what the manager typed
      genPrefilled.current = true
      const fill = genFromSlots((rows ?? []) as Slot[])
      if (fill) setGen((g) => ({ ...g, ...fill }))
    }
    const h = String((s as { slot_change_hours?: number } | null)?.slot_change_hours ?? 24)
    const old = baseHoursRef.current
    setHours((cur) => (cur === old ? h : cur))
    baseHoursRef.current = h
    setBaseHours(h)
    setLoaded(true)
  }, [supabase, companyId])
  useEffect(() => { Promise.resolve().then(load) }, [load])

  const dayName = (d: number) => new Date(Date.UTC(2024, 0, d)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }) // 2024-01-01 = Monday

  const done = async (error: { code?: string } | null, okText: string) => {
    setBusy(false)
    if (error) { setMsg({ ok: false, text: error.code === '23505' ? t('errors.duplicate') : t('errors.save') }); return }
    setMsg({ ok: true, text: okText })
    await load()
  }

  const add = async () => {
    const cap = Math.floor(Number(form.capacity))
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(form.time) || !(cap >= 1 && cap <= 50) || form.days.length === 0) {
      setMsg({ ok: false, text: t('errors.values') }); return
    }
    setBusy(true); setMsg(null)
    const existing = new Set(slots.filter((s) => s.kind === form.kind && s.start_time.slice(0, 5) === form.time).map((s) => s.weekday))
    const rows = form.days.filter((d) => !existing.has(d)).map((d) => ({ company_id: companyId, kind: form.kind, weekday: d, start_time: form.time, capacity: cap }))
    if (rows.length === 0) { setBusy(false); setMsg({ ok: false, text: t('errors.duplicate') }); return }
    const { error } = await supabase.from('booking_slots').insert(rows)
    await done(error, t('added', { count: rows.length }))
  }

  const generate = async () => {
    const cap = Math.floor(Number(gen.staff))
    if (!(cap >= 1 && cap <= 50) || gen.days.length === 0 || (genPickup.length === 0 && genReturn.length === 0)) {
      setMsg({ ok: false, text: t('errors.values') }); return
    }
    const kinds = ([['pickup', genPickup], ['return', genReturn]] as const).filter(([, times]) => times.length > 0)
    const replacing = gen.replace ? slots.filter((s) => kinds.some(([k]) => k === s.kind)).length : 0
    if (replacing > 0 && !(await askConfirm(t('gen.confirmReplace', { count: replacing }), { danger: true }))) return
    setBusy(true); setMsg(null)
    if (gen.replace) {
      const { error } = await supabase.from('booking_slots').delete().eq('company_id', companyId).in('kind', kinds.map(([k]) => k))
      if (error) { await done(error, ''); return }
    }
    const have = gen.replace ? new Set<string>() : new Set(slots.map((s) => `${s.kind}|${s.weekday}|${s.start_time.slice(0, 5)}`))
    const rows = kinds.flatMap(([kind, times]) => gen.days.flatMap((d) => times
      .filter((time) => !have.has(`${kind}|${d}|${time}`))
      .map((time) => ({ company_id: companyId, kind, weekday: d, start_time: time, capacity: cap }))))
    if (rows.length === 0) { setBusy(false); setMsg({ ok: false, text: t('errors.duplicate') }); return }
    const { error } = await supabase.from('booking_slots').insert(rows)
    await done(error, t('added', { count: rows.length }))
  }

  const remove = async (s: Slot) => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('booking_slots').delete().eq('id', s.id).eq('company_id', companyId)
    await done(error, t('removed'))
  }

  const toggle = async (s: Slot) => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('booking_slots').update({ active: !s.active }).eq('id', s.id).eq('company_id', companyId)
    await done(error, t('saved'))
  }

  const saveHours = async (): Promise<boolean> => {
    const h = Number(hours)
    if (!(Number.isInteger(h) && h >= 0 && h <= 336)) { setMsg({ ok: false, text: t('errors.values') }); return false }
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings').update({ slot_change_hours: h }).eq('id', companyId).select('id')
    if (error || !data?.length) { setBusy(false); setMsg({ ok: false, text: t('errors.save') }); return false }
    baseHoursRef.current = String(h)
    setBaseHours(String(h))
    await done(null, t('saved'))
    return true
  }
  const hoursDirty = loaded && hours !== baseHours
  useSectionSave('guest-slots', isAdmin && hoursDirty, saveHours)

  const linkBtn: React.CSSProperties = { background: 'none', border: 0, padding: '0 2px', cursor: 'pointer', color: 'rgb(var(--brand))', fontSize: 12 }
  const box: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }

  return (
    <div id="guest-slots" data-testid="slots-settings" data-loaded={loaded ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {confirmDialog}
      <div>
        <h2 style={{ fontSize: '20px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h2>
        <p className="helper-text" style={{ margin: 0 }}>{t('helper')}</p>
      </div>

      {(['pickup', 'return'] as const).map((kind) => {
        const list = slots.filter((s) => s.kind === kind)
        return (
          <div key={kind} style={box} data-testid={`slots-list-${kind}`}>
            <strong>{kind === 'pickup' ? t('pickup') : t('return')}</strong>
            {list.length === 0 && <span className="helper-text">{t('none')}</span>}
            {WEEKDAYS.filter((d) => list.some((s) => s.weekday === d)).map((d) => (
              <div key={d} style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ minWidth: 44, fontWeight: 500 }}>{dayName(d)}</span>
                {list.filter((s) => s.weekday === d).map((s) => (
                  <span key={s.id} data-testid="slot-chip" data-active={s.active ? 'true' : 'false'}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid rgb(var(--border))', borderRadius: 999, padding: '2px 8px', fontSize: 13, opacity: s.active ? 1 : 0.5 }}>
                    {s.start_time.slice(0, 5)} · {t('places', { count: s.capacity })}
                    {isAdmin && (
                      <>
                        <button type="button" disabled={disabled} onClick={() => toggle(s)} data-testid="slot-toggle" {...hint(tHint('slotToggle'))} style={linkBtn}>
                          {s.active ? t('pause') : t('resume')}
                        </button>
                        <button type="button" disabled={disabled} onClick={() => remove(s)} data-testid="slot-remove" {...hint(tHint('slotRemove'))} aria-label={t('remove')} style={linkBtn}>×</button>
                      </>
                    )}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )
      })}

      {isAdmin && (
        <div style={box} data-testid="slots-generator">
          <strong>{t('gen.title')}</strong>
          <span className="helper-text" style={{ margin: 0 }}>{t('gen.helper')}</span>
          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            {([['pickupFrom', 'gen.pickupFrom'], ['pickupTo', 'gen.pickupTo'], ['returnFrom', 'gen.returnFrom'], ['returnTo', 'gen.returnTo']] as const).map(([k, label]) => (
              <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t(label)}
                <input type="time" className="input" value={gen[k]} disabled={disabled} data-testid={`slots-gen-${k}`}
                  onChange={(e) => setGen((g) => ({ ...g, [k]: e.target.value }))} />
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('gen.minutes')}
              <input type="number" min={10} max={720} step={5} className="input" value={gen.minutes} disabled={disabled} data-testid="slots-gen-minutes" style={{ width: 110 }}
                onChange={(e) => setGen((g) => ({ ...g, minutes: e.target.value }))} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('gen.staff')}
              <input type="number" min={1} max={50} className="input" value={gen.staff} disabled={disabled} data-testid="slots-gen-staff" style={{ width: 90 }}
                onChange={(e) => setGen((g) => ({ ...g, staff: e.target.value }))} />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            {WEEKDAYS.map((d) => (
              <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 14 }}>
                <input type="checkbox" checked={gen.days.includes(d)} disabled={disabled} data-testid={`slots-gen-day-${d}`}
                  onChange={(e) => setGen((g) => ({ ...g, days: e.target.checked ? [...g.days, d].sort() : g.days.filter((x) => x !== d) }))} />
                {dayName(d)}
              </label>
            ))}
          </div>
          <span data-testid="slots-gen-preview" style={{ fontSize: 13, color: 'rgb(var(--muted))' }}>
            {t('pickup')}: {genPickup.join(', ') || '–'} · {t('return')}: {genReturn.join(', ') || '–'}
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
            <input type="checkbox" checked={gen.replace} disabled={disabled} data-testid="slots-gen-replace"
              onChange={(e) => setGen((g) => ({ ...g, replace: e.target.checked }))} />
            {t('gen.replace')}
          </label>
          <div><button type="button" className="btn btn-primary" disabled={disabled} onClick={generate} data-testid="slots-gen-create" {...hint(tHint('slotsGenerate'))}>{t('gen.create')}</button></div>
        </div>
      )}

      {isAdmin && (
        <details style={{ ...box, display: 'block' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }} data-testid="slots-add-one">{t('addTitle')}</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('kind')}
              <select className="input" value={form.kind} disabled={disabled} data-testid="slot-kind"
                onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as 'pickup' | 'return' }))}>
                <option value="pickup">{t('pickup')}</option>
                <option value="return">{t('return')}</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('time')}
              <input type="time" className="input" value={form.time} disabled={disabled} data-testid="slot-time"
                onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('capacity')}
              <input type="number" min={1} max={50} className="input" value={form.capacity} disabled={disabled} data-testid="slot-capacity" style={{ width: 90 }}
                onChange={(e) => setForm((f) => ({ ...f, capacity: e.target.value }))} />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            {WEEKDAYS.map((d) => (
              <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 14 }}>
                <input type="checkbox" checked={form.days.includes(d)} disabled={disabled} data-testid={`slot-day-${d}`}
                  onChange={(e) => setForm((f) => ({ ...f, days: e.target.checked ? [...f.days, d].sort() : f.days.filter((x) => x !== d) }))} />
                {dayName(d)}
              </label>
            ))}
          </div>
          <div><button type="button" className="btn btn-primary" disabled={disabled} onClick={add} data-testid="slot-add">{t('add')}</button></div>
          </div>
        </details>
      )}

      <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>{t('deadline')}
          <input type="number" min={0} max={336} className="input" value={hours} disabled={disabled} data-testid="slot-deadline" style={{ width: 110 }}
            onChange={(e) => setHours(e.target.value)} />
        </label>
      </div>
      {msg && <span role="status" data-testid="slots-msg" data-ok={msg.ok ? 'true' : 'false'} style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
