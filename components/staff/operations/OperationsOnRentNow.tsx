'use client'

import { useState, useEffect } from 'react'
import { appNow, appNowMs } from '@/lib/time/appNow'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { OpsOnRentRow } from '@/lib/staff/operations/getOpsOnRentNow'
import { whatsappLink } from '@/lib/customers/whatsapp'
import WhatsAppLink from '@/components/WhatsAppLink'

interface Props {
  rows: OpsOnRentRow[]
  companyTimezone?: string
}

// ── Severity chip ─────────────────────────────────────────────────────────────

function SeverityChip({
  severity,
  label,
}: {
  severity: 'short' | 'medium' | 'comfortable'
  label: string
}) {
  const styleMap: Record<'short' | 'medium' | 'comfortable', React.CSSProperties> = {
    short: {
      color: 'rgb(var(--danger))',
      background: 'rgb(var(--danger) / 0.15)',
      border: '1.5px solid rgb(var(--danger))',
    },
    medium: {
      color: 'rgb(var(--warning))',
      background: 'rgb(var(--warning) / 0.14)',
      border: '1px solid rgb(var(--warning) / 0.28)',
    },
    comfortable: {
      color: 'rgb(var(--success))',
      background: 'rgb(var(--success) / 0.12)',
      border: '1px solid rgb(var(--success) / 0.3)',
    },
  }
  return (
    <span
      style={{
        display: 'inline-flex',
        fontSize: '12px',
        fontWeight: 500,
        borderRadius: '4px',
        padding: '3px 8px',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...styleMap[severity],
      }}
    >
      {label}
    </span>
  )
}

// ─────────────────────────────────────────────────────────────────────────────

const ON_RENT_LIMIT = 5
// Beyond this many days a "(in Nd)" suffix is noise: the date (with its year) says enough.
const RELATIVE_MAX_DAYS = 30

