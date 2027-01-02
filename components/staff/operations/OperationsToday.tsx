import Link from 'next/link'
import { getTranslations } from 'next-intl/server'
import WhatsAppLink from '@/components/WhatsAppLink'
import { hint } from '@/lib/ui/hint'
import { whatsappLink } from '@/lib/customers/whatsapp'
import type { OpsPickup } from '@/lib/staff/operations/getOpsPickupsToday'
import type { OpsToday } from '@/lib/staff/operations/getOpsToday'

// Today list (usability audit, Kevin 2026-12-31): Operations opens on the jobs of the day in time
// order, each with one button straight into the job: handovers and returns open their checklist,
// a guest problem opens its booking. New requests and office jobs are one line each; tomorrow and on
// rent link down to their tiles. Cleaning and mechanical jobs (Kevin 2027-01-01): the person's own
// jobs due today are rows, and managers get one count line into the Jobs page, not a row per van.

type Row = {
  key: string
  at: string | null
  kind: 'handover' | 'return' | 'clean' | 'mech' | 'fix' | 'report'
  title: string
  sub: string
  href: string
  action: string
  urgent?: boolean
  wa?: string | null
}

// Cleaners and mechanics (manager false, Kevin 2027-01-01): no guest names, no guest problems (they
// open the booking, which they can't use), no office lines; their own jobs and van problems stay.
export default async function OperationsToday({
  locale, pickups, today, requests, officeJobs, tomorrow, onRent, companyTimezone, manager = true, handovers = true,
}: {
  manager?: boolean
  /** 246 "Can do handovers": without it no handover / return rows and no "tomorrow" link. */
  handovers?: boolean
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
  const th = await getTranslations({ locale, namespace: 'hints' })
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: companyTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: companyTimezone, day: 'numeric', month: 'short' }).format(new Date(iso))
  const base = `/${locale}/staff`
  const jobs = today.jobs
  const jobCount = jobs.manager ? jobs.cleaning + jobs.mechanical : 0
  const needYou = manager ? today.needYou.timeOff + today.needYou.problems : 0

  const rows: Row[] = !handovers ? [] : [
    ...pickups.filter((p) => p.handoverStatus !== 'completed').map((p): Row => ({
      key: `h-${p.id}`, at: p.pickupAt, kind: 'handover',
      title: [p.vehicleName, manager ? p.customerName : ''].filter(Boolean).join(' · '), sub: p.bookingNumber,
      href: p.checklistInstanceId ? `${base}/checklists/${p.checklistInstanceId}?from=booking` : `${base}/bookings/${p.id}`,
      action: p.handoverStatus === 'in_progress' ? t('continueHandover') : t('startHandover'),
    })),
    ...today.returns.map((r): Row => ({
      key: `r-${r.bookingId}`, at: r.returnAt, kind: 'return', urgent: r.overdue,
      title: [r.vehicleName, manager ? r.customerName : ''].filter(Boolean).join(' · '), sub: r.overdue ? t('overdue', { day: day(r.returnAt) }) : r.bookingNumber,
      href: r.checklistId ? `${base}/checklists/${r.checklistId}?from=booking` : `${base}/bookings/${r.bookingId}`,
      action: r.started ? t('continueReturn') : t('startReturn'),
    })),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))

  const after: Row[] = [
    ...jobs.mine.map((j): Row => ({
      key: `j-${j.checklistId}`, at: j.today ? j.plannedAt : null, kind: j.type === 'mechanical' ? 'mech' : 'clean', urgent: !j.today,
      title: j.vehicleName,
      sub: j.today ? (j.returnAt ? t('backSince', { day: day(j.returnAt) }) : '') : t('plannedDay', { day: day(j.plannedAt) }),
      href: `${base}/checklists/${j.checklistId}?from=today`,
      action: j.type === 'mechanical'
        ? (j.started ? t('continueMechanical') : t('startMechanical'))
        : (j.started ? t('continueCleaning') : t('startCleaning')),
    })),
    // 245: my own van problems, planned today or earlier and not fixed yet.
    ...today.problems.map((p): Row => ({
      key: `f-${p.id}`, at: p.today ? p.plannedAt : null, kind: 'fix', urgent: !p.today || p.blocking,
      title: p.vehicleName,
      sub: [p.title ?? '', p.blocking ? t('blocking') : '', p.today ? '' : t('plannedDay', { day: day(p.plannedAt) })].filter(Boolean).join(' · '),
      href: `${base}/vehicles/${p.vehicleId}#issues`,
      action: t('openProblem'),
    })),
    ...(manager ? today.reports : []).map((r): Row => ({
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
        <p data-testid="ops-today-empty" style={{ margin: 0, color: 'rgb(var(--muted))' }}>
          {t('empty')}
          {/* Staff step plans (2027-01-01): a worker with an empty day is pointed at the jobs they can take. */}
          {!manager && <> <Link href={`${base}/availability`} data-testid="ops-today-open-jobs" {...hint(th('opsOpenJobs'))} style={{ fontWeight: 600, color: 'rgb(var(--brand))' }}>{t('seeOpenJobs')} ›</Link></>}
        </p>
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
                <Link href={r.href} className="btn btn-primary" data-testid="ops-today-go" {...hint(th('opsGo'))} style={{ textDecoration: 'none', minHeight: 40 }}>{r.action}</Link>
              </div>
            </div>
          ))}
        </div>
      )}

      {(requests > 0 || officeJobs > 0 || jobCount > 0 || needYou > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
          {requests > 0 && (
            <Link href={`${base}/requests`} data-testid="ops-today-requests" {...hint(th('opsRequests'))} style={{ fontWeight: 600, color: 'rgb(var(--brand))' }}>
              {t('requests', { count: requests })} ›
            </Link>
          )}
          {jobCount > 0 && (
            <Link href={`${base}/availability?tab=team`} data-testid="ops-today-jobs" {...hint(th('opsTeamJobs'))} data-clean={jobs.cleaning} data-mech={jobs.mechanical}
              data-open={jobs.unassigned} data-urgent={jobs.urgent ? 'true' : 'false'}
              style={{ fontWeight: 600, color: jobs.urgent ? 'rgb(var(--danger))' : 'rgb(var(--brand))' }}>
              {[
                jobs.cleaning ? t('jobsClean', { count: jobs.cleaning }) : '',
                jobs.mechanical ? t('jobsMech', { count: jobs.mechanical }) : '',
                jobs.unassigned ? t('jobsOpen', { count: jobs.unassigned }) : '',
              ].filter(Boolean).join(' · ')} ›
            </Link>
          )}
          {needYou > 0 && (
            <Link href={today.needYou.problems ? `${base}/problems` : `${base}/team`} data-testid="ops-today-need-you" {...hint(th('opsNeedYou'))} data-time-off={today.needYou.timeOff} data-problems={today.needYou.problems}
              style={{ fontWeight: 600, color: today.needYou.problems ? 'rgb(var(--danger))' : 'rgb(var(--brand))' }}>
              {[
                today.needYou.timeOff ? t('needTimeOff', { count: today.needYou.timeOff }) : '',
                today.needYou.problems ? t('needProblems', { count: today.needYou.problems }) : '',
              ].filter(Boolean).join(' · ')} ›
            </Link>
          )}
          {officeJobs > 0 && (
            <a href="#ops-section-todo" data-testid="ops-today-office" {...hint(th('opsOffice'))} style={{ fontWeight: 600, color: 'rgb(var(--brand))' }}>
              {t('officeJobs', { count: officeJobs })} ›
            </a>
          )}
        </div>
      )}

      {/* A manager who also cleans or fixes vans (Kevin 2027-01-01): their own work in one line. */}
      {manager && today.mine && (
        <div data-testid="ops-today-mine" data-jobs={today.mine.jobs} data-problems={today.mine.problems} data-time-off={today.mine.timeOffPending}
          style={{ display: 'flex', gap: 'var(--space-2) var(--space-4)', flexWrap: 'wrap', alignItems: 'baseline', fontSize: '14px', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)' }}>
          <strong style={{ color: 'rgb(var(--text))' }}>{t('mineTitle')}</strong>
          <Link href={`${base}/availability?tab=mine`} data-testid="ops-today-mine-jobs" {...hint(th('opsMineJobs'))} style={{ color: 'rgb(var(--brand))', fontWeight: 600 }}>
            {t('mineJobs', { count: today.mine.jobs })} ›
          </Link>
          {today.mine.problems > 0 && (
            <Link href={`${base}/problems`} data-testid="ops-today-mine-problems" {...hint(th('opsMineProblems'))} style={{ color: 'rgb(var(--brand))', fontWeight: 600 }}>
              {t('mineProblems', { count: today.mine.problems })} ›
            </Link>
          )}
          <Link href={`${base}/time-off`} data-testid="ops-today-mine-time-off" {...hint(th('opsMineTimeOff'))} style={{ color: 'rgb(var(--brand))' }}>
            {today.mine.timeOffPending > 0 ? t('mineTimeOffPending', { count: today.mine.timeOffPending }) : t('mineTimeOff')} ›
          </Link>
          <Link href={`${base}/pay`} data-testid="ops-today-mine-pay" {...hint(th('opsMinePay'))} style={{ color: 'rgb(var(--brand))' }}>{t('minePay')} ›</Link>
        </div>
      )}

      <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: '14px' }}>
        {handovers && <a href="#ops-section-next-up" data-testid="ops-today-tomorrow" {...hint(th('opsTomorrow'))} style={{ color: 'rgb(var(--brand))' }}>{t('tomorrow', { count: tomorrow })} ›</a>}
        <a href="#ops-section-on-rent" data-testid="ops-today-on-rent" {...hint(th('opsOnRent'))} style={{ color: 'rgb(var(--brand))' }}>{t('onRent', { count: onRent })} ›</a>
        <a href="#ops-section-timeline" data-testid="ops-today-calendar" {...hint(th('opsCalendar'))} style={{ color: 'rgb(var(--brand))' }}>{t('calendar')} ›</a>
      </div>
    </section>
  )
}
