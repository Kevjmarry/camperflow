'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { aggregateRequests, loadRequestStats, REQUEST_OUTCOMES, type Bucket, type RequestStats } from '@/lib/finance/requestStats'

// Requests & sources (widget analytics step 4, online_booking add-on): widget requests sent in the
// period, where they came from, how many became bookings and what those are worth. Each row shows
// requests as a light track with the confirmed share in blue on top (one hue, part of a whole);
// every number is also written next to the bar and in the tables.

const CONFIRMED = '#257de0'

const tile: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const th: React.CSSProperties = { textAlign: 'left', padding: 'var(--space-2)', fontSize: 12, color: 'rgb(var(--muted))', fontWeight: 600, whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: 'var(--space-2)', fontSize: 14, borderTop: '1px solid rgb(var(--border))', whiteSpace: 'nowrap' }
const num: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }

type Props = { companyId: string; from: string; to: string; lang: string }

export default function RequestsReport({ companyId, from, to, lang }: Props) {
  const t = useTranslations('reports.requests')
  const supabase = useMemo(() => createClient(), [])
  const [stats, setStats] = useState<RequestStats | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    loadRequestStats(supabase, companyId, from, to)
      .then((s) => { if (alive) { setStats(s); setFailed(false) } })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [supabase, companyId, from, to])

  if (failed) return <p role="alert" style={{ ...muted, color: 'rgb(var(--danger))' }} data-testid="requests-report-failed">{t('loadFailed')}</p>
  if (!stats) return <p style={muted} data-testid="requests-report-loading">{t('loading')}</p>

  const money0 = (n: number) => {
    try { return new Intl.NumberFormat(lang, { style: 'currency', currency: stats.currency, maximumFractionDigits: 0 }).format(n) }
    catch { return `${Math.round(n)} ${stats.currency}` }
  }
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–')
  const agg = aggregateRequests(stats.rows)
  const vehicleName = new Map(stats.vehicles.map((v) => [v.id, v.name]))
  const monthLabel = (key: string) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const months = Array.from(agg.byMonth.values()).sort((a, b) => a.key.localeCompare(b.key))
  const sourceName = (s: { channel: string | null; campaign: string | null }) =>
    s.channel || s.campaign ? [s.channel ?? t('noChannel'), s.campaign].filter(Boolean).join(' · ') : t('direct')
  const maxReq = (list: Bucket[]) => Math.max(1, ...list.map((b) => b.requests))

  const bars = (list: (Bucket & { label: string; id: string })[], prefix: string) => {
    const max = maxReq(list)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {list.map((b) => (
          <div key={b.id} data-testid={`${prefix}-${b.id}`} data-requests={b.requests} data-confirmed={b.confirmed} data-value={b.value.toFixed(2)}
            style={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 32%) 1fr', gap: 'var(--space-2)', alignItems: 'center' }}>
            <span style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b.label}>{b.label}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
              <span aria-hidden style={{ position: 'relative', height: 14, width: `${Math.max(2, (b.requests / max) * 55)}%`, background: 'rgb(var(--border))', borderRadius: '0 4px 4px 0', flex: '0 0 auto' }}>
                {b.confirmed > 0 && <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(b.confirmed / b.requests) * 100}%`, background: CONFIRMED, borderRadius: '0 4px 4px 0' }} />}
              </span>
              <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {t('barText', { requests: b.requests, confirmed: b.confirmed, value: money0(b.value) })}
              </span>
            </span>
          </div>
        ))}
      </div>
    )
  }

  const table = (list: (Bucket & { label: string; id: string })[], firstCol: string, testId: string) => (
    <div style={{ overflowX: 'auto' }}>
      <table data-testid={testId} style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>
          <th style={th}>{firstCol}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.requests')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.confirmed')}</th>
          <th style={{ ...th, textAlign: 'right' }}>{t('cols.rate')}</th><th style={{ ...th, textAlign: 'right' }}>{t('cols.value')}</th>
        </tr></thead>
        <tbody>
          {list.map((b) => (
            <tr key={b.id}><td style={td}>{b.label}</td><td style={num}>{b.requests}</td><td style={num}>{b.confirmed}</td><td style={num}>{pct(b.confirmed, b.requests)}</td><td style={num}>{money0(b.value)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  const sources = agg.bySource.map((s, i) => ({ ...s, id: s.key ? String(i) : 'direct', label: sourceName(s) }))
  const vans = agg.byVan.map((v) => ({ ...v, id: v.key || 'none', label: v.key ? vehicleName.get(v.key) ?? t('unknownVan') : t('noVan') }))
  const monthRows = months.map((m) => ({ ...m, id: m.key, label: monthLabel(m.key) }))

  return (
    <div data-testid="requests-report" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(160px, 100%), 1fr))', gap: 'var(--space-3)' }}>
        {[
          { key: 'requests', value: String(agg.total.requests) },
          { key: 'confirmed', value: String(agg.total.confirmed) },
          { key: 'rate', value: pct(agg.total.confirmed, agg.total.requests) },
          { key: 'value', value: money0(agg.total.value) },
        ].map((s) => (
          <div key={s.key} className="surface" style={tile} data-testid={`requests-tile-${s.key}`}>
            <span style={muted}>{t(`tiles.${s.key}`)}</span>
            <strong style={{ fontSize: 24, fontVariantNumeric: 'tabular-nums' }}>{s.value}</strong>
          </div>
        ))}
      </div>
      <p style={muted}>{t('basis')}</p>

      {agg.total.requests === 0 ? (
        <div className="surface" style={tile}><p style={muted} data-testid="requests-empty">{t('empty')}</p></div>
      ) : (
        <>
          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="requests-sources">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
              <h2 style={{ margin: 0, fontSize: 17 }}>{t('bySource')}</h2>
              <div style={{ display: 'flex', gap: 'var(--space-3)', fontSize: 13, alignItems: 'center' }} data-testid="requests-legend">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: 'rgb(var(--border))' }} />{t('tiles.requests')}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: CONFIRMED }} />{t('tiles.confirmed')}</span>
              </div>
            </div>
            {bars(sources, 'requests-source')}
            {table(sources, t('cols.source'), 'requests-source-table')}
            <p style={muted}>{t('sourceHelp')}</p>
          </section>

          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="requests-outcomes">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t('byOutcome')}</h2>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {REQUEST_OUTCOMES.map((o) => (
                <span key={o} data-testid={`requests-outcome-${o}`} data-count={agg.byOutcome[o]}
                  style={{ border: '1px solid rgb(var(--border))', borderRadius: 999, padding: '4px 12px', fontSize: 13 }}>
                  {t(`outcomes.${o}`)}: <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{agg.byOutcome[o]}</strong>
                </span>
              ))}
            </div>
          </section>

          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="requests-vans">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t('byVan')}</h2>
            {bars(vans, 'requests-van')}
            {table(vans, t('cols.van'), 'requests-van-table')}
          </section>

          <section className="surface" style={{ ...tile, gap: 'var(--space-3)' }} data-testid="requests-months">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t('byMonth')}</h2>
            {bars(monthRows, 'requests-month')}
            {table(monthRows, t('cols.month'), 'requests-month-table')}
          </section>
        </>
      )}
    </div>
  )
}
