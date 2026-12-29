'use client'

import { useEffect, useMemo, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useCanManage } from '@/components/staff/useCanManage'
import { loadEarnings, type Earnings, type EarningRow } from '@/lib/finance/bookingTotal'
import { bookingsCsv, googleAdsCsv, googleAdsRows } from '@/lib/finance/conversionExport'
import RequestsReport from '@/components/staff/reports/RequestsReport'
import AddonLocked from '@/components/staff/billing/AddonLocked'
import { hint } from '@/lib/ui/hint'

// Earnings report: earned (trip ended) and upcoming (still to come) for the chosen period, by
// month and by van, with tiles, a stacked month chart (tap a month to read it) and tables.
// Counts confirmed, on-rent and completed bookings by pickup date; never cancelled or draft ones.
// Chart colours: validated categorical slots 1 (earned, blue) and 2 (upcoming, orange); the
// orange is below 3:1 on white, so every number is also in the readout and the tables.

const EARNED = '#257de0'
const UPCOMING = '#f47230'

const tile: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const th: React.CSSProperties = { textAlign: 'left', padding: 'var(--space-2)', fontSize: 12, color: 'rgb(var(--muted))', fontWeight: 600, whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: 'var(--space-2)', fontSize: 14, borderTop: '1px solid rgb(var(--border))', whiteSpace: 'nowrap' }
const num: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }

type Period = { kind: 'year'; year: number } | { kind: 'custom'; from: string; to: string }

const CONV_NAME_KEY = 'camperflow_conversion_name'

/** Saves a CSV in the browser. bom: for Excel (the bookings file); never for Google's file. */
function downloadCsv(name: string, text: string, bom: boolean) {
  const blob = new Blob([bom ? '\ufeff' + text : text], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const pad = (n: number) => String(n).padStart(2, '0')
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/** Months (YYYY-MM) covering [from, to). */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7))
  const end = to.slice(0, 7)
  for (let i = 0; i < 60; i++) {
    const key = `${y}-${pad(m)}`
    if (key > end || (key === end && to.slice(8) === '01')) break
    out.push(key)
    m++; if (m > 12) { m = 1; y++ }
  }
  return out
}

