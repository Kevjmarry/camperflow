'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { formatMoney, localName, type I18n } from '@/lib/booking/pricing'
import { ruleProblems } from '@/lib/booking/extraRules'
import ExtraApprovals from './ExtraApprovals'
import { hint } from '@/lib/ui/hint'

// Extras phase 3 (migration 114): the booking's booked package, extras and fees, saved as a price
// snapshot. Staff change passengers, package and extra quantities; only changed lines are priced
// again. Staff with the "can override prices" permission can set a line's price with a reason.
// Every change is recorded in the change log (shown under "History").
// Extras phase 6 (migration 119): a warning when the selection breaks the needs / not-with rules
// (staff may save anyway), and the approvals for extras that need one.

interface Line {
  id: string
  kind: 'package' | 'extension' | 'extra' | 'fee'
  charge_id: string | null
  catalog_extra_id: string | null
  name_i18n: I18n | null
  quantity: number
  included_quantity: number
  extra_units: number | null
  persons: number | null
  calculated_amount: number
  override_amount: number | null
  override_reason: string | null
  amount: number
}
interface LogEntry {
  id: string
  action: 'add' | 'change' | 'remove' | 'override' | 'override_removed'
  name_i18n: I18n | null
  reason: string | null
  staff_name: string | null
  created_at: string
}
interface Payload {
  lines: Line[]
  selection: { extras: Record<string, number>; packageId: string | null }
  adults: number | null
  children: number | null
  packageSkip: string[]
  seats: number | null
  currency: string
  canOverride: boolean
  options: {
    extras: { catalog_extra_id: string; name_i18n: I18n | null; max_quantity: number | null; description_i18n?: I18n | null; needs_approval?: boolean }[]
    packages: { id: string; name_i18n: I18n | null; items: { catalog_extra_id: string; name_i18n: I18n | null; optional: boolean; included_units: number | null }[] }[]
  }
  log: LogEntry[]
  equipment: { id: string; extra_id: string; unit_id: string | null; quantity: number; source: 'package' | 'standalone'; override_reason: string | null; unit_label: string | null; name_i18n: I18n | null }[]
  units: { id: string; extra_id: string; label: string }[]
  checks?: { stage: 'handover' | 'return'; item_key: string; status: 'ok' | 'damaged' | 'missing' }[]
  rules?: { id: string; active: boolean; requires: string[]; excludes: string[]; name_i18n: I18n | null }[]
}
interface Unavailable { extra_id: string; reason: 'no_stock' | 'reserved_for_packages' | 'window' }

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'flex-end' }
const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

/** defaultOpen (Kevin 2026-12-29): closed while payments are still being taken (the booking page's steps
 *  say when it's ready for handover); follows the page until staff open or close it themselves. */
