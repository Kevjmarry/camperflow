import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import OpsTileOrder from '@/components/staff/operations/OpsTileOrder'
import PageContainer from '@/components/PageContainer'
import OperationsInvoiceReminders from '@/components/staff/operations/OperationsInvoiceReminders'
import OperationsNextUp from '@/components/staff/operations/OperationsNextUp'
import OperationsOnRentNow from '@/components/staff/operations/OperationsOnRentNow'
import OperationsMissedHandovers from '@/components/staff/operations/OperationsMissedHandovers'
import OperationsTodo from '@/components/staff/operations/OperationsTodo'
import { getOpsTodo } from '@/lib/staff/operations/getOpsTodo'
import { getOpsMissedHandovers } from '@/lib/staff/operations/getOpsMissedHandovers'
import { getOpsPickupsToday } from '@/lib/staff/operations/getOpsPickupsToday'
import { getOpsUpcomingPickups } from '@/lib/staff/operations/getOpsUpcomingPickups'
import type { OpsUpcomingPickup } from '@/lib/staff/operations/getOpsUpcomingPickups'
import { getOpsUpcomingReturns, type OpsUpcomingReturn } from '@/lib/staff/operations/getOpsUpcomingReturns'
import { getOpsInvoiceReminders } from '@/lib/staff/operations/getOpsInvoiceReminders'
import { getOpsBlockedVehicles } from '@/lib/staff/operations/getOpsBlockedVehicles'
import { getOpsOnRentNow } from '@/lib/staff/operations/getOpsOnRentNow'
import { getOpsBookingTimeline } from '@/lib/staff/operations/getOpsBookingTimeline'
import OperationsTimelineClient from '@/components/staff/operations/OperationsTimelineClient'
import { getOpsWhatsAppTemplates } from '@/lib/staff/operations/getOpsWhatsAppTemplates'
import type { OpsWhatsAppTemplates } from '@/lib/staff/operations/getOpsWhatsAppTemplates'
import OperationsDemoControls from '@/components/staff/operations/OperationsDemoControls'
import { getDemoToday } from '@/lib/helpers/demoDate'
import SetupChecklist from '@/components/staff/operations/SetupChecklist'
import OperationsToday from '@/components/staff/operations/OperationsToday'
import CheckDates from '@/components/staff/booking/CheckDates'
import { getOpsToday } from '@/lib/staff/operations/getOpsToday'
import { getSetupGuide, type SetupGuide } from '@/lib/staff/getSetupProgress'
import { opsViewer } from '@/lib/staff/operations/opsLookups'

export const dynamic = 'force-dynamic'

const ALPINE_DEMO_COMPANY_ID = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2'


// ── StatusChip ────────────────────────────────────────────────────────────────

function StatusChip({ label, severity, href }: { label: string; severity: 'critical' | 'warning'; href?: string }) {
  const style: React.CSSProperties =
    severity === 'critical'
      ? {
          color: 'rgb(var(--danger))',
          background: 'rgb(var(--danger) / 0.15)',
          border: '1.5px solid rgb(var(--danger))',
        }
      : {
          color: 'rgb(var(--warning))',
          background: 'rgb(var(--warning) / 0.14)',
          border: '1px solid rgb(var(--warning) / 0.28)',
        }
  const inner = (
    <span
      style={{
        display: 'inline-flex',
        fontSize: '12px',
        fontWeight: 500,
        borderRadius: '4px',
        padding: '3px 8px',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...style,
      }}
    >
      {label}
    </span>
  )
  if (href) {
    return (
      <Link href={href} style={{ textDecoration: 'none' }}>
        {inner}
      </Link>
    )
  }
  return inner
}

// Cleaners and mechanics (Kevin 2027-01-01): no guest names, phones or e-mails anywhere on the page.
// The rows keep their booking number (the calendar falls back to it).
const GUEST_KEYS = new Set(['customerName', 'customerPhone', 'customerEmail', 'guestName', 'guestPhone', 'guestEmail'])
function hideGuests<T>(value: T): T {
  if (Array.isArray(value)) return value.map(hideGuests) as T
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = GUEST_KEYS.has(k) ? (typeof v === 'string' ? '' : null) : hideGuests(v)
    }
    return out as T
  }
  return value
}

// ─────────────────────────────────────────────────────────────────────────────