export default function OperationsOnRentNow({ rows, companyTimezone }: Props) {
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('staff.operations.onRentNow')
  const th = useTranslations('hints')
  const tOps = useTranslations('staff.operations')

  // Both states start empty/false so SSR and the first hydration pass produce
  // identical output (absolute date only). Populated together after mount.
  const [mounted, setMounted] = useState(false)
  const [relSuffixes, setRelSuffixes] = useState<Record<string, string>>({})
  // Long lists show the next few returns first.
  const [showAll, setShowAll] = useState(false)
  const visibleRows = showAll ? rows : rows.slice(0, ON_RENT_LIMIT)

  function formatDateShort(iso: string) {
    const d = new Date(iso)
    if (mounted) {
      const now = appNow()
      if (d.toDateString() === now.toDateString()) return tOps('countdown.today')
      if (d.toDateString() === new Date(now.getTime() + 86_400_000).toDateString()) return tOps('countdown.tomorrow')
      if (d.getFullYear() !== now.getFullYear()) return d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })
    }
    return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  }

  function formatTime(iso: string) {
    return new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', ...(companyTimezone && { timeZone: companyTimezone }) })
  }

  function absReturnText(returnAt: string): string {
    return `${formatDateShort(returnAt)}, ${formatTime(returnAt)}`
  }

  // Runs once after mount — safe to read Date.now() here, never during render.
  // React 18 batches setMounted + setRelSuffixes into a single re-render.
  useEffect(() => {
    fetch('/api/staff/ops-snapshot').catch(() => {})
    setMounted(true)
    const suffixes: Record<string, string> = {}
    rows.forEach((r) => {
      const diffMs = new Date(r.returnAt).getTime() - appNowMs()
      const absDiffMs = Math.abs(diffMs)
      const absDiffH = Math.round(absDiffMs / (1000 * 60 * 60))
      const absDiffD = Math.round(absDiffMs / (1000 * 60 * 60 * 24))
      if (!r.isOverdue && absDiffD > RELATIVE_MAX_DAYS) return
      suffixes[String(r.id)] = r.isOverdue
        ? (absDiffH < 24 ? t('overdueHours', { count: absDiffH }) : t('overdueDays', { count: absDiffD }))
        : (absDiffH < 24 ? t('inHours', { count: absDiffH }) : t('inDaysShort', { count: absDiffD }))
    })
    setRelSuffixes(suffixes)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function returnLabel(r: OpsOnRentRow): string {
    const abs = absReturnText(r.returnAt)
    const rel = relSuffixes[String(r.id)]
    return rel ? `${abs} (${rel})` : abs
  }

  function formatPrepWindow(prepWindowMs: number): string {
    const hours = prepWindowMs / (1000 * 60 * 60)
    if (hours < 1) return t('sameDayPrep')
    if (hours < 24) return `${Math.round(hours)}h`
    const days = Math.round(hours / 24)
    return days === 1 ? t('prepDayOne') : t('prepDays', { count: days })
  }

  return (
    <div className="surface" style={{ padding: 'var(--space-6)' }}>
      <style>{`
        /* ── Desktop/tablet row (≥768px) ── */
        .on-rent-row {
          display: grid;
          grid-template-columns: 1fr 1fr 1fr 1fr auto;
          align-items: center;
          padding: var(--space-3);
          border: 1px solid rgb(var(--border));
          border-radius: var(--radius);
          gap: var(--space-4);
        }
        /* ── Mobile card (<768px) ── */
        @media (max-width: 767px) {
          .on-rent-row {
            display: flex;
            flex-direction: column;
            gap: 0;
            padding: var(--space-3);
            align-items: stretch;
          }
          /* Vehicle + View action on one line */
          .on-rent-col-vehicle {
            display: flex;
            flex-direction: row;
            justify-content: space-between;
            align-items: flex-start;
            gap: var(--space-3);
            padding-bottom: var(--space-2);
            margin-bottom: var(--space-2);
            border-bottom: 1px solid rgb(var(--border));
          }
          .on-rent-col-vehicle .on-rent-vehicle-text {
            min-width: 0;
          }
          /* Hide the standalone view column — view is shown inside vehicle col */
          .on-rent-col-view {
            display: none;
          }
          /* Hide desktop-only columns — mobile-only div renders them instead */
          .on-rent-col-desktop {
            display: none;
          }
          /* Each data row: label on left, value on right */
          .on-rent-data-row {
            display: flex;
            justify-content: space-between;
            align-items: baseline;
            gap: var(--space-3);
            padding: 5px 0;
          }
          .on-rent-data-row + .on-rent-data-row {
            border-top: 1px solid rgb(var(--border) / 0.5);
          }
          .on-rent-data-label {
            font-size: 12px;
            color: rgb(var(--muted));
            white-space: nowrap;
            flex-shrink: 0;
          }
          .on-rent-data-value {
            font-size: 13px;
            color: rgb(var(--text));
            text-align: right;
            min-width: 0;
          }
          /* View link inline (shown next to vehicle name on mobile) */
          .on-rent-view-inline {
            display: inline-flex;
            align-items: center;
            font-size: 12px;
            font-weight: 500;
            color: rgb(var(--brand));
            text-decoration: none;
            padding: 4px 10px;
            border: 1px solid rgb(var(--brand) / 0.4);
            border-radius: var(--radius);
            white-space: nowrap;
            flex-shrink: 0;
          }
          /* Hide mobile-only elements on desktop */
          .on-rent-mobile-only {
            display: block;
          }
        }
        @media (min-width: 768px) {
          .on-rent-mobile-only {
            display: none;
          }
          .on-rent-view-inline {
            display: none;
          }
          /* On desktop keep label-above-value layout in each column */
          .on-rent-data-row {
            display: contents;
          }
          .on-rent-col-vehicle {
            min-width: 0;
          }
        }
      `}</style>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 'var(--space-4)',
        }}
      >
        <h2 style={{ fontSize: '18px', margin: 0, color: 'rgb(var(--text))' }}>
          {t('title')}
        </h2>
      </div>

      {rows.length === 0 ? (
        <p style={{ fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('empty')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {visibleRows.map((r) => {
            const label = returnLabel(r)
            // WhatsApp the renter: opens the staff member's own WhatsApp with a short greeting.
            const first = r.customerName.replace(/^(\[\?\]|\?)\s*/, '').trim().split(/\s+/)[0] ?? ''
            const waHref = whatsappLink(r.customerPhone, t('whatsappGreeting', { name: first }))
            const wa = (where: string) => waHref && (
              <WhatsAppLink href={waHref} size="sm" testId={`on-rent-whatsapp-${where}-${r.id}`}>WhatsApp</WhatsAppLink>
            )
            return (
              <div key={r.id} className="on-rent-row" data-testid={`on-rent-row-${r.id}`}>

                {/* ── Vehicle col (desktop) / Vehicle + View header (mobile) ── */}
                <div className="on-rent-col-vehicle" style={{ minWidth: 0 }}>
                  <div className="on-rent-vehicle-text" style={{ minWidth: 0 }}>
                    {/* Desktop label */}
                    <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: '2px' }}>
                      {t('vehicle')}
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.vehicleName}
                    </div>
                  </div>
                  {/* View link shown inline with vehicle on mobile */}
                  <Link
                    href={`/${locale}/staff/bookings/${r.id}`}
                    className="on-rent-view-inline"
                    {...hint(th('opsViewBooking'))}
                  >
                    {t('view')}
                  </Link>
                </div>

                {/* ── Customer ── */}
                {/* Desktop column */}
                <div className="on-rent-col-desktop" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: '2px' }}>
                    {t('customer')}
                  </div>
                  <div style={{ fontSize: '14px', color: 'rgb(var(--text))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.customerName}
                    {r.bookingNumber ? (
                      <span style={{ color: 'rgb(var(--muted))', fontWeight: 400 }}> · {r.bookingNumber}</span>
                    ) : null}
                  </div>
                  {wa('desktop')}
                </div>

                {/* ── Coming back ── */}
                {/* Desktop column */}
                <div className="on-rent-col-desktop" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: '2px' }}>
                    {t('comingBack')}
                  </div>
                  <div
                    style={{
                      fontSize: '14px',
                      fontWeight: r.isOverdue ? 600 : 400,
                      color: r.isOverdue ? 'rgb(var(--danger))' : 'rgb(var(--text))',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {r.isOverdue && (
                      <span style={{ marginRight: '4px' }}>⚠</span>
                    )}
                    {label}
                  </div>
                </div>

                {/* ── Prep window ── */}
                {/* Desktop column */}
                <div className="on-rent-col-desktop" style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: '2px' }}>
                    {t('prepWindow')}
                  </div>
                  {r.prepWindowMs === null ? (
                    <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', fontStyle: 'italic' }}>
                      {t('noUpcomingBooking')}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '14px', fontWeight: 600, color: 'rgb(var(--text))' }}>
                          {formatPrepWindow(r.prepWindowMs)}
                        </span>
                        {r.prepSeverity && (
                          <SeverityChip
                            severity={r.prepSeverity}
                            label={t(`prepSeverity.${r.prepSeverity}`)}
                          />
                        )}
                      </div>
                      {r.nextBookingPickupAt && (
                        <span style={{ fontSize: '12px', color: 'rgb(var(--muted))' }}>
                          {t('nextBookingAt', {
                            date: formatDateShort(r.nextBookingPickupAt),
                            time: formatTime(r.nextBookingPickupAt),
                          })}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* ── Desktop view link ── */}
                <Link
                  href={`/${locale}/staff/bookings/${r.id}`}
                  className="on-rent-col-view"
                  {...hint(th('opsViewBooking'))}
                  style={{ fontSize: '13px', color: 'rgb(var(--brand))', textDecoration: 'none', flexShrink: 0 }}
                >
                  {t('view')}
                </Link>

                {/* ── Mobile-only stacked rows ── */}
                <div className="on-rent-mobile-only">
                  {/* Customer */}
                  <div className="on-rent-data-row">
                    <span className="on-rent-data-label">{t('customer')}</span>
                    <span className="on-rent-data-value">
                      {r.customerName}
                      {r.bookingNumber ? (
                        <span style={{ color: 'rgb(var(--muted))' }}> · {r.bookingNumber}</span>
                      ) : null}
                      {waHref && <> · {wa('mobile')}</>}
                    </span>
                  </div>

                  {/* Coming back */}
                  <div className="on-rent-data-row">
                    <span className="on-rent-data-label">{t('comingBack')}</span>
                    <span
                      className="on-rent-data-value"
                      style={{
                        fontWeight: r.isOverdue ? 600 : 400,
                        color: r.isOverdue ? 'rgb(var(--danger))' : 'rgb(var(--text))',
                      }}
                    >
                      {r.isOverdue && <span style={{ marginRight: '3px' }}>⚠</span>}
                      {label}
                    </span>
                  </div>

                  {/* Prep window. Phones (usability audit 2026-12-31): only when it is short or medium, not
                      "comfortable" or "no next booking" (planning detail; desktop keeps its column). */}
                  {r.prepWindowMs !== null && r.prepSeverity !== null && r.prepSeverity !== 'comfortable' && (
                  <div className="on-rent-data-row">
                    <span className="on-rent-data-label">{t('prepWindow')}</span>
                    <span className="on-rent-data-value">
                      {r.prepWindowMs === null ? (
                        <span style={{ color: 'rgb(var(--muted))', fontStyle: 'italic' }}>{t('noUpcomingBooking')}</span>
                      ) : (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          <span style={{ fontWeight: 600 }}>{formatPrepWindow(r.prepWindowMs)}</span>
                          {r.prepSeverity && (
                            <SeverityChip severity={r.prepSeverity} label={t(`prepSeverity.${r.prepSeverity}`)} />
                          )}
                        </span>
                      )}
                    </span>
                  </div>
                  )}

                  {/* Next pickup date (only beside a short or medium prep window) */}
                  {r.prepWindowMs !== null && r.prepSeverity !== null && r.prepSeverity !== 'comfortable' && r.nextBookingPickupAt && (
                    <div className="on-rent-data-row">
                      <span className="on-rent-data-label">{t('nextPickupLabel')}</span>
                      <span className="on-rent-data-value" style={{ color: 'rgb(var(--muted))' }}>
                        {formatDateShort(r.nextBookingPickupAt)}, {formatTime(r.nextBookingPickupAt)}
                      </span>
                    </div>
                  )}
                </div>

              </div>
            )
          })}
          {rows.length > ON_RENT_LIMIT && (
            <button
              type="button"
              data-testid="on-rent-show-all"
              onClick={() => setShowAll((v) => !v)}
              style={{ alignSelf: 'center', marginTop: 'var(--space-2)', padding: '6px 14px', fontSize: '13px', fontWeight: 500, color: 'rgb(var(--brand))', background: 'none', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', cursor: 'pointer' }}
            >
              {showAll ? t('showFewer') : t('showAll', { count: rows.length })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
