import QRCode from 'qrcode'
import { getTranslations } from 'next-intl/server'
import { createClient } from '@/lib/supabase/server'
import { formatMoney } from '@/lib/booking/pricing'
import { formatIban, paymentQrPayload } from '@/lib/payments/qr'

// Guest payments (migrations 161/162) on the guest's booking page: the open payment requests
// with bank details and a payment QR code, and a "Pay by card" button when the company offers
// card payment. Read with the booking's secret token only (get_guest_payments). No card cost
// warning here: that is for the company's staff only.

interface GuestPay {
  id: string; number: string; kind: string; method: string; amount: number; currency: string
  due_date: string | null; status: string; paid_amount: number; invoice_sent: boolean; refund_status: string | null
  refunded_amount?: number | null
}
interface GuestPaymentsData {
  reference: string
  bank: { iban: string | null; bic: string | null; name: string | null } | null
  own_invoice: boolean
  card: 'all' | 'non_eu' | null
  deposit: { method: string; amount: number | null; currency: string } | null
  payments: GuestPay[]
  booking_cancelled?: boolean // 237: nothing is open on a cancelled booking
}

const muted: React.CSSProperties = { margin: 0, fontSize: 14, color: 'rgb(var(--text-secondary))' }

export default async function GuestPayments({ locale, code, token, cardResult, timeZone }: { locale: string; code: string; token: string | null; cardResult?: string | null; timeZone?: string | null }) {
  if (!token) return null
  const supabase = await createClient()
  const { data } = await supabase.rpc('get_guest_payments', { p_code: code, p_token: token })
  const d = data as GuestPaymentsData | null
  if (!d || (!d.payments.length && !d.deposit)) return null
  const t = await getTranslations({ locale, namespace: 'guestPayments' })
  const pays = d.payments.map((p) => ({ ...p, amount: Number(p.amount), paid_amount: Number(p.paid_amount) }))
  // 237: a cancelled booking asks for nothing (a part-paid request is settled by staff, e.g. a refund).
  const cancelled = !!d.booking_cancelled
  const open = cancelled ? [] : pays.filter((p) => p.status === 'requested' || p.status === 'partly_paid')
  const transferOpen = open.filter((p) => p.method === 'transfer')
  const currency = transferOpen[0]?.currency ?? open[0]?.currency ?? d.deposit?.currency ?? 'EUR'
  const money = (n: number, cur = currency) => formatMoney(n, cur, locale)
  const transferTotal = Math.round(transferOpen.filter((p) => p.currency === currency).reduce((a, p) => a + p.amount - p.paid_amount, 0) * 100) / 100
  const reference = `${d.reference} ${transferOpen.map((p) => p.number).join(' ')}`.trim()
  const iban = d.bank?.iban ?? ''
  const qrText = transferTotal > 0 && iban
    ? paymentQrPayload({ iban, bic: d.bank?.bic ?? '', name: d.bank?.name ?? '', amount: transferTotal, currency, reference })
    : null
  const qrSvg = qrText ? await QRCode.toString(qrText, { type: 'svg', margin: 1, width: 200 }) : null
  // "Today" and due dates in the company's time zone (the server runs in UTC); dates in the guest's language.
  let tz = timeZone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: tz }) } catch { tz = 'UTC' }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  const dateLocale = locale === 'de' ? 'de-DE' : locale === 'sk' ? 'sk-SK' : locale === 'pl' ? 'pl-PL' : locale === 'cs' ? 'cs-CZ' : 'en-GB'
  const dueText = (ymd: string) => {
    const d = new Date(`${ymd.slice(0, 10)}T12:00:00Z`)
    return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString(dateLocale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  }

  return (
    <div className="surface gbooking-sp" data-testid="guest-payments" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <h2 style={{ margin: 0, paddingBottom: 'var(--space-4)', borderBottom: '1px solid rgb(var(--border-light))' }}>{t('title')}</h2>
      {cardResult === 'paid' && <p role="status" data-testid="guest-card-paid" style={{ ...muted, color: 'rgb(var(--success))' }}>{t('cardThanks')}</p>}
      {cardResult === 'cancelled' && <p role="status" data-testid="guest-card-cancelled" style={muted}>{t('cardCancelled')}</p>}
      {cardResult === 'unavailable' && <p role="alert" data-testid="guest-card-unavailable" style={{ ...muted, color: 'rgb(var(--danger))' }}>{t('cardUnavailable')}</p>}

      {pays.map((p, i) => {
        const isOpen = !cancelled && (p.status === 'requested' || p.status === 'partly_paid')
        return (
          <div key={p.id} data-testid="guest-payment-row" data-status={p.status} data-number={p.number}
            style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', ...(i > 0 ? { borderTop: '1px solid rgb(var(--border-light))', paddingTop: 'var(--space-3)' } : {}) }}>
            <div>
              <strong>{t(`kind.${p.kind}`)}</strong> <span style={muted}>· {p.number}</span>
              <p style={muted} data-testid="guest-payment-status" data-due={p.due_date ?? ''}>
                {p.status === 'paid' ? t('paid') : p.status === 'partly_paid' ? t('partlyPaid', { paid: money(p.paid_amount, p.currency) }) : t('open')}
                {isOpen && p.due_date ? ` · ${p.due_date.slice(0, 10) < today ? t('overdue', { date: dueText(p.due_date) }) : t('due', { date: dueText(p.due_date) })}` : ''}
                {isOpen && p.method === 'cash' ? ` · ${t('cashAtPickup')}` : ''}
                {p.invoice_sent ? ` · ${t('invoiceSent')}` : ''}
                {p.refund_status === 'refunded'
                  ? p.refunded_amount != null && Number(p.refunded_amount) < p.paid_amount
                    ? ` · ${t('partlyRefunded', { refunded: money(Number(p.refunded_amount), p.currency), kept: money(Math.round((p.paid_amount - Number(p.refunded_amount)) * 100) / 100, p.currency) })}`
                    : ` · ${t('refunded')}`
                  : ''}
              </p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <strong>{money(isOpen ? p.amount - p.paid_amount : p.amount, p.currency)}</strong>
              {isOpen && d.card && p.method !== 'cash' && (
                <form method="post" action="/api/guest/payments/card" style={{ marginTop: 'var(--space-2)' }}>
                  <input type="hidden" name="code" value={code} />
                  <input type="hidden" name="token" value={token} />
                  <input type="hidden" name="payment" value={p.id} />
                  <input type="hidden" name="locale" value={locale} />
                  <button type="submit" className="btn btn-secondary" data-testid="guest-pay-card">{t('payByCard')}</button>
                </form>
              )}
            </div>
          </div>
        )
      })}
      {d.card === 'non_eu' && open.some((p) => p.method !== 'cash') && <p style={muted}>{t('cardNonEu')}</p>}

      {transferTotal > 0 && d.bank && (
        <div data-testid="guest-bank" style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', alignItems: 'center', borderTop: '1px solid rgb(var(--border-light))', paddingTop: 'var(--space-3)' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14, minWidth: 220 }}>
            <strong>{t('bankTitle')}</strong>
            <span>{t('accountName')}: {d.bank.name}</span>
            <span data-testid="guest-iban">IBAN: {formatIban(iban)}</span>
            {d.bank.bic && <span>BIC: {d.bank.bic}</span>}
            <span>{t('amount')}: <strong data-testid="guest-pay-total">{money(transferTotal)}</strong></span>
            <span>{t('reference')}: <strong>{reference}</strong></span>
          </div>
          {qrSvg && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div data-testid="guest-pay-qr" style={{ width: 200, height: 200, background: '#fff', padding: 4 }} dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <span style={{ ...muted, fontSize: 12 }}>{t('qr')}</span>
            </div>
          )}
        </div>
      )}

      {d.deposit && d.deposit.amount ? (
        <p style={muted} data-testid="guest-deposit-note">
          {d.deposit.method === 'handover' ? t('depositHandover', { amount: money(d.deposit.amount, d.deposit.currency) }) : t('depositTransfer', { amount: money(d.deposit.amount, d.deposit.currency) })}
        </p>
      ) : null}
      {!d.own_invoice && pays.some((p) => p.kind !== 'deposit') && <p style={muted}>{t('invoiceNote')}</p>}
    </div>
  )
}
