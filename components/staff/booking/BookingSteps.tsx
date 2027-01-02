'use client'

// Booking steps (Kevin 2026-12-28): one numbered bar at the top of the booking page, in the
// order staff work through a booking: confirmed → first payment → online check-in (optional)
// → balance → deposit → contract + handover → return. Each step reads its state from the data
// the page's own boxes use (booking_payments, booking_renters/booking_drivers, contracts,
// checklist instances); the bar only shows it and jumps to the box that does the work.
// Every query is scoped by company_id on top of RLS. No writes.

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { appNow } from '@/lib/time/appNow'
import { useCompanyAddon } from '@/components/staff/useCompanyAddon'
import { isHandoverStage } from '@/lib/checklists/handoverStage'
import { hint } from '@/lib/ui/hint'

type StepState = 'done' | 'todo' | 'skip'
type Pay = { kind: string; status: string; refund_status?: string | null; refunded_amount?: number | null; paid_amount?: number | null; paid_at: string | null; emailed_at: string | null; reminded_at: string | null; created_at: string }
type Renter = Record<string, string | boolean | null>
type Driver = { full_name: string; licence_number: string | null; licence_categories: string[] | null }
type Checklist = { id?: string; checklist_type: string; status: string }

export interface BookingStepsProps {
  bookingId: string
  companyId: string
  status: string
  pickupAt: string | null
  freeStay: boolean | null
  freeStayDeposit: boolean | null
  checklists: Checklist[]
  /** Bumped by the page when money or extras change, so the bar reads again. */
  reloadKey?: number
  onJump: (id: string) => void
  /** Ready for handover: the page then shows the checklists first. */
  onReady?: (ready: boolean) => void
  /** The stage the booking is in, once loaded: the page orders its sections by it (Kevin 2026-12-29). */
  onStage?: (stage: BookingStage) => void
  /** Usability PR 4 (Kevin 2026-12-31): the one next thing to do, for the big button under the bar. */
  onNext?: (next: NextStep | null) => void
}

/** The booking's one next step: a jump to a box on the page (target) or a link to a checklist (href). */
export interface NextStep {
  kind: 'approve' | 'request' | 'received' | 'handover' | 'contract' | 'return' | 'refund'
  label: string
  target?: string
  href?: string
}

/** money: payments still to take · handover: contract, renter check and handover checklist · return: return and close-out. */
export type BookingStage = 'money' | 'handover' | 'return'

interface Step {
  key: 'confirmed' | 'first' | 'checkin' | 'balance' | 'deposit' | 'handover' | 'return' | 'depositBack' | 'cancelled' | 'refundGuest'
  state: StepState
  text: string
  extra?: React.ReactNode
  action?: { label: string; target: string }
  action2?: { label: string; target: string }
}

