import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import WhatsAppLink from '@/components/WhatsAppLink'
import { whatsappLink } from '@/lib/customers/whatsapp'
import type { OpsPickup } from '@/lib/staff/operations/getOpsPickupsToday'
import type { OpsToday } from '@/lib/staff/operations/getOpsToday'

// Today list (usability audit, Kevin 2026-12-31): Operations opens on the jobs of the day in time
// order, each with one button straight into the job: handovers and returns open their checklist,
// cleaning opens the cleaning checklist, a guest problem opens its booking. New requests and office
// jobs are one line each; tomorrow and on rent link down to their tiles.

type Row = {
  key: string
  at: string | null
  kind: 'handover' | 'return' | 'clean' | 'report'
  title: string
  sub: string
  href: string
  action: string
  urgent?: boolean
  wa?: string | null
}

export default async function OperationsToday({
  locale, pickups, today, requests, officeJobs, tomorrow, onRent, companyTimezone,
}: {
  locale: string
  pickups: OpsPickup[]
  today: OpsToday
  requests: number
  officeJobs: number
  tomorrow: number
  onRent: number
  companyTimezone: string
}) {
  const t = await getTranslations({ locale, namespace: 'staff.operations.today' })
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: companyTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: companyTimezone, day: 'numeric', month: 'short' }).format(new Date(iso))
  const base = `/${locale}/staff`

  const rows: Row[] = [
    ...pickups.filter((p) => p.handoverStatus !== 'completed').map((p): Row => ({
      key: `h-${p.id}`, at: p.pickupAt, kind: 'handover',
      title: `${p.vehicleName} · ${p.customerName}`, sub: p.bookingNumber,
      href: p.checklistInstanceId ? `${base}/checklists/${p.checklistInstanceId}?from=booking` : `${base}/bookings/${p.id}`,
      action: p.handoverStatus === 'in_progress' ? t('continueHandover') : t('startHandover'),
    })),
    ...today.returns.map((r): Row => ({
      key: `r-${r.bookingId}`, at: r.returnAt, kind: 'return', urgent: r.overdue,
      title: `${r.vehicleName} · ${r.customerName}`, sub: r.overdue ? t('overdue', { day: day(r.returnAt) }) : r.bookingNumber,
      href: r.checklistId ? `${base}/checklists/${r.checklistId}?from=booking` : `${base}/bookings/${r.bookingId}`,
      action: t('startReturn'),
    })),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))

  const after: Row[] = [
    ...today.cleaning.map((c): Row => ({
      key: `c-${c.checklistId}`, at: c.people[0]?.plannedAt ?? null, kind: 'clean',
      title: c.vehicleName || (c.bookingNumber ?? ''),
      // 239: who does it (or nobody yet), after when the van came back.
      sub: [
        c.returnAt ? t('backSince', { day: day(c.returnAt) }) : (c.bookingNumber ?? ''),
        c.people.length ? c.people.map((p) => p.name).join(', ') : t('cleanNobody'),
        c.trainees ? t('cleanTrainees', { count: c.trainees }) : '',
      ].filter(Boolean).join(' · '),
      href: `${base}/checklists/${c.checklistId}?from=booking`,
      action: c.started ? t('continueCleaning') : t('startCleaning'),
    })),
    ...today.reports.map((r): Row => ({
      key: `g-${r.id}`, at: null, kind: 'report', urgent: r.needsHelp,
      title: `${t(`report.${r.kind}`)}${r.vehicleName ? ` · ${r.vehicleName}` : ''}`,
      sub: [r.customerName, r.needsHelp ? t('needsHelp') : null].filter(Boolean).join(' · '),
      href: `${base}/bookings/${r.bookingId}`,
      action: t('openReport'),
      wa: whatsappLink(r.customerPhone),
    })),
  ]

  const all = [...rows, ...after]
  const tag = (k: Row['kind']) => t(`kind.${k}`)

  return (
    <section id="ops-today" data-testid="ops-today" data-count={all.length} className="surface"
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <style>{`
        .ops-today-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) 0; border-top: 1px solid rgb(var(--border)); flex-wrap: wrap; }
        .ops-today-row:first-of-type { border-top: 0; }
        .ops-today-when { width: 56px; flex-shrink: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
        .ops-today-text { flex: 1 1 160px; min-width: 0; }
        .ops-today-act { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
        @media (max-width: 480px) { .ops-today-act { width: 100%; padding-left: calc(56px + var(--space-3)); } }
      `}</style>
      <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0, color: 'rgb(var(--text))' }}>{t('title')}</h2>

      {all.length === 0 ? (
        <p data-testid="ops-today-empty" style={{ margin: 0, color: 'rgb(var(--muted))' }}>{t('empty')}</p>
      ) : (
        <div>
          {all.map((r) => (
            <div key={r.key} className="ops-today-row" data-testid={`ops-today-${r.kind}`} data-at={r.at ?? ''} data-urgent={r.urgent ? 'true' : 'false'}>
              <span className="ops-today-when" style={{ color: r.urgent ? 'rgb(var(--danger))' : 'rgb(var(--text))' }}>
                {r.at ? time(r.at) : '—'}
              </span>
              <div className="ops-today-text">
                <div style={{ fontSize: '12px', fontWeight: 600, color: r.urgent ? 'rgb(var(--danger))' : 'rgb(var(--muted))' }}>{tag(r.kind)}</div>
                <div style={{ fontWeight: 500, color: 'rgb(var(--text))', overflowWrap: 'anywhere' }}>{r.title}</div>
                {r.sub && <div style={{ fontSize: '13px', color: r.urgent ? 'rgb(var(--danger))' : 'rgb(var(--muted))' }}>{r.sub}</div>}
              </div>
              <div className="ops-today-act">
                {r.wa && <WhatsAppLink href={r.wa} size="sm" testId="ops-today-whatsapp">WhatsApp</WhatsAppLink>}
                <Link href={r.href} className="btn btn-primary" data-testid="ops-today-go" style={{ textDecoration: 'none', minHeight: 40 }}>{r.action}</Link>
              </div>
            </div>
          ))}
        </div>
      )}

      {(requests > 0 || officeJobs > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
          {requests > 0 && (
            <Link href={`${base}/requests`} data-testid="ops-today-requests" style={{ fontWeight: 600, color: 'rgb(var(--brand))' }}>
              {t('requests', { count: requests })} ›
            </Link>
          )}
          {officeJobs > 0 && (
            <a href="#ops-section-todo" data-testid="ops-today-office" style={{ fontWeight: 600, color: 'rgb(var(--brand))' }}>
              {t('officeJobs', { count: officeJobs })} ›
            </a>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: '14px' }}>
        <a href="#ops-section-next-up" data-testid="ops-today-tomorrow" style={{ color: 'rgb(var(--brand))' }}>{t('tomorrow', { count: tomorrow })} ›</a>
        <a href="#ops-section-on-rent" data-testid="ops-today-on-rent" style={{ color: 'rgb(var(--brand))' }}>{t('onRent', { count: onRent })} ›</a>
        <a href="#ops-section-timeline" data-testid="ops-today-calendar" style={{ color: 'rgb(var(--brand))' }}>{t('calendar')} ›</a>
      </div>
    </section>
  )
}