export default function EarningsReport({ today }: { today?: string } = {}) {
  const t = useTranslations('reports')
  const tHint = useTranslations('hints')
  const lang = useLocale()
  const canManage = useCanManage()
  const supabase = useMemo(() => createClient(), [])
  const thisYear = today ? Number(today.slice(0, 4)) : appNow().getFullYear()
  const [period, setPeriod] = useState<Period>({ kind: 'year', year: thisYear })
  const [customFrom, setCustomFrom] = useState(`${thisYear}-01-01`)
  const [customTo, setCustomTo] = useState(`${thisYear}-12-31`)
  const [data, setData] = useState<Earnings | null>(null)
  // The period the shown data was loaded for: 'ready' only when it matches the period on screen.
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [showMonthTable, setShowMonthTable] = useState(false)
  // Exports (widget analytics step 3): online_booking add-on; the conversion name is remembered here.
  const [companyId, setCompanyId] = useState<string | null>(null)
  const [hasAddon, setHasAddon] = useState(false)
  const [convName, setConvName] = useState(() =>
    (typeof window !== 'undefined' && window.localStorage.getItem(CONV_NAME_KEY)) || 'Confirmed booking')
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  // Step 4: Requests & sources tab (online_booking add-on), same period as the earnings.
  const [tab, setTab] = useState<'earnings' | 'requests'>('earnings')

  const range = period.kind === 'year'
    ? { from: `${period.year}-01-01`, to: `${period.year + 1}-01-01` }
    : { from: period.from, to: addDay(period.to) }
  const fresh = loadedKey === `${range.from}|${range.to}`

  useEffect(() => {
    if (canManage !== true) return
    let alive = true
    ;(async () => {
      setFailed(false)
      const { data: { user } } = await supabase.auth.getUser()
      const { data: profile } = user
        ? await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
        : { data: null }
      if (!profile?.company_id) { if (alive) setFailed(true); return }
      try {
        const [e, addon] = await Promise.all([
          loadEarnings(supabase, profile.company_id as string, range.from, range.to),
          supabase.rpc('company_has_addon', { p_company_id: profile.company_id, p_addon_key: 'online_booking' }),
        ])
        if (alive) { setData(e); setLoadedKey(`${range.from}|${range.to}`); setPicked(null); setCompanyId(profile.company_id as string); setHasAddon(addon.data === true) }
      } catch { if (alive) setFailed(true) }
    })()
    return () => { alive = false }
  }, [canManage, supabase, range.from, range.to])

  const money0 = (n: number) => {
    try { return new Intl.NumberFormat(lang, { style: 'currency', currency: data?.currency ?? 'EUR', maximumFractionDigits: 0 }).format(n) }
    catch { return `${Math.round(n)} ${data?.currency ?? ''}` }
  }
  const monthLabel = (key: string, style: 'short' | 'long' = 'short') =>
    new Date(`${key}-15T12:00:00Z`).toLocaleDateString(lang, { month: style, ...(style === 'long' ? { year: 'numeric' } : {}), timeZone: 'UTC' })

  // Google Ads: bookings confirmed from widget requests in the last 90 days that carry a Google click id.
  const exportGoogle = async () => {
    if (!companyId || !data) return
    setExporting(true); setExportMsg(null)
    try {
      window.localStorage.setItem(CONV_NAME_KEY, convName.trim() || 'Confirmed booking')
      const since = new Date(Date.parse(data.now) - 90 * 86_400_000).toISOString()
      const { data: reqs } = await supabase.from('booking_requests').select('booking_id')
        .eq('company_id', companyId).eq('status', 'confirmed').gte('created_at', since)
        .not('booking_id', 'is', null).not('attribution', 'is', null).limit(1000)
      const ids = ((reqs ?? []) as { booking_id: string }[]).map((r) => r.booking_id)
      const loaded = ids.length ? await loadEarnings(supabase, companyId, '', '', ids) : { ...data, rows: [] }
      // A booking cancelled after it was confirmed is no conversion.
      const e = { ...loaded, rows: loaded.rows.filter((r) => r.status !== 'cancelled') }
      const n = googleAdsRows(e.rows, data.now).length
      downloadCsv(`google-ads-conversions-${data.today}.csv`, googleAdsCsv(e.rows, { conversionName: convName, timeZone: data.timeZone, currency: data.currency, now: data.now }), false)
      setExportMsg(t('export.done', { n }))
    } catch { setExportMsg(t('export.failed')) }
    setExporting(false)
  }
  const exportBookings = () => {
    if (!data || !fresh) return
    downloadCsv(`confirmed-bookings-${range.from}-${range.to}.csv`, bookingsCsv(data.rows, { vehicles: data.vehicles, currency: data.currency, timeZone: data.timeZone }), true)
    setExportMsg(t('export.done', { n: data.rows.length }))
  }

  if (canManage === false) {
    return (
      <div className="surface" data-testid="reports-no-access" style={tile}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <p style={muted}>{t('managersOnly')}</p>
      </div>
    )
  }

  const rows: EarningRow[] = data?.rows ?? []
  const priced = rows.filter((r) => r.amount != null)
  const earned = priced.filter((r) => r.earned).reduce((a, r) => a + r.amount!, 0)
  const upcoming = priced.filter((r) => !r.earned).reduce((a, r) => a + r.amount!, 0)
  const total = earned + upcoming
  const estimated = rows.filter((r) => r.source === 'calculated').length
  const unpriced = rows.length - priced.length

  const months = monthsBetween(range.from, range.to)
  const byMonth = months.map((m) => {
    const rs = priced.filter((r) => r.pickupDate.slice(0, 7) === m)
    return {
      key: m,
      earned: rs.filter((r) => r.earned).reduce((a, r) => a + r.amount!, 0),
      upcoming: rs.filter((r) => !r.earned).reduce((a, r) => a + r.amount!, 0),
      count: rs.length,
    }
  })
  const maxMonth = Math.max(1, ...byMonth.map((m) => m.earned + m.upcoming))
  // Recessive gridlines at round steps.
  const step = (() => { const raw = maxMonth / 3; const p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? raw })()
  const top = Math.max(step, Math.ceil(maxMonth / step) * step)
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  const sel = byMonth.find((m) => m.key === picked) ?? null

  const vehicleName = new Map((data?.vehicles ?? []).map((v) => [v.id, v.name]))
  const byVan = Array.from(new Set(rows.map((r) => r.vehicleId ?? ''))).map((id) => {
    const rs = rows.filter((r) => (r.vehicleId ?? '') === id)
    const amount = rs.reduce((a, r) => a + (r.amount ?? 0), 0)
    const nights = rs.reduce((a, r) => a + r.nights, 0)
    return { id, name: id ? vehicleName.get(id) ?? t('unknownVan') : t('noVan'), count: rs.length, nights, amount, perNight: nights ? amount / nights : 0 }
  }).sort((a, b) => b.amount - a.amount)
  const maxVan = Math.max(1, ...byVan.map((v) => v.amount))

  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2, thisYear - 3]

  return (
    <div data-testid="earnings-report" data-state={data && fresh ? 'ready' : failed ? 'error' : 'loading'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div>
          <h1 style={{ margin: 0 }}>{t('title')}</h1>
          <p style={muted}>{t('subtitle')}</p>
        </div>
        {/* Filters: one row above the charts. */}
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('period')}
            <select className="input" data-testid="reports-period" value={period.kind === 'year' ? String(period.year) : 'custom'}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'custom') setPeriod({ kind: 'custom', from: customFrom, to: customTo })
                else setPeriod({ kind: 'year', year: Number(v) })
              }}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
              <option value="custom">{t('custom')}</option>
            </select>
          </label>
          {period.kind === 'custom' && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                {t('from')}
                <input type="date" className="input" data-testid="reports-from" value={customFrom}
                  onChange={(e) => { setCustomFrom(e.target.value); if (e.target.value && e.target.value <= customTo) setPeriod({ kind: 'custom', from: e.target.value, to: customTo }) }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                {t('to')}
                <input type="date" className="input" data-testid="reports-to" value={customTo} min={customFrom}
                  onChange={(e) => { setCustomTo(e.target.value); if (e.target.value && e.target.value >= customFrom) setPeriod({ kind: 'custom', from: customFrom, to: e.target.value }) }} />
              </label>
            </>
          )}
        </div>
      </div>

      {hasAddon && companyId && (
        <div role="tablist" aria-label={t('tabs.label')} data-testid="reports-tabs" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          {(['earnings', 'requests'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`reports-tab-${k}`}
              className={tab === k ? 'btn btn-primary' : 'btn'} onClick={() => setTab(k)}>
              {t(`tabs.${k}`)}
            </button>
          ))}
        </div>
      )}

      {data && !hasAddon && companyId && <AddonLocked addon="online_booking" feature="reports" variant="inline" testId="reports-addon-locked" />}

      {tab === 'requests' && hasAddon && companyId && <RequestsReport companyId={companyId} from={range.from} to={range.to} lang={lang} />}

      {failed && <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }}>{t('loadFailed')}</p>}
      {!data && !failed && <p style={muted}>{t('loading')}</p>}

      {data && (tab === 'earnings' || !hasAddon) && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))', gap: 'var(--space-3)' }}>
            {[
              { key: 'earned', value: money0(earned), swatch: EARNED },
              { key: 'upcoming', value: money0(upcoming), swatch: UPCOMING },
              { key: 'bookings', value: String(rows.length) },
              { key: 'average', value: priced.length ? money0(total / priced.length) : '–' },
            ].map((s) => (
              <div key={s.key} className="surface" style={tile} data-testid={`reports-tile-${s.key}`}>
                <span style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {s.swatch && <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: s.swatch, display: 'inline-block' }} />}
                  {t(`tiles.${s.key}`)}
                </span>
                <strong style={{ fontSize: 24, fontVariantNumeric: 'tabular-nums' }}>{s.value}</strong>
              </div>
            ))}
          </div>
          {(estimated > 0 || unpriced > 0) && (
            <p style={muted} data-testid="reports-estimate-note">
              {estimated > 0 && t('estimatedNote', { n: estimated })}{estimated > 0 && unpriced > 0 && ' '}
              {unpriced > 0 && t('unpricedNote', { n: unpriced })}
            </p>
          )}

          {/* ── By month: stacked earned + upcoming; tap a month to read it ── */}
          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="reports-months">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
              <h2 style={{ margin: 0, fontSize: 17 }}>{t('byMonth')}</h2>
              <div style={{ display: 'flex', gap: 'var(--space-3)', fontSize: 13, alignItems: 'center' }} data-testid="reports-legend">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: EARNED }} />{t('tiles.earned')}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: UPCOMING }} />{t('tiles.upcoming')}</span>
              </div>
            </div>
            <p style={{ ...muted, minHeight: 20 }} data-testid="reports-readout" aria-live="polite">
              {sel ? t('readout', { month: monthLabel(sel.key, 'long'), earned: money0(sel.earned), upcoming: money0(sel.upcoming), n: sel.count }) : t('tapHint')}
            </p>
            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
              {/* y-axis labels */}
              <div aria-hidden style={{ position: 'relative', width: 52, height: 200, flex: '0 0 auto' }}>
                {ticks.map((v) => (
                  <span key={v} style={{ position: 'absolute', right: 0, bottom: `calc(${(v / top) * 100}% - 7px)`, fontSize: 11, color: 'rgb(var(--muted))', fontVariantNumeric: 'tabular-nums' }}>{money0(v)}</span>
                ))}
              </div>
              <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                <div aria-hidden style={{ position: 'absolute', inset: 0, height: 200 }}>
                  {ticks.map((v) => (
                    <div key={v} style={{ position: 'absolute', left: 0, right: 0, bottom: `${(v / top) * 100}%`, borderTop: `1px ${v === 0 ? 'solid' : 'dashed'} rgb(var(--border))` }} />
                  ))}
                </div>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'flex-end', gap: 2, height: 200 }}>
                  {byMonth.map((m) => {
                    const sum = m.earned + m.upcoming
                    const active = picked === m.key
                    return (
                      <button key={m.key} type="button" data-testid={`reports-month-${m.key}`}
                        data-earned={m.earned.toFixed(2)} data-upcoming={m.upcoming.toFixed(2)}
                        aria-label={t('readout', { month: monthLabel(m.key, 'long'), earned: money0(m.earned), upcoming: money0(m.upcoming), n: m.count })}
                        aria-pressed={active}
                        onClick={() => setPicked(m.key)} onMouseEnter={() => setPicked(m.key)}
                        style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center',
                          padding: 0, border: 'none', cursor: 'pointer', borderRadius: 4, background: active ? 'rgb(var(--border-light))' : 'transparent' }}>
                        <span style={{ width: '62%', maxWidth: 28, display: 'flex', flexDirection: 'column', gap: m.upcoming > 0 && m.earned > 0 ? 2 : 0 }}>
                          {m.upcoming > 0 && <span style={{ display: 'block', height: `${(m.upcoming / top) * 196}px`, background: UPCOMING, borderRadius: '4px 4px 0 0' }} />}
                          {m.earned > 0 && <span style={{ display: 'block', height: `${(m.earned / top) * 196}px`, background: EARNED, borderRadius: m.upcoming > 0 ? 0 : '4px 4px 0 0' }} />}
                          {sum === 0 && <span style={{ display: 'block', height: 0 }} />}
                        </span>
                      </button>
                    )
                  })}
                </div>
                <div aria-hidden style={{ display: 'flex', gap: 2, marginTop: 4 }}>
                  {byMonth.map((m, i) => (
                    <span key={m.key} style={{ flex: 1, minWidth: 0, textAlign: 'center', fontSize: 11, color: 'rgb(var(--muted))', overflow: 'hidden' }}>
                      {byMonth.length > 14 && i % 2 ? '' : monthLabel(m.key)}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <button type="button" className="btn" style={{ alignSelf: 'flex-start', fontSize: 12, padding: 'var(--space-1) var(--space-3)' }}
              data-testid="reports-month-table-toggle" aria-expanded={showMonthTable} onClick={() => setShowMonthTable((v) => !v)}>
              {showMonthTable ? t('hideTable') : t('showTable')}
            </button>
            {showMonthTable && (
              <div style={{ overflowX: 'auto' }}>
                <table data-testid="reports-month-table" style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr><th style={th}>{t('cols.month')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.bookings')}</th><th style={{ ...th, textAlign: 'right' }}>{t('tiles.earned')}</th><th style={{ ...th, textAlign: 'right' }}>{t('tiles.upcoming')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.total')}</th></tr></thead>
                  <tbody>
                    {byMonth.map((m) => (
                      <tr key={m.key}><td style={td}>{monthLabel(m.key, 'long')}</td><td style={num}>{m.count}</td><td style={num}>{money0(m.earned)}</td><td style={num}>{money0(m.upcoming)}</td><td style={num}>{money0(m.earned + m.upcoming)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ── Exports (online_booking add-on): Google Ads click conversions, confirmed bookings ── */}
          {hasAddon && (
            <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="reports-export">
              <h2 style={{ margin: 0, fontSize: 17 }}>{t('export.title')}</h2>
              <p style={muted}>{t('export.help')}</p>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  {t('export.conversionName')}
                  <input className="input" value={convName} maxLength={100} data-testid="reports-conversion-name"
                    onChange={(e) => setConvName(e.target.value)} style={{ width: 220 }} />
                </label>
                <button type="button" className="btn btn-primary" disabled={exporting} data-testid="reports-export-google" {...hint(tHint('exportGoogleAds'))} onClick={() => void exportGoogle()}>
                  {t('export.google')}
                </button>
                <button type="button" className="btn" disabled={exporting || !fresh} data-testid="reports-export-bookings" {...hint(tHint('exportBookings'))} onClick={exportBookings}>
                  {t('export.bookings')}
                </button>
              </div>
              <p style={muted}>{t('export.googleHelp')}</p>
              {exportMsg && <p role="status" style={muted} data-testid="reports-export-msg">{exportMsg}</p>}
            </section>
          )}

          {/* ── By van: one series, ranked, value at the bar end, full table below ── */}
          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="reports-vans">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t('byVan')}</h2>
            {byVan.length === 0 ? <p style={muted} data-testid="reports-empty">{t('empty')}</p> : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {byVan.map((v) => (
                    <div key={v.id || 'none'} data-testid={`reports-van-${v.id || 'none'}`} data-amount={v.amount.toFixed(2)}
                      style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 30%) 1fr', gap: 'var(--space-2)', alignItems: 'center' }}>
                      <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={v.name}>{v.name}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
                        <span aria-hidden style={{ height: 14, width: `${Math.max(1, (v.amount / maxVan) * 78)}%`, background: EARNED, borderRadius: '0 4px 4px 0' }} />
                        <span style={{ fontSize: 13, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{money0(v.amount)}</span>
                      </span>
                    </div>
                  ))}
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table data-testid="reports-van-table" style={{ borderCollapse: 'collapse', width: '100%' }}>
                    <thead><tr>
                      <th style={th}>{t('cols.van')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.bookings')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.nights')}</th>
                      <th style={{ ...th, textAlign: 'right' }}>{t('cols.total')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.share')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.perNight')}</th>
                    </tr></thead>
                    <tbody>
                      {byVan.map((v) => (
                        <tr key={v.id || 'none'}>
                          <td style={td}>{v.name}</td><td style={num}>{v.count}</td><td style={num}>{v.nights}</td><td style={num}>{money0(v.amount)}</td>
                          <td style={num}>{total ? `${Math.round((v.amount / total) * 100)}%` : '–'}</td><td style={num}>{v.nights ? money0(v.perNight) : '–'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}