const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function BookingSteps(p: BookingStepsProps) {
  const t = useTranslations('bookingSteps')
  const th = useTranslations('hints')
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const contractsOn = useCompanyAddon('digital_contracts')
  const [loaded, setLoaded] = useState(false)
  const [paymentsOn, setPaymentsOn] = useState(false)
  const [pays, setPays] = useState<Pay[]>([])
  const [renter, setRenter] = useState<Renter | null>(null)
  const [drivers, setDrivers] = useState<Driver[]>([])
  const [signedAt, setSignedAt] = useState<string | null>(null)
  const [picked, setPicked] = useState<Step['key'] | null>(null)
  // "Give back now" on the finished return checklist: the deposit went back by hand (no refund row).
  const [gaveBackAtReturn, setGaveBackAtReturn] = useState(false)

  useEffect(() => {
    let off = false
    Promise.all([
      supabase.from('company_settings').select('payments_enabled').eq('id', p.companyId).maybeSingle(),
      supabase.from('booking_payments').select('kind, status, refund_status, refunded_amount, paid_amount, paid_at, emailed_at, reminded_at, created_at')
        .eq('booking_id', p.bookingId).eq('company_id', p.companyId).order('created_at'),
      supabase.from('booking_renters').select('renter_type, full_name, company_name, street, postal_code, city, country, date_of_birth, id_document_number, phone, email, submitted_at, verified_at')
        .eq('booking_id', p.bookingId).eq('company_id', p.companyId).maybeSingle(),
      supabase.from('booking_drivers').select('full_name, licence_number, licence_categories')
        .eq('booking_id', p.bookingId).eq('company_id', p.companyId).order('position'),
      supabase.from('contracts').select('status, signed_at')
        .eq('booking_id', p.bookingId).eq('company_id', p.companyId).eq('status', 'signed').limit(1),
      supabase.from('checklist_instances').select('id')
        .eq('booking_id', p.bookingId).eq('company_id', p.companyId).eq('checklist_type', 'return')
        .eq('status', 'completed').eq('return_deposit_status', 'returned').limit(1),
    ]).then(([s, pay, r, d, c, g]) => {
      if (off) return
      setPaymentsOn((s.data as { payments_enabled?: boolean } | null)?.payments_enabled === true)
      setPays(((pay.data ?? []) as Pay[]).filter((x) => x.status !== 'cancelled'))
      setRenter((r.data ?? null) as Renter | null)
      setDrivers((d.data ?? []) as Driver[])
      setSignedAt(((c.data ?? [])[0] as { signed_at?: string | null } | undefined)?.signed_at ?? null)
      setGaveBackAtReturn((g.data ?? []).length > 0)
      setLoaded(true)
    })
    return () => { off = true }
  }, [supabase, p.bookingId, p.companyId, p.reloadKey])

  const day = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString(lang, { day: 'numeric', month: 'short' }) : ''
  const handover = p.checklists.filter((c) => isHandoverStage(c.checklist_type as never))
  const handoverDone = handover.some((c) => c.status === 'completed')
  const handoverStarted = handover.some((c) => c.status === 'in_progress' || c.status === 'completed')
  const returnDone = p.status === 'completed' || p.checklists.some((c) => c.checklist_type === 'return' && c.status === 'completed')

  // A payment step from its requests: paid / requested (with e-mail and reminder dates) / none.
  const payStep = (rows: Pay[], none: string): Pick<Step, 'state' | 'text'> => {
    if (rows.length === 0) return { state: 'todo', text: none }
    if (rows.every((r) => r.status === 'paid')) {
      const last = rows.map((r) => r.paid_at).filter(Boolean).sort().pop() ?? null
      return { state: 'done', text: last ? t('paidOn', { date: day(last) }) : t('paid') }
    }
    const r = rows.find((x) => x.status !== 'paid')!
    // Requests sent in one e-mail: only the last one carries the e-mail time (as in the payments box).
    const emailedAt = r.emailed_at ?? pays.find((o) => o.emailed_at && Math.abs(Date.parse(o.emailed_at) - Date.parse(r.created_at)) < 120_000)?.emailed_at ?? null
    const parts = [emailedAt ? t('requestedOn', { date: day(emailedAt) }) : t('requestedNotEmailed'),
      r.status === 'partly_paid' ? t('partlyPaid') : t('notPaid')]
    if (r.reminded_at) parts.push(t('remindedOn', { date: day(r.reminded_at) }))
    return { state: 'todo', text: parts.join(' · ') }
  }

  const steps: Step[] = []
  const confirmed = ['confirmed', 'on_rent', 'completed'].includes(p.status)
  steps.push({ key: 'confirmed', state: confirmed ? 'done' : 'todo', text: confirmed ? t('confirmed.done') : t('confirmed.todo'),
    action: confirmed ? undefined : { label: t('confirmed.action'), target: 'booking-edit' } })

  const toMoney = { label: t('toPayments'), target: 'booking-money' }
  const paidInFull = pays.some((r) => r.kind === 'full')
  if (paymentsOn) {
    steps.push({ key: 'first', ...payStep(pays.filter((r) => ['first', 'full', 'custom'].includes(r.kind)), t('notRequested')), action: toMoney })
  } else {
    steps.push({ key: 'first', state: 'skip', text: t('paymentsOff'), action: toMoney })
  }

  if (contractsOn) {
    const sent = renter?.submitted_at as string | null | undefined
    const verified = renter?.verified_at as string | null | undefined
    steps.push({
      key: 'checkin',
      state: sent || verified ? 'done' : 'skip',
      text: verified ? t('checkin.verified', { date: day(verified) }) : sent ? t('checkin.sent', { date: day(sent) }) : t('checkin.notSent'),
      extra: sent || verified ? <CheckinSummary renter={renter!} drivers={drivers} /> : undefined,
      action: { label: sent ? t('checkin.open') : t('checkin.sendLink'), target: 'booking-renter' },
    })
  }

  if (!paymentsOn) {
    steps.push({ key: 'balance', state: 'skip', text: t('paymentsOff'), action: toMoney })
  } else if (paidInFull) {
    steps.push({ key: 'balance', state: 'skip', text: t('balanceNotNeeded') })
  } else {
    steps.push({ key: 'balance', ...payStep(pays.filter((r) => r.kind === 'balance'), t('notRequested')), action: toMoney })
  }

  const deposits = pays.filter((r) => r.kind === 'deposit')
  if (p.freeStay && !p.freeStayDeposit) {
    steps.push({ key: 'deposit', state: 'skip', text: t('deposit.none') })
  } else if (paymentsOn && deposits.length) {
    steps.push({ key: 'deposit', ...payStep(deposits, t('notRequested')), action: toMoney })
  } else {
    steps.push({ key: 'deposit', state: handoverDone ? 'done' : 'skip', text: t('deposit.atHandover') })
  }

  const contractPart = contractsOn ? (signedAt ? t('handover.contractSigned', { date: day(signedAt) }) : t('handover.contractNot')) : null
  const checklistPart = handoverDone ? t('handover.checklistDone') : handoverStarted ? t('handover.checklistStarted') : t('handover.checklistNot')
  steps.push({
    key: 'handover',
    state: handoverDone && (!contractsOn || !!signedAt) ? 'done' : 'todo',
    text: [contractPart, checklistPart].filter(Boolean).join(' · '),
    action: { label: t('handover.openChecklist'), target: 'booking-checklists' },
    action2: contractsOn ? { label: t('handover.openContract'), target: 'booking-contract' } : undefined,
  })
  steps.push({ key: 'return', state: returnDone ? 'done' : 'todo', text: returnDone ? t('return.done') : t('return.todo'),
    action: returnDone ? undefined : { label: t('handover.openChecklist'), target: 'booking-checklists' } })

  // Staff step plans (Kevin 2027-01-01): a booking is not finished while the guest's deposit is still
  // held. Only for deposits taken through Payments (managers see them); none paid: no step.
  const paidDeposits = deposits.filter((r) => r.status === 'paid' || r.status === 'partly_paid')
  if (paymentsOn && paidDeposits.length) {
    const back = gaveBackAtReturn || paidDeposits.every((r) => r.refund_status === 'refunded')
    steps.push({ key: 'depositBack', state: back ? 'done' : 'todo',
      // 249: a deposit closed with "Keep the whole deposit" (refunded 0) was kept, not given back.
      text: back ? t(!gaveBackAtReturn && paidDeposits.every((r) => r.refund_status === 'refunded' && Number(r.refunded_amount) === 0 && r.refunded_amount != null) ? 'depositBack.kept' : 'depositBack.done') : returnDone ? t('depositBack.todo') : t('depositBack.later'), action: toMoney })
  }

  // Staff step plans (Kevin 2027-01-01): a cancelled booking keeps a short bar of its own, so it is
  // clear whether the guest's money still has to go back. Refunds are recorded in Payments.
  if (p.status === 'cancelled') {
    const paid = pays.filter((r) => r.kind !== 'voucher' && Number(r.paid_amount ?? 0) > 0)
    // Money may rightly be kept under the cancellation terms, so only money a manager marked
    // "to refund" is an open step; paid money with no decision yet is shown, not chased.
    const due = paid.some((r) => r.refund_status === 'to_refund')
    const refunded = !due && paid.some((r) => r.refund_status === 'refunded')
    steps.length = 0
    steps.push({ key: 'cancelled', state: 'done', text: t('cancelled.done') })
    steps.push({ key: 'refundGuest', state: due ? 'todo' : refunded ? 'done' : 'skip',
      text: !paid.length ? t('refundGuest.none') : due ? t('refundGuest.todo') : refunded ? t('refundGuest.done') : t('refundGuest.open'),
      action: paid.length ? toMoney : undefined })
  }

  // The step to do next: the first one still open. Optional or "not needed" steps never block.
  const current = steps.find((s) => s.state === 'todo')?.key ?? null
  const moneyDone = steps.filter((s) => ['first', 'balance', 'deposit'].includes(s.key)).every((s) => s.state !== 'todo')
  const hoursToPickup = p.pickupAt ? (new Date(p.pickupAt).getTime() - appNow().getTime()) / 3_600_000 : Infinity
  const ready = !loaded || moneyDone || handoverStarted || hoursToPickup <= 24 || p.status === 'on_rent' || p.status === 'completed'

  const { onReady, onStage } = p
  useEffect(() => { onReady?.(ready) }, [ready, onReady])
  const stage: BookingStage | null = !loaded ? null : (current === 'return' || current === 'depositBack' || current === null) ? 'return' : ready ? 'handover' : 'money'
  useEffect(() => { if (stage) onStage?.(stage) }, [stage, onStage])

  // Usability PR 4: the step to do next as one big button. A started or waiting checklist opens
  // straight away; without one the button jumps to the checklists box.
  const checklistHref = (list: Checklist[]) => {
    const c = list.find((x) => x.status !== 'completed' && x.id) ?? null
    return c?.id ? `/${lang}/staff/checklists/${c.id}?from=booking` : undefined
  }
  const payNext = (rows: Pay[]): NextStep => rows.some((r) => r.status !== 'paid')
    ? { kind: 'received', label: t('nextAction.received'), target: 'booking-payments' }
    : { kind: 'request', label: t('nextAction.request'), target: 'booking-payments' }
  const next: NextStep | null = !loaded || p.status === 'blocked' ? null
    : p.status === 'cancelled' ? (current === 'refundGuest' ? { kind: 'refund', label: t('nextAction.refundGuest'), target: 'booking-payments' } : null)
    : current === 'confirmed' ? { kind: 'approve', label: t('nextAction.approve'), target: 'booking-edit' }
      : current === 'first' ? payNext(pays.filter((r) => ['first', 'full', 'custom'].includes(r.kind)))
        : current === 'balance' ? payNext(pays.filter((r) => r.kind === 'balance'))
          : current === 'deposit' ? payNext(deposits)
            : current === 'handover'
              ? (!handoverDone
                  ? { kind: 'handover', label: t(handoverStarted ? 'nextAction.continueHandover' : 'nextAction.handover'), href: checklistHref(handover), target: 'booking-checklists' }
                  : { kind: 'contract', label: t('nextAction.contract'), target: 'booking-contract' })
              : current === 'return'
                ? (() => {
                    const ret = p.checklists.filter((c) => c.checklist_type === 'return')
                    const started = ret.some((c) => c.status === 'in_progress')
                    return { kind: 'return', label: t(started ? 'nextAction.continueReturn' : 'nextAction.return'), href: checklistHref(ret), target: 'booking-checklists' } as NextStep
                  })()
                : current === 'depositBack' ? { kind: 'refund', label: t('nextAction.refund'), target: 'booking-payments' }
                  : null
  const { onNext } = p
  const nextKey = next ? `${next.kind}|${next.label}|${next.href ?? ''}|${next.target ?? ''}` : ''
  useEffect(() => { onNext?.(next) },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nextKey stands for next (a new object each render)
    [nextKey, onNext])

  if (p.status === 'blocked') return null
  const shown = steps.find((s) => s.key === (picked ?? current)) ?? null

  return (
    <section className="surface" data-testid="booking-steps" data-loaded={loaded ? 'true' : 'false'} data-current={current ?? 'none'} data-ready={ready ? 'true' : 'false'} data-stage={stage ?? ''}
      aria-label={t('title')} style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'rgb(var(--muted))', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('title')}</h2>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        {steps.map((s, i) => {
          const isCurrent = s.key === current
          const isShown = s.key === shown?.key
          const color = s.state === 'done' ? 'var(--success)' : isCurrent ? 'var(--primary)' : 'var(--muted)'
          return (
            <li key={s.key}>
              <button type="button" data-testid={`step-${s.key}`} data-state={s.state} data-current={isCurrent ? 'true' : undefined} {...hint(th('bkStepShow'))}
                aria-pressed={isShown} onClick={() => setPicked(s.key)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 999, cursor: 'pointer', fontSize: 13,
                  border: `1px solid rgb(${color} / ${isShown ? 0.9 : 0.4})`, background: isShown ? `rgb(${color} / 0.12)` : 'transparent',
                  color: 'rgb(var(--text))', fontWeight: isCurrent ? 600 : 400 }}>
                <span aria-hidden style={{ width: 20, height: 20, borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11,
                  background: s.state === 'done' ? 'rgb(var(--success))' : 'transparent', color: s.state === 'done' ? '#fff' : `rgb(${color})`,
                  border: s.state === 'done' ? 'none' : `1px solid rgb(${color})` }}>{s.state === 'done' ? '✓' : i + 1}</span>
                {t(`${s.key}.name`)}
                {s.key === 'checkin' && <span style={{ ...muted, fontSize: 11 }}>({t('optional')})</span>}
              </button>
            </li>
          )
        })}
      </ol>
      {shown && (
        <div data-testid="step-detail" data-step={shown.key} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', paddingTop: 'var(--space-2)', borderTop: '1px solid rgb(var(--border) / 0.5)' }}>
          <p style={{ margin: 0, fontSize: 14 }}>
            <strong>{t(`${shown.key}.name`)}</strong>{shown.key === current ? <> · <span data-testid="step-next" style={{ color: 'rgb(var(--primary))' }}>{t('next')}</span></> : null}
          </p>
          <p data-testid="step-text" style={{ margin: 0, fontSize: 14 }}>{shown.text}</p>
          {shown.extra}
          {(shown.action || shown.action2) && (
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {shown.action && <button type="button" className="btn btn-secondary" data-testid="step-action" {...hint(th('bkStepJump'))} style={{ fontSize: 14 }}
                onClick={() => p.onJump(shown.action!.target)}>{shown.action.label} ↓</button>}
              {shown.action2 && <button type="button" className="btn btn-secondary" data-testid="step-action-2" {...hint(th('bkStepJump'))} style={{ fontSize: 14 }}
                onClick={() => p.onJump(shown.action2!.target)}>{shown.action2.label} ↓</button>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** What the guest entered in the online check-in, in a few lines. */
function CheckinSummary({ renter, drivers }: { renter: Renter; drivers: Driver[] }) {
  const t = useTranslations('bookingSteps.checkin')
  const s = (k: string) => (typeof renter[k] === 'string' && (renter[k] as string).trim()) || null
  const address = [s('street'), [s('postal_code'), s('city')].filter(Boolean).join(' '), s('country')].filter(Boolean).join(', ')
  const rows: [string, string | null][] = [
    [t('renter'), renter.renter_type === 'company' ? [s('company_name'), s('full_name')].filter(Boolean).join(' · ') : s('full_name')],
    [t('address'), address || null],
    [t('born'), s('date_of_birth')],
    [t('idNumber'), s('id_document_number')],
    [t('contact'), [s('phone'), s('email')].filter(Boolean).join(' · ') || null],
  ]
  return (
    <dl data-testid="checkin-summary" style={{ margin: 0, display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px var(--space-3)', fontSize: 13 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt style={{ color: 'rgb(var(--muted))' }}>{k}</dt>
          <dd style={{ margin: 0 }}>{v ?? <span style={{ color: 'rgb(var(--warning))' }}>{t('missing')}</span>}</dd>
        </div>
      ))}
      <div style={{ display: 'contents' }}>
        <dt style={{ color: 'rgb(var(--muted))' }}>{t('drivers')}</dt>
        <dd data-testid="checkin-summary-drivers" style={{ margin: 0 }}>
          {drivers.length === 0 ? <span style={{ color: 'rgb(var(--warning))' }}>{t('missing')}</span>
            : drivers.map((d) => [d.full_name, d.licence_number ? t('licence', { number: d.licence_number }) : t('noLicence'),
              d.licence_categories?.length ? d.licence_categories.join(', ') : null].filter(Boolean).join(' · ')).join(' | ')}
        </dd>
      </div>
    </dl>
  )
}
