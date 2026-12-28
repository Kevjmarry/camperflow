import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createServiceClient } from '@/lib/supabase/server'
import { emailReceived, loadPaymentContext, requestNext } from '@/lib/payments/server'
import { emailVoucher, emailVoucherInvoiceTask, loadVoucherCompany, toVoucher } from '@/lib/vouchers/server'
import { loadGuestMessageSetting } from '@/lib/guestMessages/settings'
import { sendAnswerEmail } from '@/lib/booking/answerEmail'
import { requestFollowUp } from '@/lib/booking/requestFollowUp'

// Guest payments part 3 (migration 162): Stripe Connect events from the companies' own accounts.
//   checkout.session.completed / .async_payment_succeeded → the payment is received (card);
//     a gift voucher paid by card (184) becomes valid and its PDF goes out as after "Mark paid";
//     an instant booking's deposit (189) books the request (confirm_instant_request, total from
//     the session the server made) and the guest gets the confirmation as after Approve
//   charge.refunded → a card-paid deposit is marked refunded, with the amount refunded (191: partial refunds)
//   account.updated → the company's connect status (active once it can take payments)
// Uses the service-role key (approved with "Full Stripe now"): Stripe calls without a user. Every
// write is checked against the company that owns the Stripe account the event came from, and goes
// through payment_system_mark (service role only). Signed with STRIPE_CONNECT_WEBHOOK_SECRET.

type Service = ReturnType<typeof createServiceClient>
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function companyFor(sb: Service, account: string | undefined) {
  if (!account) return null
  const { data } = await sb.from('companies').select('id, stripe_connect_status').eq('stripe_connect_account_id', account).maybeSingle()
  return data as { id: string; stripe_connect_status: string } | null
}

async function paymentOf(sb: Service, companyId: string, paymentId: string) {
  if (!UUID_RE.test(paymentId)) return null
  const { data } = await sb.from('booking_payments').select('id, booking_id, company_id').eq('id', paymentId).eq('company_id', companyId).maybeSingle()
  return data as { id: string; booking_id: string; company_id: string } | null
}

