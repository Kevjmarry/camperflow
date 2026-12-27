import { NextRequest, NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { emailVoucherPayment, voucherCardUrl, type VoucherCompany, type VoucherRow } from '@/lib/vouchers/server'

// Gift vouchers V2 (migration 182): a guest orders a voucher from the booking widget.
// Runs as anon: submit_voucher_order() checks the company's switches, the add-on, the minimum
// and the spam limits, and creates a voucher waiting for payment (managers get a push). This
// route adds the bot checks and e-mails the buyer the payment details. No service-role key.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALES = ['en', 'de', 'sk', 'pl', 'cs']
const MIN_FILL_MS = 3000
const STATUS: Record<string, number> = { disabled: 403, invalid_input: 400, below_min: 400, address_required: 400, rate_limited: 429 }
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '')

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  // Bot checks, as for booking requests: bots get a normal-looking success.
  const startedAt = Number(body.startedAt)
  if (str(body.website, 200) || !Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MS) {
    return NextResponse.json({ success: true })
  }
  const companyId = str(body.companyId, 40)
  const amount = Math.round(Number(body.amount) * 100) / 100
  if (!UUID_RE.test(companyId) || !(amount > 0) || body.termsAccepted !== true) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await supabase.rpc('submit_voucher_order', {
    p_company_id: companyId,
    p_amount: amount,
    p_buyer_name: str(body.buyerName, 200),
    p_buyer_email: str(body.buyerEmail, 254),
    p_buyer_phone: str(body.buyerPhone, 40) || null,
    p_recipient_name: str(body.recipientName, 200) || null,
    p_message: str(body.message, 500) || null,
    p_delivery: body.delivery === 'post' ? 'post' : 'email',
    p_postal_address: str(body.postalAddress, 500) || null,
    p_locale: LOCALES.includes(str(body.locale, 5)) ? str(body.locale, 5) : 'en',
  })
  if (error) {
    console.error('[widget/voucher] order failed', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
  const res = data as { ok: boolean; error?: string; voucher?: Partial<VoucherRow> & { id: string } }
  if (!res.ok || !res.voucher) {
    const code = res.error ?? 'invalid_input'
    return NextResponse.json({ error: code }, { status: STATUS[code] ?? 400 })
  }

  // The buyer's payment e-mail (bank details + QR). The order is stored either way.
  let emailed = false
  let cardUrl: string | null = null
  try {
    const { data: payRaw } = await supabase.rpc('get_voucher_order_payment', { p_voucher_id: res.voucher.id })
    const pay = payRaw as { company_name?: string; iban?: string | null; bic?: string | null; account_name?: string; reply_to?: string | null; card?: boolean } | null
    if (pay) {
      const co: VoucherCompany = {
        name: pay.company_name ?? '', logoUrl: null, accent: null, replyTo: pay.reply_to ?? null, invoiceEmail: null,
        iban: String(pay.iban ?? '').trim(), bic: String(pay.bic ?? '').trim(), accountName: pay.account_name ?? pay.company_name ?? '',
        terms: null, contact: pay.reply_to ?? null, termsI18n: null,
      }
      if (pay.card) cardUrl = voucherCardUrl(process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin, res.voucher.id)
      // Guest messages (203): the company's own text, or no e-mail when it switched this one off.
      const { data: gmRaw } = await supabase.rpc('get_order_guest_message', { p_kind: 'voucher', p_id: res.voucher.id, p_token: null, p_key: 'voucher_payment' })
      const gm = gmRaw as { ok?: boolean; auto_send?: boolean; text?: string | null; subject?: string | null; body?: string | null } | null
      if (!(gm?.ok && gm.auto_send === false)) {
        emailed = await emailVoucherPayment({ ...(res.voucher as VoucherRow), amount: Number(res.voucher.amount) }, co, cardUrl, { subject: gm?.subject, body: gm?.body, text: gm?.text })
      }
    }
  } catch (e) { console.error('[widget/voucher] email failed', e) }
  return NextResponse.json({ success: true, number: res.voucher.number, emailed, cardUrl })
}
