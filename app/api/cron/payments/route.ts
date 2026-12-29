/**
 * GET /api/cron/payments  (Vercel cron, every morning)
 *
 * Guest payments part 2 (migration 162): once a booking's balance window starts
 * (final_payment_due_days before pickup), the balance request (plus a transfer deposit) goes to
 * the guest automatically, if the company switched it on (payment_auto_balance).
 * If an earlier request is still unpaid, nothing goes out: the manager decides every time (they
 * get the balance_due and payment_overdue pushes and act on the booking). Nothing is ever
 * cancelled here. Bookings with no request yet are left to the manager too.
 *
 * Deposit by bank transfer (Kevin 2026-12-29): no longer in the balance e-mail. It is requested on its
 * own, automatically, first_due_days before it is due (deposit_due_days before pickup), under the same
 * switch, once something has been requested on the booking (autoDepositDecision).
 *
 * Uses the service-role key (approved by Kevin 2026-12-11 for this job): there is no signed-in
 * user. It writes only through payment_system_create / payment_system_mark (service role only),
 * and every read is scoped by the booking's company. Secured by CRON_SECRET like the other crons.
 * Demo companies (frozen demo date) are skipped so e2e data stays as the tests expect.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { withCronRun } from '@/lib/cron/recordRun'
import { emailPaymentRequest, loadPaymentContext, toPayment } from '@/lib/payments/server'
import { autoBalanceDecision, autoDepositDecision, nextPayments } from '@/lib/payments/terms'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_BOOKINGS_PER_RUN = 300
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function run(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim()
  const authHeader = (request.headers.get('authorization') ?? '').trim()
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sb = createServiceClient()
  const origin = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.camperflow.io').replace(/\/+$/, '')

  const { data: companies, error: cErr } = await sb.from('company_settings')
    .select('id, final_payment_due_days, deposit_due_days, payment_first_due_days, demo_frozen_date')
    .eq('payments_enabled', true).eq('payment_auto_balance', true).eq('payment_own_invoice', false)
  if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 })

  const result = { companies: 0, checked: 0, sent: 0, deposits: 0, manager: 0, failed: 0 }
  const now = Date.now()
  for (const c of companies ?? []) {
    const companyId = c.id as string
    if (!UUID_RE.test(companyId) || c.demo_frozen_date) continue
    result.companies++
    // The balance window, or the deposit's request day if that is earlier (further from pickup).
    const windowDays = Math.max(0, Number(c.final_payment_due_days ?? 30), Number(c.deposit_due_days ?? 7) + Number(c.payment_first_due_days ?? 3))
    // Confirmed bookings picking up within the window (a day of slack each side for time zones).
    const { data: bookings, error: bErr } = await sb.from('bookings')
      .select('id').eq('company_id', companyId).eq('status', 'confirmed')
      .gte('pickup_at', new Date(now - 86_400_000).toISOString())
      .lte('pickup_at', new Date(now + (windowDays + 1) * 86_400_000).toISOString())
      .order('pickup_at').limit(MAX_BOOKINGS_PER_RUN)
    if (bErr) { console.error('[cron/payments] bookings', companyId, bErr.message); result.failed++; continue }

    for (const b of bookings ?? []) {
      if (result.checked >= MAX_BOOKINGS_PER_RUN) break
      result.checked++
      try {
        const ctx = await loadPaymentContext(sb, b.id as string)
        if (!ctx || ctx.companyId !== companyId || !ctx.pickupDate) continue
        if (ctx.booking.free_stay) continue // free stay (migration 179): nothing to request
        const existing = ctx.payments.map((p) => ({ kind: p.kind, amount: p.amount, status: p.status }))
        const decision = autoBalanceDecision({ terms: ctx.terms, today: ctx.today, pickup: ctx.pickupDate, existing })
        if (decision === 'manager') result.manager++
        const balancePlan = decision === 'send'
          ? nextPayments({ terms: ctx.terms, total: ctx.total, today: ctx.today, pickup: ctx.pickupDate, existing, depositAmount: ctx.vanDeposit, stage: 'balance' })
          : []
        // The deposit on its own day (if that is the same morning as the balance, they share one e-mail).
        const depositPlan = !balancePlan.some((p) => p.kind === 'deposit')
          && autoDepositDecision({ terms: ctx.terms, today: ctx.today, pickup: ctx.pickupDate, existing, deposit: ctx.vanDeposit }) === 'send'
          ? nextPayments({ terms: ctx.terms, total: null, today: ctx.today, pickup: ctx.pickupDate, existing, depositAmount: ctx.vanDeposit, stage: 'balance' }).filter((p) => p.kind === 'deposit')
          : []
        const plan = [...balancePlan, ...depositPlan]
        if (!plan.length) continue
        let lastId: string | null = null
        for (const p of plan) {
          const { data, error } = await sb.rpc('payment_system_create', {
            p_company_id: companyId, p_booking_id: ctx.booking.id, p_kind: p.kind, p_amount: p.amount, p_due_date: p.dueDate, p_method: null,
          })
          if (error) throw new Error(error.message)
          lastId = toPayment(data as Record<string, unknown>).id
        }
        const fresh = await loadPaymentContext(sb, ctx.booking.id)
        const last = fresh?.payments.find((x) => x.id === lastId)
        if (fresh && last) await emailPaymentRequest(sb, fresh, last, origin, { system: true })
        if (balancePlan.length) result.sent++
        if (depositPlan.length) result.deposits++
      } catch (e) {
        result.failed++
        console.error('[cron/payments] booking', b.id, e instanceof Error ? e.message : e)
      }
    }
  }
  return NextResponse.json({ ok: true, ...result })
}

export const GET = withCronRun('payments', run)