export default function BookingExtrasCard({ bookingId, defaultOpen = true }: { bookingId: string; defaultOpen?: boolean }) {
  const t = useTranslations('bookingExtras')
  const th = useTranslations('hints')
  const [openState, setOpenState] = useState<boolean | null>(null)
  const open = openState ?? defaultOpen
  const lang = useLocale()
  const [data, setData] = useState<Payload | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [adults, setAdults] = useState('')
  const [children, setChildren] = useState('')
  const [packageId, setPackageId] = useState('')
  const [skip, setSkip] = useState<string[]>([])
  const [qty, setQty] = useState<Record<string, string>>({})
  // Extras shown in the editor: the booking's own ones plus any picked from "Add an extra or fee".
  const [added, setAdded] = useState<string[]>([])
  const [ovLine, setOvLine] = useState<string | null>(null)
  const [ovAmount, setOvAmount] = useState('')
  const [ovReason, setOvReason] = useState('')
  // Equipment that isn't free (migration 116) and the reason for saving anyway.
  const [short, setShort] = useState<Unavailable[] | null>(null)
  const [eqReason, setEqReason] = useState('')

  const fill = useCallback((p: Payload) => {
    setData(p)
    setAdults(p.adults == null ? '' : String(p.adults))
    setChildren(p.children == null ? '' : String(p.children))
    setPackageId(p.selection.packageId ?? '')
    setSkip(p.packageSkip)
    setQty(Object.fromEntries(Object.entries(p.selection.extras).map(([k, v]) => [k, String(v)])))
    setAdded([])
  }, [])

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/bookings/${bookingId}/extras`, { cache: 'no-store' })
      if (!res.ok) { setFailed(true); return }
      fill((await res.json()) as Payload)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [bookingId, fill])

  useEffect(() => { Promise.resolve().then(load) }, [load])

  const post = async (body: Record<string, unknown>, okText: string) => {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(`/api/staff/bookings/${bookingId}/extras`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        const code = typeof json.error === 'string' ? json.error : 'generic'
        if (code === 'equipment_unavailable') setShort(Array.isArray(json.unavailable) ? json.unavailable as Unavailable[] : [])
        setMsg({ kind: 'error', text: t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic') })
        return false
      }
      setShort(null)
      setEqReason('')
      fill(json as Payload)
      setMsg({ kind: 'ok', text: okText })
      return true
    } catch {
      setMsg({ kind: 'error', text: t('errors.generic') })
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = (overrideReason?: string) => post({
    action: 'apply',
    overrideReason: overrideReason ?? null,
    adults: adults === '' ? null : Number(adults),
    children: children === '' ? null : Number(children),
    packageId: packageId || null,
    packageSkip: packageId ? skip : [],
    extras: Object.fromEntries(Object.entries(qty).filter(([, v]) => v !== '' && Number(v) > 0).map(([k, v]) => [k, Number(v)])),
  }, t('saved'))

  const saveOverride = async (lineId: string, amount: number | null) => {
    if (await post({ action: 'override', lineId, amount, reason: ovReason }, amount === null ? t('override.removed') : t('override.saved'))) {
      setOvLine(null); setOvAmount(''); setOvReason('')
    }
  }

  const pkg = useMemo(() => data?.options.packages.find((p) => p.id === packageId) ?? null, [data, packageId])
  const money = (n: number) => formatMoney(n, data?.currency ?? 'EUR', lang)
  const total = (data?.lines ?? []).reduce((s, l) => s + Number(l.amount), 0)
  const nameOf = (n: I18n | null) => localName(n, lang) || t('unnamed')
  const problems = useMemo(() => {
    if (!data?.rules?.length) return []
    const booked = [
      ...Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([k]) => k),
      ...(pkg?.items ?? []).map((i) => i.catalog_extra_id).filter((id) => !skip.includes(id)),
    ]
    return ruleProblems(data.rules, booked, new Set(data.rules.filter((r) => r.active).map((r) => r.id)))
  }, [data, qty, pkg, skip])
  const ruleName = (id: string) => nameOf(data?.rules?.find((r) => r.id === id)?.name_i18n ?? null)

  if (!data) {
    return (
      <div className="surface" data-testid="booking-extras" data-state={failed ? 'error' : 'loading'} style={box}>
        <strong>{t('title')}</strong>
        <p style={muted}>{failed ? t('errors.generic') : t('loading')}</p>
      </div>
    )
  }

  // Only the booking's extras are listed; the rest sit in the "Add an extra or fee" picker.
  const isShown = (id: string) => added.includes(id) || (data.selection.extras[id] ?? 0) > 0 || Number(qty[id] || 0) > 0
  const shownExtras = data.options.extras.filter((x) => isShown(x.catalog_extra_id))
  const hiddenExtras = data.options.extras.filter((x) => !isShown(x.catalog_extra_id))
  // History: lines saved together (same change, same person, same minute) read as one line.
  // The first batch of additions is what the booking started with (e.g. the guest's request).
  const minute = (iso: string) => iso.slice(0, 16)
  const groups: { first: LogEntry; names: string[]; reasons: string[] }[] = []
  for (const e of data.log) {
    const g = groups[groups.length - 1]
    if (g && g.first.action === e.action && g.first.staff_name === e.staff_name && minute(g.first.created_at) === minute(e.created_at)) {
      g.names.push(nameOf(e.name_i18n)); if (e.reason) g.reasons.push(e.reason)
    } else groups.push({ first: e, names: [nameOf(e.name_i18n)], reasons: e.reason ? [e.reason] : [] })
  }
  const oldest = groups.reduce<typeof groups[number] | null>((o, g) => (!o || g.first.created_at < o.first.created_at ? g : o), null)
  const noOptions = data.options.extras.length === 0 && data.options.packages.length === 0

  return (
    <div className="surface" data-testid="booking-extras" data-state="ready" data-count={data.lines.length} data-open={open ? 'true' : 'false'} style={box}>
      <button type="button" onClick={() => setOpenState(!open)} aria-expanded={open} data-testid="bx-toggle"
        style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline', width: '100%',
          background: 'none', border: 'none', padding: 0, margin: 0, cursor: 'pointer', color: 'inherit', font: 'inherit', textAlign: 'left' }}>
        <strong>{open ? '▾' : '▸'} {t('title')}</strong>
        <span style={{ fontSize: 14 }}>
          {!open && <span style={muted} data-testid="bx-count">{t('itemCount', { count: data.lines.length })} · </span>}
          <span data-testid="bx-total" data-amount={total.toFixed(2)}>{t('total', { amount: money(total) })}</span>
        </span>
      </button>

      {/* Extras waiting for a decision stay visible when the section is closed. */}
      <ExtraApprovals bookingId={bookingId} />

      {open && (<>
      <p style={muted}>{t('helper')}</p>

      {/* Booked lines (the saved snapshot) */}
      {data.lines.length === 0 ? (
        <p data-testid="bx-empty" style={muted}>{t('empty')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {data.lines.map((l) => (
            <li key={l.id} data-testid="bx-line" data-kind={l.kind} data-catalog={l.catalog_extra_id ?? ''} data-charge={l.charge_id ?? ''}
              data-overridden={l.override_amount != null ? 'true' : 'false'}
              style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-2)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                <span>
                  {t(`kind.${l.kind}`)}: {nameOf(l.name_i18n)}
                  {l.kind !== 'package' && l.kind !== 'fee' && <> × {l.quantity}</>}
                  {l.included_quantity > 0 && <span style={muted}> {t('includedInPackage', { count: l.included_quantity })}</span>}
                  {l.extra_units != null && l.extra_units > 0 && <span style={muted}> {t('extraUnits', { count: l.extra_units })}</span>}
                </span>
                <span data-testid="bx-line-amount" data-amount={Number(l.amount).toFixed(2)}>
                  {l.override_amount != null && <s style={{ ...muted, marginRight: 6 }}>{money(Number(l.calculated_amount))}</s>}
                  {money(Number(l.amount))}
                </span>
              </div>
              {l.override_amount != null && (
                <p data-testid="bx-line-override-reason" style={muted}>{t('override.reasonShown', { reason: l.override_reason ?? '' })}</p>
              )}
              {data.canOverride && ovLine !== l.id && (
                <div style={row}>
                  <button type="button" className="btn btn-secondary" data-testid="bx-override-open" {...hint(th('extraPrice'))} disabled={busy}
                    onClick={() => { setOvLine(l.id); setOvAmount(String(l.override_amount ?? l.calculated_amount)); setOvReason(l.override_reason ?? '') }}>
                    {t('override.open')}
                  </button>
                  {l.override_amount != null && (
                    <button type="button" className="btn btn-secondary" data-testid="bx-override-remove" {...hint(th('extraPriceRemove'))} disabled={busy}
                      onClick={() => saveOverride(l.id, null)}>{t('override.remove')}</button>
                  )}
                </div>
              )}
              {data.canOverride && ovLine === l.id && (
                <div style={row} data-testid="bx-override-form">
                  <label style={label}>{t('override.amount')}
                    <input type="number" min={0} step="0.01" inputMode="decimal" className="input" data-testid="bx-override-amount"
                      value={ovAmount} onChange={(e) => setOvAmount(e.target.value)} style={{ width: 120 }} />
                  </label>
                  <label style={{ ...label, flex: '1 1 200px' }}>{t('override.reason')}
                    <input type="text" maxLength={500} className="input" data-testid="bx-override-reason"
                      value={ovReason} onChange={(e) => setOvReason(e.target.value)} />
                  </label>
                  <button type="button" className="btn btn-primary" data-testid="bx-override-save"
                    disabled={busy || ovAmount === '' || ovReason.trim().length < 5}
                    onClick={() => saveOverride(l.id, Number(ovAmount))}>{t('override.save')}</button>
                  <button type="button" className="btn btn-secondary" data-testid="bx-override-cancel" disabled={busy}
                    onClick={() => setOvLine(null)}>{t('cancel')}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Editing the selection */}
      <details data-testid="bx-edit">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('edit')}</summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
          <div style={row}>
            <label style={label}>{t('adults')}
              <input type="number" min={1} max={99} inputMode="numeric" className="input" data-testid="bx-adults"
                value={adults} onChange={(e) => setAdults(e.target.value)} style={{ width: 90 }} />
            </label>
            <label style={label}>{t('children')}
              <input type="number" min={0} max={99} inputMode="numeric" className="input" data-testid="bx-children"
                value={children} onChange={(e) => setChildren(e.target.value)} style={{ width: 90 }} />
            </label>
            {data.seats != null && <span style={muted}>{t('seats', { count: data.seats })}</span>}
          </div>

          {noOptions && <p data-testid="bx-no-options" style={muted}>{t('noOptions')}</p>}

          {data.options.packages.length > 0 && (
            <label style={label}>{t('package')}
              <select className="input" data-testid="bx-package" value={packageId} onChange={(e) => { setPackageId(e.target.value); setSkip([]) }}>
                <option value="">{t('noPackage')}</option>
                {data.options.packages.map((p) => <option key={p.id} value={p.id}>{nameOf(p.name_i18n)}</option>)}
              </select>
            </label>
          )}
          {pkg && pkg.items.some((i) => i.optional || i.included_units != null) && (
            <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <legend style={{ fontSize: 13, marginBottom: 4 }}>{t('skipLegend')}</legend>
              {pkg.items.filter((i) => i.optional || i.included_units != null).map((i) => (
                <label key={i.catalog_extra_id} style={{ fontSize: 14, display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" data-testid={`bx-skip-${i.catalog_extra_id}`} checked={skip.includes(i.catalog_extra_id)}
                    onChange={(e) => setSkip((s) => e.target.checked ? [...s, i.catalog_extra_id] : s.filter((x) => x !== i.catalog_extra_id))} />
                  {nameOf(i.name_i18n)}
                </label>
              ))}
            </fieldset>
          )}

          {data.options.extras.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <span style={{ fontSize: 13 }}>{t('extras')}</span>
              {shownExtras.length === 0 && <p data-testid="bx-no-extras" style={muted}>{t('noExtrasYet')}</p>}
              {shownExtras.map((x) => (
                <label key={x.catalog_extra_id} style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', fontSize: 14 }}>
                  <input type="number" min={0} max={x.max_quantity ?? 999} inputMode="numeric" className="input"
                    data-testid={`bx-extra-${x.catalog_extra_id}`} value={qty[x.catalog_extra_id] ?? ''} placeholder="0"
                    onChange={(e) => setQty((q) => ({ ...q, [x.catalog_extra_id]: e.target.value }))} style={{ width: 80 }} />
                  <span>
                    {nameOf(x.name_i18n)}
                    {/* The note the guest sees in the widget (e.g. pets: only after approval). */}
                    {localName(x.description_i18n ?? null, lang) && (
                      <span data-testid={`bx-extra-note-${x.catalog_extra_id}`} style={{ display: 'block', fontSize: 12, color: 'rgb(var(--muted))' }}>{localName(x.description_i18n ?? null, lang)}</span>
                    )}
                    {x.needs_approval && (
                      <span data-testid={`bx-extra-on-request-${x.catalog_extra_id}`} style={{ display: 'block', fontSize: 12, color: 'rgb(var(--warning))' }}>{t('onRequest')}</span>
                    )}
                  </span>
                </label>
              ))}
              {hiddenExtras.length > 0 && (
                <select className="input" data-testid="bx-add-extra" value="" aria-label={t('addExtra')}
                  onChange={(e) => {
                    const id = e.target.value
                    if (!id) return
                    setAdded((a) => [...a, id])
                    setQty((q) => ({ ...q, [id]: '1' }))
                  }} style={{ maxWidth: 320 }}>
                  <option value="">{t('addExtra')}</option>
                  {hiddenExtras.map((x) => <option key={x.catalog_extra_id} value={x.catalog_extra_id}>{nameOf(x.name_i18n)}</option>)}
                </select>
              )}
            </div>
          )}

          {problems.length > 0 && (
            <ul data-testid="bx-rules-warning" style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'rgb(var(--warning))' }}>
              {problems.map((p) => (
                <li key={`${p.extra}-${'needs' in p ? p.needs : p.conflicts}`}>
                  {'needs' in p
                    ? t('rules.needs', { extra: ruleName(p.extra), other: ruleName(p.needs) })
                    : t('rules.conflicts', { extra: ruleName(p.extra), other: ruleName(p.conflicts) })}
                </li>
              ))}
            </ul>
          )}
          <div>
            <button type="button" className="btn btn-primary" data-testid="bx-save" {...hint(th('bkExtrasSave'))} disabled={busy} onClick={() => save()}>{t('save')}</button>
          </div>
        </div>
      </details>

      {short && short.length > 0 && (
        <div data-testid="bx-short" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
            {short.map((u) => (
              <li key={u.extra_id} data-testid="bx-short-item" data-extra={u.extra_id} data-reason={u.reason}>
                {nameOf(data.options.extras.find((x) => x.catalog_extra_id === u.extra_id)?.name_i18n
                  ?? data.equipment.find((h) => h.extra_id === u.extra_id)?.name_i18n ?? null)}: {t(`equipment.reason.${u.reason}`)}
              </li>
            ))}
          </ul>
          {data.canOverride && (
            <div style={row}>
              <label style={{ ...label, flex: '1 1 220px' }}>{t('equipment.overrideReason')}
                <input type="text" maxLength={500} className="input" data-testid="bx-eq-reason" value={eqReason} onChange={(e) => setEqReason(e.target.value)} />
              </label>
              <button type="button" className="btn btn-secondary" data-testid="bx-eq-override" {...hint(th('equipmentAnyway'))} disabled={busy || eqReason.trim().length < 5}
                onClick={() => save(eqReason)}>{t('equipment.saveAnyway')}</button>
            </div>
          )}
        </div>
      )}

      {data.equipment.length > 0 && (
        <div data-testid="bx-equipment" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <strong style={{ fontSize: 14 }}>{t('equipment.title')}</strong>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {data.equipment.map((h) => {
              const swaps = data.units.filter((u) => u.extra_id === h.extra_id)
              return (
                <li key={h.id} data-testid="bx-hold" data-extra={h.extra_id} data-unit={h.unit_id ?? ''} data-source={h.source}
                  style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
                  <span>{nameOf(h.name_i18n)}{h.unit_id ? '' : ` × ${h.quantity}`} · {t(`equipment.source.${h.source}`)}</span>
                  {h.unit_id && (
                    <select className="input" data-testid="bx-hold-unit" value={h.unit_id} disabled={busy} style={{ width: 'auto' }}
                      onChange={(e) => post({ action: 'swap', holdId: h.id, unitId: e.target.value }, t('equipment.swapped'))}>
                      {!swaps.some((u) => u.id === h.unit_id) && <option value={h.unit_id}>{h.unit_label ?? '—'}</option>}
                      {swaps.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
                    </select>
                  )}
                  {h.override_reason && <span style={muted}>{t('equipment.overridden', { reason: h.override_reason })}</span>}
                  {(() => {
                    const given = data.checks?.find((c) => c.stage === 'handover' && c.item_key === `hold:${h.id}`)
                    const back = data.checks?.find((c) => c.stage === 'return' && c.item_key === `hold:${h.id}`)
                    if (!given && !back) return null
                    return (
                      <span data-testid="bx-hold-check" data-return={back?.status ?? ''} style={{ ...muted, color: back && back.status !== 'ok' ? 'rgb(var(--danger))' : undefined }}>
                        {back ? t(`equipment.returned.${back.status}`) : t('equipment.handedOver')}
                      </span>
                    )
                  })()}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {msg && <p data-testid="bx-msg" data-kind={msg.kind} role={msg.kind === 'error' ? 'alert' : 'status'}
        style={{ margin: 0, fontSize: 14, color: msg.kind === 'error' ? 'rgb(var(--danger))' : 'rgb(var(--success))' }}>{msg.text}</p>}

      {/* Change log */}
      {data.log.length > 0 && (
        <details data-testid="bx-log">
          <summary style={{ cursor: 'pointer', fontSize: 14 }}>{t('history.title', { count: groups.length })}</summary>
          <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {groups.map((g) => {
              const e = g.first
              const start = g === oldest && e.action === 'add' && g.names.length > 1
              return (
                <li key={e.id} data-testid="bx-log-entry" data-action={e.action} data-count={g.names.length} data-start={start ? '1' : undefined} style={{ fontSize: 13 }}>
                  {new Date(e.created_at).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })} · {start
                    ? t('history.start', { names: g.names.join(', ') })
                    : t(`history.${e.action}`, { name: g.names.join(', ') })}
                  {e.staff_name && <> · {e.staff_name}</>}
                  {g.reasons.length > 0 && <span style={muted}> · {g.reasons.join('; ')}</span>}
                </li>
              )
            })}
          </ul>
        </details>
      )}
      </>)}
    </div>
  )
}