export async function POST(request: NextRequest) {
  const key = process.env.STRIPE_SECRET_KEY
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET
  if (!key || !secret) return NextResponse.json({ error: 'not_configured' }, { status: 503 })
  const signature = request.headers.get('stripe-signature')
  if (!signature) return NextResponse.json({ error: 'no_signature' }, { status: 400 })
  const stripe = new Stripe(key)
  const body = await request.text()
  let event: Stripe.Event
  try { event = stripe.webhooks.constructEvent(body, signature, secret) }
  catch { return NextResponse.json({ error: 'bad_signature' }, { status: 400 }) }

  const sb = createServiceClient()
  const company = await companyFor(sb, event.account)
  if (!company) return NextResponse.json({ received: true, ignored: 'unknown_account' })

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const s = event.data.object as Stripe.Checkout.Session
      if (s.payment_status !== 'paid') return NextResponse.json({ received: true, pending: true })
      const instantId = String(s.metadata?.camperflow_instant_request_id ?? '')
      if (instantId) {
        if (!UUID_RE.test(instantId)) return NextResponse.json({ received: true, ignored: 'unknown_request' })
        const origin = (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, '')
        const ref = typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? s.id
        const { data, error } = await sb.rpc('confirm_instant_request', {
          p_request_id: instantId, p_company_id: company.id, p_total: Number(s.metadata?.camperflow_total ?? 0),
          p_paid: Math.round(Number(s.amount_total ?? 0)) / 100, p_currency: String(s.currency ?? ''), p_ref: ref,
        })
        if (error) {
          // Not this company's request, or a bad total: nothing to retry. The money stays in Stripe.
          if (/not_found|invalid_input/.test(error.message)) {
            console.error('[webhooks/stripe-connect] instant request not booked', instantId, error.message)
            return NextResponse.json({ received: true, ignored: 'instant_not_booked' })
          }
          throw new Error(error.message)
        }
        const res = data as { ok: boolean; repeat?: boolean; error?: string; booking_id?: string; booking_number?: string; payment_id?: string }
        // Dates taken meanwhile, request no longer open, wrong currency or a blocked client: the
        // payment is kept on the request with the issue, shown on the Requests page (refund in Stripe).
        if (!res.ok) return NextResponse.json({ received: true, issue: res.error ?? 'failed' })
        if (res.repeat || !res.booking_id) return NextResponse.json({ received: true, repeat: true })
        await requestFollowUp(sb, instantId, company.id, res.booking_id)
        await sendAnswerEmail(sb, instantId, 'confirmed', res.booking_number, { origin, bookingId: res.booking_id })
        const ctx = await loadPaymentContext(sb, res.booking_id)
        const p = ctx?.payments.find((x) => x.id === res.payment_id)
        if (ctx && p) await emailReceived(ctx, p, Math.round(Number(s.amount_total ?? 0)) / 100, origin, sb)
        // The rest by the company's terms (the balance now for a late booking, the security deposit).
        try {
          const next = await requestNext(sb, res.booking_id, 'approval', origin, { system: true })
          if (!next.ok) console.error('[webhooks/stripe-connect] instant next payment failed', next.error)
        } catch (e) { console.error('[webhooks/stripe-connect] instant next payment failed', e) }
        return NextResponse.json({ received: true })
      }
      const voucherId = String(s.metadata?.camperflow_voucher_id ?? '')
      if (voucherId) {
        if (!UUID_RE.test(voucherId)) return NextResponse.json({ received: true, ignored: 'unknown_voucher' })
        const ref = typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? s.id
        const { data, error } = await sb.rpc('voucher_system_card_paid', {
          p_voucher_id: voucherId, p_company_id: company.id, p_amount: Math.round(Number(s.amount_total ?? 0)) / 100,
          p_currency: String(s.currency ?? ''), p_ref: ref,
        })
        if (error) {
          // Not this company's voucher, cancelled meanwhile or a wrong amount: nothing to retry.
          if (/not_found|not_pending|amount_mismatch/.test(error.message)) {
            console.error('[webhooks/stripe-connect] voucher not marked', voucherId, error.message)
            return NextResponse.json({ received: true, ignored: 'voucher_not_marked' })
          }
          throw new Error(error.message)
        }
        const res = data as { voucher: Record<string, unknown>; changed: boolean }
        if (res.changed) {
          const v = toVoucher(res.voucher)
          const co = await loadVoucherCompany(sb, company.id)
          const gm = await loadGuestMessageSetting(sb, company.id, 'voucher_sent', v.locale) // Guest messages (203)
          if (v.delivery === 'email' && gm.autoSend && await emailVoucher(v, co, { subject: gm.subject, body: gm.body, text: gm.text })) {
            await sb.rpc('voucher_system_emailed', { p_voucher_id: v.id, p_company_id: company.id })
          }
          await emailVoucherInvoiceTask(v, co, (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, ''))
        }
        return NextResponse.json({ received: true })
      }
      const pay = await paymentOf(sb, company.id, String(s.metadata?.camperflow_payment_id ?? ''))
      if (!pay) return NextResponse.json({ received: true, ignored: 'unknown_payment' })
      const amount = Math.round(Number(s.amount_total ?? 0)) / 100
      const ref = typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id ?? s.id
      const { data: before } = await sb.from('booking_payments').select('status, stripe_payment_ref').eq('id', pay.id).maybeSingle()
      const { data, error } = await sb.rpc('payment_system_mark', { p_payment_id: pay.id, p_action: 'card_paid', p_amount: amount, p_ref: ref })
      if (error) throw new Error(error.message)
      const alreadyDone = before?.status === 'paid' || before?.stripe_payment_ref === ref
      if (!alreadyDone && data) {
        const ctx = await loadPaymentContext(sb, pay.booking_id)
        const p = ctx?.payments.find((x) => x.id === pay.id)
        if (ctx && p) await emailReceived(ctx, p, amount, (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, ''), sb)
      }
    } else if (event.type === 'charge.refunded') {
      const ch = event.data.object as Stripe.Charge
      const ref = typeof ch.payment_intent === 'string' ? ch.payment_intent : ch.payment_intent?.id
      if (ref) {
        const { data: p } = await sb.from('booking_payments').select('id').eq('company_id', company.id).eq('stripe_payment_ref', ref).maybeSingle()
        if (p) {
          // 191: everything refunded on this charge so far, so a partial refund records only that part.
          const { error } = await sb.rpc('payment_system_mark', { p_payment_id: p.id, p_action: 'card_refunded', p_amount: Math.round(Number(ch.amount_refunded ?? 0)) / 100 || null })
          if (error) throw new Error(error.message)
        }
      }
    } else if (event.type === 'account.updated') {
      const a = event.data.object as Stripe.Account
      const status = a.charges_enabled ? 'active' : 'pending'
      if (status !== company.stripe_connect_status) {
        const { error } = await sb.from('companies').update({ stripe_connect_status: status }).eq('id', company.id)
        if (error) throw new Error(error.message)
      }
    }
  } catch (e) {
    console.error('[webhooks/stripe-connect]', event.type, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  return NextResponse.json({ received: true })
}
