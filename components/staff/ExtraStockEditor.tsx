'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { hint } from '@/lib/ui/hint'

// Extras phase 4 (migration 116): stock for one catalogue extra, under its card on the Pricing page.
// Counted items: a stock number (empty = unlimited). Tracked items: one row per unit (no units =
// unlimited), each available or blocked with a reason. Per extra: turnaround after return, units
// kept for packages, and booking windows (days before pickup) for guests.
// Managers edit (RLS); everyone else sees it read-only. Scoped to the company.

interface Unit { id: string; label: string; serial: string | null; status: 'available' | 'blocked'; block_reason: string | null; sort_order: number }
interface Settings { stock_quantity: number | null; turnaround_minutes: number; package_reserved: number; standalone_window_days: number | null; package_window_days: number | null }

const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'flex-end' }
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }
const toNum = (v: string) => (v.trim() === '' ? null : Number(v))

export default function ExtraStockEditor({ companyId, extraId, itemType, isAdmin }: {
  companyId: string; extraId: string; itemType: 'tracked' | 'counted'; isAdmin: boolean
}) {
  const t = useTranslations('staffPricing.stock')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [loaded, setLoaded] = useState(false)
  const [units, setUnits] = useState<Unit[]>([])
  const [form, setForm] = useState({ stock: '', turnaroundHours: '0', reserved: '0', standaloneDays: '', packageDays: '' })
  const [addCount, setAddCount] = useState('1')
  const [blocking, setBlocking] = useState<string | null>(null)
  const [blockReason, setBlockReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const disabled = !isAdmin || busy || !loaded

  const load = useCallback(async () => {
    const [x, u] = await Promise.all([
      supabase.from('extras').select('stock_quantity, turnaround_minutes, package_reserved, standalone_window_days, package_window_days')
        .eq('company_id', companyId).eq('id', extraId).maybeSingle(),
      supabase.from('extra_units').select('id, label, serial, status, block_reason, sort_order')
        .eq('company_id', companyId).eq('extra_id', extraId).order('sort_order').order('label'),
    ])
    const s = x.data as Settings | null
    if (s) {
      setForm({
        stock: s.stock_quantity == null ? '' : String(s.stock_quantity),
        turnaroundHours: String(Math.round((s.turnaround_minutes / 60) * 100) / 100),
        reserved: String(s.package_reserved),
        standaloneDays: s.standalone_window_days == null ? '' : String(s.standalone_window_days),
        packageDays: s.package_window_days == null ? '' : String(s.package_window_days),
      })
    }
    setUnits((u.data ?? []) as Unit[])
    setLoaded(true)
  }, [supabase, companyId, extraId])

  useEffect(() => { Promise.resolve().then(load) }, [load])

  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>, okText: string) => {
    setBusy(true); setMsg(null)
    const { error } = await fn()
    setBusy(false)
    if (error) { setMsg({ ok: false, text: t('errors.save') }); return false }
    setMsg({ ok: true, text: okText })
    await load()
    return true
  }

  const saveSettings = () => {
    const hours = Number(form.turnaroundHours || 0)
    const values = {
      stock_quantity: itemType === 'counted' ? toNum(form.stock) : null,
      turnaround_minutes: Math.round(hours * 60),
      package_reserved: Number(form.reserved || 0),
      standalone_window_days: toNum(form.standaloneDays),
      package_window_days: toNum(form.packageDays),
    }
    const bad = !Number.isFinite(hours) || hours < 0 || hours > 720
      || Object.values(values).some((v) => v !== null && (!Number.isInteger(v) || v < 0))
    if (bad) { setMsg({ ok: false, text: t('errors.values') }); return }
    run(() => supabase.from('extras').update(values).eq('company_id', companyId).eq('id', extraId), t('saved'))
  }

  const addUnits = () => {
    const n = Math.floor(Number(addCount))
    if (!(n >= 1 && n <= 50)) { setMsg({ ok: false, text: t('errors.count') }); return }
    const start = units.length
    const rows = Array.from({ length: n }, (_, i) => ({
      company_id: companyId, extra_id: extraId, label: `#${start + i + 1}`, sort_order: start + i,
    }))
    run(() => supabase.from('extra_units').insert(rows), t('unitsAdded', { count: n }))
  }

  const rename = (u: Unit, label: string) => {
    const v = label.trim()
    if (!v || v === u.label) return
    run(() => supabase.from('extra_units').update({ label: v.slice(0, 100) }).eq('company_id', companyId).eq('id', u.id), t('saved'))
  }

  const setSerial = (u: Unit, serial: string) => {
    const v = serial.trim().slice(0, 100)
    if (v === (u.serial ?? '')) return
    run(() => supabase.from('extra_units').update({ serial: v || null }).eq('company_id', companyId).eq('id', u.id), t('saved'))
  }

  const block = (u: Unit) => {
    if (blockReason.trim().length < 3) { setMsg({ ok: false, text: t('errors.blockReason') }); return }
    run(() => supabase.from('extra_units').update({ status: 'blocked', block_reason: blockReason.trim().slice(0, 500) })
      .eq('company_id', companyId).eq('id', u.id), t('blocked'))
      .then((ok) => { if (ok) { setBlocking(null); setBlockReason('') } })
  }

  const unblock = (u: Unit) =>
    run(() => supabase.from('extra_units').update({ status: 'available', block_reason: null }).eq('company_id', companyId).eq('id', u.id), t('unblocked'))

  const remove = async (u: Unit) => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.from('extra_units').delete().eq('company_id', companyId).eq('id', u.id)
    setBusy(false)
    // A unit with bookings can't be deleted (foreign key): block it instead.
    if (error) { setMsg({ ok: false, text: error.code === '23503' ? t('errors.inUse') : t('errors.save') }); return }
    setMsg({ ok: true, text: t('unitDeleted') })
    load()
  }

  const num = (k: keyof typeof form, labelText: string, testId: string, placeholder?: string) => (
    <label style={field}>{labelText}
      <input type="number" min={0} step={k === 'turnaroundHours' ? 0.25 : 1} inputMode="decimal" className="input" data-testid={testId}
        value={form[k]} placeholder={placeholder} disabled={disabled} style={{ width: 120 }}
        onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
    </label>
  )

  return (
    <div data-testid="stock-editor" data-loaded={loaded ? 'true' : 'false'}
      style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <strong style={{ fontSize: 14 }}>{t('title')}</strong>
      <p className="helper-text" style={{ margin: 0 }}>{itemType === 'tracked' ? t('helpTracked') : t('helpCounted')}</p>

      {itemType === 'tracked' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {units.length === 0 && <p className="helper-text" data-testid="stock-no-units" style={{ margin: 0 }}>{t('noUnits')}</p>}
          {units.map((u) => (
            <div key={u.id} data-testid="stock-unit" data-status={u.status} style={{ ...row, alignItems: 'center' }}>
              <input className="input" defaultValue={u.label} disabled={disabled} data-testid="stock-unit-label" style={{ width: 160 }}
                onBlur={(e) => rename(u, e.target.value)} />
              <input className="input" defaultValue={u.serial ?? ''} disabled={disabled} data-testid="stock-unit-serial" style={{ width: 160 }}
                placeholder={t('serial')} onBlur={(e) => setSerial(u, e.target.value)} />
              {u.status === 'blocked' && <span style={{ fontSize: 13, color: 'rgb(var(--warning))' }} data-testid="stock-unit-blocked">{t('blockedWith', { reason: u.block_reason ?? '' })}</span>}
              {isAdmin && u.status === 'available' && blocking !== u.id && (
                <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="stock-unit-block" {...hint(tHint('stockBlock'))} onClick={() => { setBlocking(u.id); setBlockReason('') }}>{t('block')}</button>
              )}
              {isAdmin && blocking === u.id && (
                <>
                  <input className="input" placeholder={t('blockReason')} value={blockReason} onChange={(e) => setBlockReason(e.target.value)}
                    data-testid="stock-unit-block-reason" style={{ width: 220 }} />
                  <button type="button" className="btn btn-primary" disabled={disabled} data-testid="stock-unit-block-save" onClick={() => block(u)}>{t('blockSave')}</button>
                </>
              )}
              {isAdmin && u.status === 'blocked' && (
                <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="stock-unit-unblock" {...hint(tHint('stockUnblock'))} onClick={() => unblock(u)}>{t('unblock')}</button>
              )}
              {isAdmin && (
                <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="stock-unit-delete" {...hint(tHint('stockDelete'))} onClick={() => remove(u)}>{t('deleteUnit')}</button>
              )}
            </div>
          ))}
          {isAdmin && (
            <div style={row}>
              <label style={field}>{t('addCount')}
                <input type="number" min={1} max={50} inputMode="numeric" className="input" data-testid="stock-add-count" value={addCount}
                  disabled={disabled} style={{ width: 90 }} onChange={(e) => setAddCount(e.target.value)} />
              </label>
              <button type="button" className="btn btn-secondary" disabled={disabled} data-testid="stock-add-units" {...hint(tHint('stockAddUnits'))} onClick={addUnits}>{t('addUnits')}</button>
            </div>
          )}
        </div>
      )}

      <div style={row}>
        {itemType === 'counted' && num('stock', t('stock'), 'stock-quantity', t('unlimited'))}
        {num('turnaroundHours', t('turnaround'), 'stock-turnaround')}
        {num('reserved', t('reserved'), 'stock-reserved')}
        {num('standaloneDays', t('standaloneWindow'), 'stock-standalone-window', t('noLimit'))}
        {num('packageDays', t('packageWindow'), 'stock-package-window', t('noLimit'))}
      </div>
      {isAdmin && (
        <div style={{ ...row, alignItems: 'center' }}>
          <button type="button" className="btn btn-primary" disabled={disabled} data-testid="stock-save" onClick={saveSettings}>{t('save')}</button>
          {msg && <span data-testid="stock-msg" role="status" style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
        </div>
      )}
    </div>
  )
}