export default async function OperationsPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'staff.operations' })
  // Managers get the whole page; cleaners and mechanics a short one: no To do (money, contracts),
  // no guest reminders (they hold the guest's portal link), no Check dates (prices), no booking or
  // block buttons on the calendar, and no guest names or phones.
  const { manager } = await opsViewer()
  const none = async () => [] as never[]
  const loaders = [
    { name: 'getOpsPickupsToday',      fn: getOpsPickupsToday },
    { name: 'getOpsUpcomingPickups',   fn: getOpsUpcomingPickups },
    { name: 'getOpsUpcomingReturns',   fn: getOpsUpcomingReturns },
    { name: 'getOpsInvoiceReminders',  fn: manager ? getOpsInvoiceReminders : none },
    { name: 'getOpsBlockedVehicles',   fn: getOpsBlockedVehicles },
    { name: 'getOpsOnRentNow',         fn: getOpsOnRentNow },
    { name: 'getOpsBookingTimeline',   fn: getOpsBookingTimeline },
    { name: 'getOpsMissedHandovers',   fn: getOpsMissedHandovers },
    { name: 'getOpsTodo',              fn: manager ? getOpsTodo : none },
    { name: 'getOpsToday',             fn: getOpsToday },
  ] as const
  const [settled, whatsappTemplates, setupProgress] = await Promise.all([
    Promise.allSettled(loaders.map((l) => l.fn())),
    getOpsWhatsAppTemplates().catch((): OpsWhatsAppTemplates => ({ pre_arrival: null, return_prep: null, review_request: null, company_phone: '', map_link: '', google_review_url: null })),
    // Settings audit fix 8: the card shows the Setup guide's own list (same steps, same count).
    getSetupGuide(locale).catch((): SetupGuide | null => null),
  ])
  // Setup guide (154): a new company's managers land on the guide once, the first time they come here.
  if (setupProgress && !setupProgress.state.seen) redirect(`/${locale}/staff/setup`)
  // Re-throw if any loader failed so the page still errors visibly
  const firstFailure = settled.find((r) => r.status === 'rejected')
  if (firstFailure) throw (firstFailure as PromiseRejectedResult).reason

  const [
    pickups,
    upcomingPickups,
    upcomingReturnsResult,
    invoiceReminders,
    blockedVehicles,
    onRentNow,
    timelineData,
    missedHandovers,
    todoItems,
    todayJobs,
  ] = settled.map((r) => (manager ? (r as PromiseFulfilledResult<unknown>).value : hideGuests((r as PromiseFulfilledResult<unknown>).value))) as [
    Awaited<ReturnType<typeof getOpsPickupsToday>>,
    Awaited<ReturnType<typeof getOpsUpcomingPickups>>,
    Awaited<ReturnType<typeof getOpsUpcomingReturns>>,
    Awaited<ReturnType<typeof getOpsInvoiceReminders>>,
    Awaited<ReturnType<typeof getOpsBlockedVehicles>>,
    Awaited<ReturnType<typeof getOpsOnRentNow>>,
    Awaited<ReturnType<typeof getOpsBookingTimeline>>,
    Awaited<ReturnType<typeof getOpsMissedHandovers>>,
    Awaited<ReturnType<typeof getOpsTodo>>,
    Awaited<ReturnType<typeof getOpsToday>>,
  ]
  const upcomingReturns: OpsUpcomingReturn[] = upcomingReturnsResult.rows
  const returnsTimezone: string = upcomingReturnsResult.companyTimezone
  const isAlpineDemo = timelineData.companyId === ALPINE_DEMO_COMPANY_ID

  const truncate = (s: string, n = 22) => s.length > n ? s.slice(0, n - 1) + '…' : s

  // Build compact attention strip — deduped by vehicleId+bookingId, capped at 5
  // kind: expired / expiring compliance documents are counted into one chip per vehicle (density audit).
  type Chip = { label: string; severity: 'critical' | 'warning'; href?: string; kind?: 'expired' | 'expiring' }
  type AttentionItem = { key: string; line1: string; vehicleId?: string; chips: Chip[]; severity: 'block' | 'warn' }
  const attentionItems: AttentionItem[] = []
  const seenKeys = new Set<string>()
  // Track vehicle names already covered by a booking-based attention item so
  // the vehicle-based source below doesn't produce duplicates.
  const seenVehicleNames = new Set<string>()
  // blockedVehicles provides the full expanded compliance/issue chip sets;
  // booking loops must defer those chips to avoid single-name collapse.
  const blockedVehicleByName = new Map(blockedVehicles.map(v => [v.name, v]))

  const addItem = (dedupeKey: string, item: Omit<AttentionItem, 'key'>, prefixKey: string) => {
    if (seenKeys.has(dedupeKey)) return
    seenKeys.add(dedupeKey)
    attentionItems.push({ key: prefixKey, ...item })
  }

  // Today's pickups with a blocking risk signal
  for (const p of pickups) {
    if (!p.vehicleBlocked && !p.hasBlockingIssue && !p.hasExpiredCompliance && !p.hasOpenVehicleIssue) continue
    const chips: Chip[] = []
    if (p.vehicleBlocked) chips.push({ label: t('attentionChip.blocked'), severity: 'warning' })
    if (p.hasBlockingIssue) chips.push({
      label: t('attentionChip.checklistIssue'),
      severity: 'critical',
      href: p.checklistInstanceId ? `/${locale}/staff/checklists/${p.checklistInstanceId}?from=booking` : undefined,
    })
    if (p.hasExpiredCompliance && !blockedVehicleByName.has(p.vehicleName)) chips.push({
      label: p.expiredComplianceName ? `${t('attentionChip.expiredPrefix')} ${p.expiredComplianceName}` : t('attentionChip.expiredCompliance'),
      severity: 'critical',
      kind: 'expired',
      href: p.vehicleId ? `/${locale}/staff/vehicles/${p.vehicleId}#compliance` : undefined,
    })
    if (p.hasOpenVehicleIssue && !blockedVehicleByName.has(p.vehicleName)) chips.push({
      label: p.openVehicleIssueIsChecklistFlag
        ? (p.openVehicleIssueTitle ? `${t('attentionChip.checklistFlag')} · ${truncate(p.openVehicleIssueTitle, 18)}` : t('attentionChip.checklistFlag'))
        : t('attentionChip.vehicleIssue'),
      severity: 'warning',
      href: p.openVehicleIssueChecklistInstanceId
        ? `/${locale}/staff/checklists/${p.openVehicleIssueChecklistInstanceId}`
        : p.vehicleId ? `/${locale}/staff/vehicles/${p.vehicleId}#issues` : undefined,
    })
    seenVehicleNames.add(p.vehicleName)
    addItem(`booking-${p.id}`, {
      line1: p.vehicleName,
      vehicleId: p.vehicleId ?? undefined,
      chips,
      severity: (p.vehicleBlocked || p.hasBlockingIssue) ? 'block' : 'warn',
    }, `pickup-${p.id}`)
  }

  // Upcoming pickups within 5 calendar days with a blocking risk signal
  const fiveDaysCutoff = await getDemoToday(timelineData.companyId)
  fiveDaysCutoff.setDate(fiveDaysCutoff.getDate() + 5)
  fiveDaysCutoff.setHours(23, 59, 59, 999)
  for (const p of upcomingPickups) {
    if (!p.vehicleBlocked && !p.hasUrgentIssue && !p.hasAttentionIssue && !p.hasBlockingIssue && !p.hasExpiredCompliance && !p.hasOpenVehicleIssue) continue
    if (new Date(p.pickupAt) > fiveDaysCutoff) continue
    const chips: Chip[] = []
    if (p.vehicleBlocked) chips.push({ label: t('attentionChip.blocked'), severity: 'warning' })
    if (p.hasUrgentIssue) chips.push({ label: t('attentionChip.urgentIssue'), severity: 'critical' })
    if (p.hasAttentionIssue) chips.push({ label: t('attentionChip.attentionIssue'), severity: 'warning' })
    if (!p.hasUrgentIssue && !p.hasAttentionIssue && p.hasBlockingIssue) chips.push({ label: t('attentionChip.checklistIssue'), severity: 'critical' })
    if (p.hasExpiredCompliance && !blockedVehicleByName.has(p.vehicleName)) chips.push({
      label: p.expiredComplianceName ? `${t('attentionChip.expiredPrefix')} ${p.expiredComplianceName}` : t('attentionChip.expiredCompliance'),
      severity: 'critical',
      kind: 'expired',
      href: p.vehicleId ? `/${locale}/staff/vehicles/${p.vehicleId}#compliance` : undefined,
    })
    if (p.hasOpenVehicleIssue && !blockedVehicleByName.has(p.vehicleName)) chips.push({
      label: p.openVehicleIssueIsChecklistFlag
        ? (p.openVehicleIssueTitle ? `${t('attentionChip.checklistFlag')} · ${truncate(p.openVehicleIssueTitle, 18)}` : t('attentionChip.checklistFlag'))
        : t('attentionChip.vehicleIssue'),
      severity: 'warning',
      href: p.openVehicleIssueChecklistInstanceId
        ? `/${locale}/staff/checklists/${p.openVehicleIssueChecklistInstanceId}`
        : p.vehicleId ? `/${locale}/staff/vehicles/${p.vehicleId}#issues` : undefined,
    })
    seenVehicleNames.add(p.vehicleName)
    addItem(`booking-${p.id}`, {
      line1: p.vehicleName,
      vehicleId: p.vehicleId ?? undefined,
      chips,
      severity: (p.vehicleBlocked || p.hasUrgentIssue || p.hasBlockingIssue) ? 'block' : 'warn',
    }, `upcoming-${p.id}`)
  }

  // Vehicle-based attention items: vehicles with blocking signals but no
  // current booking-based entry (e.g. out-of-season fleet with expired compliance).
  for (const v of blockedVehicles) {
    if (!v.hasOperationalHold && !v.hasExpiredCompliance && !v.hasWarningCompliance && !v.hasOpenVehicleIssue) continue
    const complianceHref = `/${locale}/staff/vehicles/${v.id}#compliance`
    const issueHref = v.openVehicleIssueChecklistInstanceId
      ? `/${locale}/staff/checklists/${v.openVehicleIssueChecklistInstanceId}`
      : `/${locale}/staff/vehicles/${v.id}#issues`
    const signalChips: Chip[] = []
    for (const name of v.expiredComplianceNames) {
      signalChips.push({ label: `${t('attentionChip.expiredPrefix')} ${name}`, severity: 'critical', href: complianceHref, kind: 'expired' })
    }
    for (const name of v.warningComplianceNames) {
      signalChips.push({ label: `${t('attentionChip.expiringPrefix')} ${name}`, severity: 'warning', href: complianceHref, kind: 'expiring' })
    }
    for (const issue of v.openVehicleIssues) {
      signalChips.push({
        label: issue.isChecklistFlag
          ? (issue.title ? `${t('attentionChip.checklistFlag')} · ${truncate(issue.title, 18)}` : t('attentionChip.checklistFlag'))
          : t('attentionChip.vehicleIssue'),
        severity: issue.blocking ? 'critical' : 'warning',
        href: issueHref,
      })
    }
    if (seenVehicleNames.has(v.name)) {
      // Vehicle already has a booking item — augment it with the full signal chips
      const existing = attentionItems.find(item => item.line1 === v.name)
      if (existing) {
        existing.vehicleId = existing.vehicleId ?? v.id
        if (v.hasOperationalHold) existing.chips.unshift({ label: t('attentionChip.operationalHold'), severity: 'critical', href: `/${locale}/staff/vehicles/${v.id}` })
        existing.chips.push(...signalChips)
        if (v.hasOperationalHold || v.hasExpiredCompliance) existing.severity = 'block'
      }
      continue
    }
    const chips: Chip[] = []
    if (v.hasOperationalHold) chips.push({ label: t('attentionChip.operationalHold'), severity: 'critical', href: `/${locale}/staff/vehicles/${v.id}` })
    chips.push(...signalChips)
    addItem(`vehicle-${v.id}`, {
      line1: v.name,
      vehicleId: v.id,
      chips,
      severity: v.hasOperationalHold || v.hasExpiredCompliance ? 'block' : 'warn',
    }, `vehicle-${v.id}`)
  }

  // One row per vehicle: a vehicle with several bookings in the window used to get a row per
  // booking (the later ones empty). Merge them, drop duplicate chips and rows with nothing to say.
  const mergedItems: AttentionItem[] = []
  for (const item of attentionItems) {
    const same = mergedItems.find((m) => (item.vehicleId && m.vehicleId === item.vehicleId) || m.line1 === item.line1)
    if (!same) { mergedItems.push({ ...item, chips: [...item.chips] }); continue }
    same.vehicleId = same.vehicleId ?? item.vehicleId
    if (item.severity === 'block') same.severity = 'block'
    for (const c of item.chips) if (!same.chips.some((x) => x.label === c.label)) same.chips.push(c)
  }
  // Expired / expiring documents: one counted chip each (the full list unfolds below the row).
  const compact = (item: AttentionItem): Chip[] => {
    const expired = item.chips.filter((c) => c.kind === 'expired')
    const expiring = item.chips.filter((c) => c.kind === 'expiring')
    const docsHref = item.vehicleId ? `/${locale}/staff/vehicles/${item.vehicleId}#compliance` : undefined
    return [
      ...item.chips.filter((c) => !c.kind && c.severity === 'critical'),
      ...(expired.length ? [{ label: t('attentionChip.expiredCount', { n: expired.length }), severity: 'critical' as const, href: docsHref }] : []),
      ...item.chips.filter((c) => !c.kind && c.severity === 'warning'),
      ...(expiring.length ? [{ label: t('attentionChip.expiringCount', { n: expiring.length }), severity: 'warning' as const, href: docsHref }] : []),
    ]
  }
  const urgentItems = mergedItems
    .filter((item) => item.chips.length > 0)
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'block' ? -1 : 1))
    .slice(0, 5)
    .map((item) => ({ ...item, summary: compact(item), grouped: item.chips.some((c) => c.kind) }))

  // Build the Next pickup tile feed: today's active pickups first, then upcoming.
  // This ensures pickups that are happening now or are overdue stay visible.
  // Exclude bookings whose handover is already done — they belong in On Rent Now.
  const todayPickupsAsUpcoming: OpsUpcomingPickup[] = pickups.filter((p) => p.handoverStatus !== 'completed').map((p) => ({
    id: p.id,
    bookingNumber: p.bookingNumber,
    customerName: p.customerName,
    vehicleName: p.vehicleName,
    pickupAt: p.pickupAt,
    returnAt: null,
    nights: null,
    opsFlag: p.opsFlag,
    opsPriority: p.opsPriority,
    daysUntil: 0,
    nextAction: p.nextAction ?? null,
    hoursToPickup: p.hoursToPickup ?? null,
    vehicleBlocked: p.vehicleBlocked ?? false,
    hasBlockingIssue: p.hasBlockingIssue,
    hasAttentionIssue: false,
    hasUrgentIssue: p.hasBlockingIssue,
    hasExpiredCompliance: p.hasExpiredCompliance,
    hasOpenVehicleIssue: p.hasOpenVehicleIssue,
    vehicleStatus: p.vehicleStatus,
    vehicleId: p.vehicleId,
    openVehicleIssueChecklistInstanceId: p.openVehicleIssueChecklistInstanceId,
    guestCount: null,
    hasPets: false,
    hasAirportPickup: false,
    hasExtraDriver: false,
    handoverDone: p.handoverStatus === 'completed',
    prepDone: p.vehicleStatus === 'ready',
    expiredComplianceName: p.expiredComplianceName,
    openVehicleIssueTitle: p.openVehicleIssueTitle,
    openVehicleIssueIsChecklistFlag: p.openVehicleIssueIsChecklistFlag,
  }))
  const todayPickupIds = new Set(pickups.map((p) => p.id))
  const overdueUpcoming = upcomingPickups.filter((p) => !todayPickupIds.has(p.id) && p.daysUntil < 0)
  // Usability audit 2026-12-31: no full card for a pickup weeks away; the next two weeks only.
  const futureUpcoming = upcomingPickups.filter((p) => !todayPickupIds.has(p.id) && p.daysUntil >= 0 && p.daysUntil <= 14)
  const nextPickups = [
    ...overdueUpcoming,
    ...todayPickupsAsUpcoming,
    ...futureUpcoming,
  ].slice(0, 3)

  const demoBanner = isAlpineDemo ? (
    <div
      className="ops-demo-banner"
      style={{
        fontSize: '12px',
        fontWeight: 600,
        color: '#92400e',
        background: '#fef3c7',
        border: '1px solid #fcd34d',
        borderRadius: 'var(--radius)',
        padding: '8px 14px',
        textAlign: 'center',
        letterSpacing: '0.01em',
        marginBottom: 'var(--space-3)',
      }}
    >
      {t('demoMode.banner')}
    </div>
  ) : undefined

  return (
    <PageContainer
      maxWidth="1400px"
      topBanner={demoBanner}
      rightActions={isAlpineDemo ? <OperationsDemoControls /> : undefined}
    >
      {/*
        On mobile: ops-outer-card is a plain wrapper; ops-inner-card (surface page-surface)
        is the visible card starting at OperationsOnRentNow.
        On desktop (≥768px): ops-outer-card becomes the full card (matching surface + page-surface);
        ops-inner-card resets to transparent/no-border so all sections sit inside one unified card.
      */}
      <style>{`
        .ops-attention-details > summary::-webkit-details-marker { display: none; }
        .ops-attention-details[open] .ops-attention-caret { display: inline-block; transform: rotate(90deg); }
        @media (min-width: 768px) {
          /* Density audit: no big card around the section cards on desktop. */
          .ops-outer-card {
            padding: var(--space-2) 0;
          }
          /* The timeline leads on wide screens; on phones it stays last (unless the user arranged the tiles). */
          .ops-tiles > #ops-section-timeline {
            order: -1;
          }
          .ops-inner-card {
            background: transparent !important;
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            padding: 0 !important;
          }
        }
        @media (max-width: 767px) {
          .ops-inner-card > div > .surface {
            background: transparent !important;
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            padding: 0 !important;
          }
          .ops-attention-row {
            flex-direction: column;
            align-items: flex-start;
          }
          .ops-attention-chips {
            justify-content: flex-start !important;
            flex-shrink: 1;
            width: 100%;
          }
        }
      `}</style>
      <div className="ops-outer-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>

          {/* Header */}
          <div>
            <h1 style={{ fontSize: '28px', fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('pageTitle')}</h1>
            <p style={{ marginTop: 'var(--space-2)', color: 'rgb(var(--muted))', margin: '8px 0 0' }}>
              {t('pageSubtitle')}
            </p>
          </div>

          {/* Today list (usability audit, Kevin 2026-12-31): the day's jobs first, one tap into each. */}
          <OperationsToday
            manager={manager}
            locale={locale}
            pickups={pickups}
            today={todayJobs}
            requests={todoItems.find((i) => i.kind === 'requests')?.count ?? 0}
            officeJobs={todoItems.filter((i) => i.kind !== 'requests').length}
            tomorrow={upcomingPickups.filter((p) => p.daysUntil === 1).length + upcomingReturns.filter((r) => r.daysUntil === 1).length}
            onRent={onRentNow.length}
            companyTimezone={timelineData.companyTimezone}
          />

          {/* Usability PR 5: free vans and prices for any dates, one tap to book. */}
          {manager && timelineData.companyId && <CheckDates companyId={timelineData.companyId} locale={locale} />}

          {manager && setupProgress && <SetupChecklist guide={setupProgress} />}

          {/* Sections */}
          <div className="ops-sections" style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>

            {/* Mobile: this div IS the card. Desktop: transparent passthrough. */}
            <div className="surface page-surface ops-inner-card">
              <OpsTileOrder companyId={timelineData.companyId} tiles={[
                ...(manager ? [{ id: 'ops-section-todo', label: t('arrange.tiles.todo') }] : []),
                { id: 'ops-section-timeline', label: t('arrange.tiles.timeline') },
                { id: 'ops-section-missed-handovers', label: t('arrange.tiles.missed') },
                { id: 'ops-section-attention', label: t('arrange.tiles.attention') },
                { id: 'ops-section-next-up', label: t('arrange.tiles.nextUp') },
                ...(manager ? [{ id: 'ops-section-reminders', label: t('arrange.tiles.reminders') }] : []),
                { id: 'ops-section-on-rent', label: t('arrange.tiles.onRent') },
              ]}>
                {manager && (
                  <div id="ops-section-todo">
                    <OperationsTodo items={todoItems} />
                  </div>
                )}
                {missedHandovers.length > 0 && (
                  <div id="ops-section-missed-handovers">
                    <OperationsMissedHandovers rows={missedHandovers} companyTimezone={timelineData.companyTimezone} />
                  </div>
                )}
                {/* Attention needed strip */}
                {urgentItems.length > 0 && (
                  <div id="ops-section-attention" className="ops-section-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-3)' }}>
                      <span style={{ fontSize: '13px', fontWeight: 600, color: 'rgb(var(--danger))' }}>
                        {t('attentionNeeded')}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {urgentItems.map((item) => {
                        const name = item.vehicleId ? (
                          <Link href={`/${locale}/staff/vehicles/${item.vehicleId}`} style={{ fontSize: '13px', fontWeight: 500, color: 'rgb(var(--text))', textDecoration: 'none', overflowWrap: 'anywhere' }}>
                            {item.line1}
                          </Link>
                        ) : (
                          <span style={{ fontSize: '13px', fontWeight: 500, color: 'rgb(var(--text))', overflowWrap: 'anywhere' }}>{item.line1}</span>
                        )
                        const summary = (
                          <div className="ops-attention-chips" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', minWidth: 0 }}>
                            {item.summary.map((chip, i) => (
                              <StatusChip key={`${chip.label}-${i}`} label={chip.label} severity={chip.severity} href={chip.href} />
                            ))}
                          </div>
                        )
                        // Inside <summary> nothing may be a link (axe nested-interactive): plain name and
                        // plain tags there; the vehicle link and linked tags are in the unfolded list.
                        const plainName = <span style={{ fontSize: '13px', fontWeight: 500, color: 'rgb(var(--text))', overflowWrap: 'anywhere' }}>{item.line1}</span>
                        const plainSummary = (
                          <div className="ops-attention-chips" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', minWidth: 0 }}>
                            {item.summary.map((chip, i) => (
                              <StatusChip key={`${chip.label}-${i}`} label={chip.label} severity={chip.severity} />
                            ))}
                          </div>
                        )
                        const rowStyle: React.CSSProperties = {
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2) var(--space-4)', flexWrap: 'wrap',
                        }
                        return (
                          <div key={item.key} className="ops-attention-row" data-vehicle={item.vehicleId ?? ''} data-chips={item.chips.length}
                            style={{ padding: '6px var(--space-3)', background: 'rgb(var(--surface))', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', minWidth: 0 }}>
                            {item.grouped ? (
                              // The full list of documents unfolds under the row.
                              <details className="ops-attention-details">
                                <summary style={{ ...rowStyle, cursor: 'pointer', listStyle: 'none' }}>
                                  {plainName}
                                  <span style={{ display: 'flex', gap: '6px', alignItems: 'center', minWidth: 0 }}>
                                    {plainSummary}
                                    <span aria-hidden className="ops-attention-caret" style={{ fontSize: '12px', color: 'rgb(var(--muted))' }}>▸</span>
                                  </span>
                                </summary>
                                <div data-testid="ops-attention-all" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center', marginTop: '6px' }}>
                                  {item.vehicleId && <span style={{ flexBasis: '100%' }}>{name}</span>}
                                  {item.chips.map((chip, i) => (
                                    <StatusChip key={`${chip.label}-${i}`} label={chip.label} severity={chip.severity} href={chip.href} />
                                  ))}
                                </div>
                              </details>
                            ) : (
                              <div style={rowStyle}>{name}{summary}</div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
                <div id="ops-section-next-up">
                  <OperationsNextUp
                    pickups={nextPickups}
                    returns={upcomingReturns.slice(0, 3)}
                    companyTimezone={timelineData.companyTimezone}
                    preArrivalReminders={invoiceReminders.filter(r => r.type === 'pre_arrival')}
                    returnPrepReminders={invoiceReminders.filter(r => r.type === 'return_prep')}
                    whatsappTemplates={whatsappTemplates}
                    today={timelineData.today}
                  />
                </div>

                {manager && (
                  <div id="ops-section-reminders">
                    <OperationsInvoiceReminders reminders={invoiceReminders} whatsappTemplates={whatsappTemplates} />
                  </div>
                )}



                <div id="ops-section-on-rent">
                  <OperationsOnRentNow rows={onRentNow} companyTimezone={timelineData.companyTimezone} />
                </div>

                <div id="ops-section-timeline">
                  <OperationsTimelineClient
                    vehicles={timelineData.vehicles}
                    bookings={timelineData.bookings}
                    vehicleBlocks={timelineData.vehicleBlocks}
                    requests={manager ? timelineData.requests : []}
                    companyTimezone={timelineData.companyTimezone}
                    today={timelineData.today}
                    readOnly={!manager}
                  />
                </div>
              </OpsTileOrder>
            </div>

          </div>

        </div>
      </div>
    </PageContainer>
  )
}
