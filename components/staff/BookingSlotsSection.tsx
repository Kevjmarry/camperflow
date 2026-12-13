'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { WEEKDAYS } from '@/lib/guest/slots'
import { useSectionSave } from '@/components/staff/company/SaveRegistry'

// Guest portal PR 4 (migration 122): the company's pickup and return slots, on the Company settings
// page. Guests choose from them on their trip page. Managers edit (RLS); everyone else reads.
// Scoped to the company. Adding, removing or switching a slot saves at once; the change deadline is
// saved by the page's one Save button.

interface Slot { id: string; kind: 'pickup' | 'return'; weekday: number; start_time: string; capacity: number; active: boolean }

export default function BookingSlotsSection({ companyId, isAdmin }: { companyId: string; isAdmin: boolean }) {
  const t = useTranslations('bookingSlots')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [slots, setSlots] = useState<Slot[]>([])
  const [hours, setHours] = useState('24')
  const [baseHours, setBaseHours] = useState('24')
  const baseHoursRef = useRef('24')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [form, setForm] = useState({ kind: 'pickup' as 'pickup' | 'return', days: [1, 2, 3, 4, 5] as number[], time: '15:00', capacity: '1' })
  const disabled = !isAdmin || busy || !loaded

  const load = useCallback(async () => {
    const [{ data: rows }, { data: s }] = await Promise.all([
      supabase.from('booking_slots').select('id, kind, weekday, start_time, capacity, active').eq('company_id', companyId).order('weekday').order('start_time'),
      supabase.from('company_settings').select('slot_change_hours').eq('id', companyId).maybeSingle(),
    ])
    setSlots((rows ?? []) as Slot[])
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
                        <button type="button" disabled={disabled} onClick={() => toggle(s)} data-testid="slot-toggle" style={linkBtn}>
                          {s.active ? t('pause') : t('resume')}
                        </button>
                        <button type="button" disabled={disabled} onClick={() => remove(s)} data-testid="slot-remove" aria-label={t('remove')} style={linkBtn}>×</button>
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
        <div style={box}>
          <strong>{t('addTitle')}</strong>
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
