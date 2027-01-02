'use client'

import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { staffBookings } from '@/lib/supabase/staffBookings'
import { formatMoney } from '@/lib/booking/pricing'
import { formatIban, paymentQrPayload } from '@/lib/payments/qr'
import { hint } from '@/lib/ui/hint'

// "Show payment QR" (Kevin 2026-12-23, no cash at pickup): staff show an open bank-transfer request
// full-screen so the guest scans it with their banking app at the camper. Same QR format and
// reference ("booking number + pro forma number") as the payment request e-mail, so bank matching
// keeps working. Staff still tick "Deposit collected" / mark it received once the money is there.

export interface QrBank { iban: string; bic: string | null; name: string }
export interface QrPayment { id: string; number: string; amount: number; paid_amount: number; currency: string; method: string; status: string; kind: string }

const openOf = (p: QrPayment) => Math.round(Math.max(0, p.amount - (p.paid_amount || 0)) * 100) / 100
export const isOpenTransfer = (p: QrPayment) => p.method === 'transfer' && (p.status === 'requested' || p.status === 'partly_paid') && openOf(p) > 0

export function PaymentQrButton({ payment, bank, bookingNumber }: { payment: QrPayment; bank: QrBank; bookingNumber: string }) {
  const t = useTranslations('paymentQr')
  const tHint = useTranslations('hints')
  const lang = useLocale()
  const [show, setShow] = useState(false)
  const [img, setImg] = useState<string | null>(null)
  const amount = openOf(payment)
  const reference = `${bookingNumber} ${payment.number}`
  const payload = useMemo(
    () => paymentQrPayload({ iban: bank.iban, bic: bank.bic, name: bank.name, amount, currency: payment.currency, reference }),
    [bank.iban, bank.bic, bank.name, amount, payment.currency, reference],
  )

  useEffect(() => {
    if (!show || !payload) return
    let alive = true
    void QRCode.toDataURL(payload, { margin: 2, width: 320 }).then((u) => { if (alive) setImg(u) })
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShow(false) }
    window.addEventListener('keydown', onKey)
    return () => { alive = false; window.removeEventListener('keydown', onKey) }
  }, [show, payload])

  if (!payload) return null
  return (
    <>
      <button {...hint(tHint('paymentQrShow'))} type="button" className="btn" onClick={() => setShow(true)} data-testid={`payment-qr-${payment.number}`}>{t('show')}</button>
      {show && (
        <div role="dialog" aria-modal="true" aria-label={t('title')} data-testid="payment-qr-dialog"
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: '#fff', color: '#111', display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center', overflowY: 'auto' }}>
          <p style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{t('title')}</p>
          <p style={{ margin: 0, fontSize: 14, color: '#374151' }}>{t('scan')}</p>
          {img
            ? <img src={img} alt={t('qrAlt', { number: payment.number })} width={320} height={320} data-testid="payment-qr-image" style={{ maxWidth: '80vw', height: 'auto' }} />
            : <div style={{ width: 320, height: 320, maxWidth: '80vw' }} aria-hidden="true" />}
          <p style={{ margin: 0, fontSize: 28, fontWeight: 700 }} data-testid="payment-qr-amount">{formatMoney(amount, payment.currency, lang)}</p>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            <div>{bank.name}</div>
            <div data-testid="payment-qr-iban">IBAN: {formatIban(bank.iban)}</div>
            {bank.bic && <div>BIC: {bank.bic}</div>}
            <div data-testid="payment-qr-reference">{t('reference')}: {reference}</div>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setShow(false)} data-testid="payment-qr-close" style={{ marginTop: 8, minWidth: 160 }}>{t('close')}</button>
        </div>
      )}
    </>
  )
}

/** Handover checklist: the booking's open transfer deposit, if any, as a "Show payment QR" button. */
export function DepositQrButton({ bookingId }: { bookingId: string }) {
  const supabase = useMemo(() => createClient(), [])
  const [data, setData] = useState<{ payment: QrPayment; bank: QrBank; bookingNumber: string } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      // 248: bookings and payments are managers only; staff_bookings and booking_deposit_request
      // answer for managers and handover staff.
      const { data: b } = await staffBookings(supabase).select('company_id, booking_number').eq('id', bookingId).maybeSingle()
      if (!b) return
      const companyId = b.company_id as string
      const [{ data: pays }, { data: s }] = await Promise.all([
        supabase.rpc('booking_deposit_request', { p_booking_id: bookingId }),
        supabase.from('company_settings').select('payment_iban, payment_bic, payment_account_name, name').eq('id', companyId).maybeSingle(),
      ])
      const payment = ((pays ?? []) as Record<string, unknown>[])
        .map((r) => ({ ...(r as unknown as QrPayment), amount: Number(r.amount), paid_amount: Number(r.paid_amount ?? 0) }))
        .find(isOpenTransfer)
      const iban = String(s?.payment_iban ?? '').trim()
      if (!alive || !payment || !iban) return
      const name = String(s?.payment_account_name ?? '').trim() || String(s?.name ?? '').trim()
      setData({ payment, bank: { iban, bic: (s?.payment_bic as string | null) || null, name }, bookingNumber: String(b.booking_number) })
    })()
    return () => { alive = false }
  }, [supabase, bookingId])

  if (!data) return null
  return <PaymentQrButton payment={data.payment} bank={data.bank} bookingNumber={data.bookingNumber} />
}
