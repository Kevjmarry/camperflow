import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailVoucherPayment, loadVoucherCompany, toVoucher, voucherCardLink } from '@/lib/vouchers/server'
import { loadGuestMessageSetting } from '@/lib/guestMessages/settings'

// Gift vouchers V1 (migration 181): a manager creates a voucher; the buyer gets the payment
// details (bank transfer + QR) by e-mail when there is an address. create_voucher() checks the
// company, the role, the minimum amount and the delivery details.

const STATUS: Record<string, number> = {
  no_permission: 403, vouchers_off: 409, bad_amount: 400, below_min: 400, name_required: 400,
  bad_delivery: 400, email_required: 400, address_required: 400, bad_locale: 400,
}
const codeOf = (msg: string) => Object.keys(STATUS).find((k) => msg.includes(k)) ?? 'failed'
const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '') || null

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const amount = Number(b.amount)
  if (!(amount > 0)) return NextResponse.json({ error: 'bad_amount' }, { status: 400 })
  const email = str(b.buyerEmail, 254)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'bad_email' }, { status: 400 })
  const { data, error } = await supabase.rpc('create_voucher', {
    p_amount: amount,
    p_buyer_name: str(b.buyerName, 200) ?? '',
    p_buyer_email: email,
    p_buyer_phone: str(b.buyerPhone, 40),
    p_recipient_name: str(b.recipientName, 200),
    p_message: str(b.message, 500),
    p_delivery: b.delivery === 'post' ? 'post' : 'email',
    p_postal_address: str(b.postalAddress, 500),
    p_note: str(b.note, 500),
    p_locale: LOCALES.includes(String(b.locale)) ? String(b.locale) : 'en',
  })
  if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
  const voucher = toVoucher(data as Record<string, unknown>)
  const emailed = b.sendPayment === false ? false : await emailVoucherPayment(
    voucher, await loadVoucherCompany(supabase, voucher.company_id),
    await voucherCardLink(supabase, voucher.id, process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin),
    (await loadGuestMessageSetting(supabase, voucher.company_id, 'voucher_payment', voucher.locale)).text)
  return NextResponse.json({ ok: true, voucher, emailed })
}
