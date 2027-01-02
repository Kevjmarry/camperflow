'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { appNow } from '@/lib/time/appNow'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/booking/pricing'
import { useBookingKmTerms } from '@/components/staff/booking/KmSummary'
import { useConfirm } from "@/components/ui/useConfirm";
import { PaymentQrButton, isOpenTransfer, type QrBank } from '@/components/staff/booking/PaymentQr'
import PaymentEmailLink from '@/components/staff/booking/PaymentEmailLink'
import type { PaymentEmailPlan } from '@/lib/payments/server'
import { hint } from '@/lib/ui/hint'

// Guest payments (migrations 161/162): the payment requests (pro formas) of one booking.
// Reads under RLS (own company); every change goes through /api/staff/payments, which calls the
// database functions (they check company and role). Any staff member can mark money received
// (e.g. cash at pickup); managers create, edit, cancel, remind and handle invoices and refunds.
// Late payments: nothing happens on its own; the manager decides (remind, more time, cancel).
// Gift vouchers (migration 181): managers use a voucher code on the booking (a paid 'voucher'
// payment) and can release it again (the money goes back on the voucher).
// Usability PR 4 (Kevin 2026-12-31): each row shows one main button for its state (Received, Refund
// deposit, Mark refunded); the rest sits under the row's More. The e-mail list folds to one line.
// A deposit refund is one step: the amount (all of it by default) and one confirm.

interface Pay {
  id: string; number: string; kind: string; method: string; amount: number; paid_amount: number; currency: string
  due_date: string | null; status: string; invoice_status: string; invoice_path: string | null
  refund_status: string | null; refunded_amount: number | null; emailed_at: string | null; reminded_at: string | null; reminder_count: number
  note: string | null; created_by: string | null; created_at: string; paid_at: string | null
  invoice_sent_at: string | null; invoice_emailed_at?: string | null
}

// Migration 234 records whether the tax invoice PDF was e-mailed; for older rows it isn't known.
const INVOICE_EMAIL_RECORDED_FROM = '2026-12-29T12:00:00Z'

const box: React.CSSProperties = { padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }
const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }
const row: React.CSSProperties = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }

export default function PaymentsBox({ bookingId, companyId, canManage, bookingStatus, preload }: {
  bookingId: string; companyId: string; canManage: boolean; bookingStatus: string
  /** Speed (Kevin 2026-12-25): the company settings row and booking number the page already read, for
   *  the first load (the payments are always read here; after a change everything is read again). */
  preload?: { settings: Record<string, unknown>; bookingNumber: string | null }
}) {
  const t = useTranslations('bookingPayments')
  const th = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm()
  const lang = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [pays, setPays] = useState<Pay[]>([])
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [today, setToday] = useState(appNow().toLocaleDateString('en-CA'))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [open, setOpen] = useState<{ id: string; mode: 'received' | 'edit' | 'refund' } | null>(null)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('transfer')
  const [due, setDue] = useState('')
  const [custom, setCustom] = useState(false)
  const [customKind, setCustomKind] = useState('custom')
  const [version, setVersion] = useState(0)
  const [vouchersOn, setVouchersOn] = useState(false)
  const [voucherForm, setVoucherForm] = useState(false)
  const [voucherCode, setVoucherCode] = useState('')
  // Usability PR 4: rows with their More or e-mail list open; voucher amount typed by hand (no pre-fill then).
  const [moreOpen, setMoreOpen] = useState<Set<string>>(new Set())
  const [emailsOpen, setEmailsOpen] = useState<Set<string>>(new Set())
  const voucherTyped = useRef(false)
  const [voucherLeft, setVoucherLeft] = useState<number | null>(null)
  const [currency, setCurrency] = useState('EUR')
  // Show payment QR (2026-12-23): bank details and booking number for the full-screen QR.
  const [bank, setBank] = useState<QrBank | null>(null)
  const [bookingNumber, setBookingNumber] = useState('')
  // Kevin 2026-12-28: every guest e-mail from this box is confirmed first, naming who gets it.
  const [guest, setGuest] = useState<{ name: string; email: string | null }>({ name: '', email: null })
  // Tax invoice (Kevin 2026-12-29): the chosen PDF waits here until Save; e-mailing it is a tick (on by default).
  const [invoiceFile, setInvoiceFile] = useState<{ id: string; file: File } | null>(null)
  const [invoiceSend, setInvoiceSend] = useState(true)
  // Kevin 2026-12-29: where payment e-mails go, whether the request e-mail is on, and the automatic balance request.
  const [plan, setPlan] = useState<PaymentEmailPlan | null>(null)
  // Migration 192: km over the allowance, taken off the deposit refund suggestion.
  const kmTerms = useBookingKmTerms(bookingId, version)
  const overCost = kmTerms?.over_cost != null && kmTerms.over_cost > 0 ? kmTerms.over_cost : 0

  // Usability PR 4: a voucher code typed in fills the amount with what is left on it, up to what the
  // guest still owes (open rental requests). Read under RLS, scoped to the company; never overwrites
  // an amount typed by hand. The server still checks the balance (voucher_balance) when applying.
  useEffect(() => {
    if (!voucherForm) return
    const code = voucherCode.trim()
    if (code.length < 6) { setVoucherLeft(null); return }
    let off = false
    const h = setTimeout(async () => {
      const { data: v } = await supabase.from('vouchers').select('id, amount, status').eq('company_id', companyId).ilike('code', code).maybeSingle()
      if (off) return
      if (!v || v.status !== 'active') { setVoucherLeft(null); return }
      const { data: used } = await supabase.from('booking_payments').select('amount').eq('company_id', companyId).eq('voucher_id', v.id).neq('status', 'cancelled')
      if (off) return
      const left = Math.round((Number(v.amount) - ((used ?? []) as { amount: number }[]).reduce((a, r) => a + Number(r.amount), 0)) * 100) / 100
      setVoucherLeft(Math.max(0, left))
      const owed = Math.round(pays.filter((p) => p.kind !== 'deposit' && p.kind !== 'voucher' && (p.status === 'requested' || p.status === 'partly_paid'))
        .reduce((a, p) => a + p.amount - p.paid_amount, 0) * 100) / 100
      const fill = owed > 0 ? Math.min(Math.max(0, left), owed) : Math.max(0, left)
      if (fill > 0 && !voucherTyped.current) setAmount((prev) => (prev === '' ? String(fill) : prev))
    }, 400)
    return () => { off = true; clearTimeout(h) }
  }, [voucherForm, voucherCode, supabase, companyId, pays])

  useEffect(() => {
    let alive = true
    void (async () => {
      const first = version === 0 ? preload : undefined
      const [{ data: p }, { data: s }, { data: bk }, { data: g }, { data: rn }] = await Promise.all([
        supabase.from('booking_payments').select('*').eq('booking_id', bookingId).eq('company_id', companyId).order('created_at'),
        first
          ? Promise.resolve({ data: first.settings })
          : supabase.from('company_settings').select('payments_enabled, payment_own_invoice, vouchers_enabled, booking_currency, payment_iban, payment_bic, payment_account_name, name').eq('id', companyId).maybeSingle(),
        first
          ? Promise.resolve({ data: { booking_number: first.bookingNumber } })
          : supabase.from('bookings').select('booking_number').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
        // Who the payment e-mails go to: the renter's e-mail first, as the server sends them.
        supabase.from('bookings').select('customer_name, customer_email').eq('id', bookingId).eq('company_id', companyId).maybeSingle(),
        supabase.from('booking_renters').select('email').eq('booking_id', bookingId).eq('company_id', companyId).maybeSingle(),
      ])
      if (!alive) return
      setPays(((p ?? []) as Record<string, unknown>[]).map((r) => ({ ...(r as unknown as Pay), amount: Number(r.amount), paid_amount: Number(r.paid_amount), refunded_amount: r.refunded_amount == null ? null : Number(r.refunded_amount) })))
      setEnabled(Boolean(s?.payments_enabled))
      setVouchersOn(Boolean(s?.vouchers_enabled))
      setCurrency(String(s?.booking_currency ?? 'EUR'))
      const iban = String(s?.payment_iban ?? '').trim()
      setBank(iban ? { iban, bic: (s?.payment_bic as string | null) || null, name: String(s?.payment_account_name ?? '').trim() || String(s?.name ?? '').trim() } : null)
      setBookingNumber(String(bk?.booking_number ?? ''))
      setGuest({ name: String(g?.customer_name ?? '').trim(), email: ((rn?.email as string | null) || (g?.customer_email as string | null) || '').trim() || null })
      setToday(appNow().toLocaleDateString('en-CA'))
      if (s?.payments_enabled) {
        const r = await fetch(`/api/staff/payments/plan?booking=${bookingId}`, { cache: 'no-store' }).catch(() => null)
        const j = r?.ok ? ((await r.json().catch(() => null)) as PaymentEmailPlan | null) : null
        if (alive) setPlan(j)
      }
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the page's data is for the first load only
  }, [supabase, bookingId, companyId, version])

  const money = (n: number, cur: string) => formatMoney(n, cur, lang)
  const when = (iso: string) => new Date(iso).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  /** A request made together with another (e.g. a transfer deposit with the balance) goes out in that one's e-mail. */
  const sentWith = (p: Pay) => {
    const made = Date.parse(p.created_at)
    return pays.find((o) => o.id !== p.id && o.emailed_at && o.status !== 'cancelled' && Math.abs(Date.parse(o.emailed_at) - made) < 120_000) ?? null
  }
  /** Kevin 2026-12-29: every e-mail line says whether CamperFlow sends it by itself or you do. */
  // Past tense once sent ("Sent automatically" / "Sent by you"), future before ("Goes automatically" / "You send it").
  const kindTag = (auto: boolean, sent: boolean) => (
    <span data-testid="email-kind" data-auto={auto ? '1' : '0'} data-sent={sent ? '1' : '0'} style={{ fontSize: 11, fontWeight: 600, padding: '1px 6px', borderRadius: 9999, whiteSpace: 'nowrap',
      background: auto ? 'rgb(var(--success) / 0.12)' : 'rgb(var(--muted) / 0.12)', color: 'rgb(var(--text))' }}>
      {t(sent ? (auto ? 'emails.sentAuto' : 'emails.sentByYou') : (auto ? 'emails.goesAuto' : 'emails.manual'))}
    </span>
  )
  /** Kevin 2026-12-29: the e-mail lines in the order they happened (not sent yet = last), as CSS order values. */
  const emailOrder = (p: Pay): Record<'req' | 'rec' | 'rem' | 'inv', number> => {
    const t0 = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.POSITIVE_INFINITY)
    const items: ['req' | 'rec' | 'rem' | 'inv', number][] = [
      ['req', t0(p.emailed_at ?? sentWith(p)?.emailed_at ?? p.created_at)], ['rec', t0(p.paid_at)],
      ['rem', p.reminder_count > 0 ? t0(p.reminded_at) : Number.POSITIVE_INFINITY], ['inv', t0(p.invoice_sent_at)],
    ]
    items.sort((a, b) => a[1] - b[1])
    return Object.fromEntries(items.map(([k], i) => [k, i + 1])) as Record<'req' | 'rec' | 'rem' | 'inv', number>
  }
  /** Requests that went out in one e-mail (e.g. the balance and a transfer deposit): this one's partners. */
  const together = (p: Pay): Pay[] => {
    const owner = p.emailed_at ? p : sentWith(p)
    if (!owner?.emailed_at) return []
    const at = Date.parse(owner.emailed_at)
    return pays.filter((o) => o.id !== p.id && o.status !== 'cancelled' && (o.id === owner.id || (!o.emailed_at && Math.abs(Date.parse(o.created_at) - at) < 120_000)))
  }
  /** The uploaded tax invoice PDF (booking-documents, own company: storage rules 107). */
  const openPdf = async (path: string) => {
    const w = window.open('', '_blank')
    const { data } = await supabase.storage.from('booking-documents').createSignedUrl(path, 300)
    if (data?.signedUrl && w) w.location.href = data.signedUrl
    else { w?.close(); setMsg({ kind: 'error', text: t('errors.failed') }) }
  }
  const notEmailedText = (p: Pay) =>
    p.method === 'cash' ? t('notEmailedCash')
      : !guest.email ? t('notEmailedNoAddress')
        : plan && !plan.requestEmailOn ? t('notEmailedOff')
          : t('notEmailed')
  const to = guest.email ? t('confirmTo', { name: guest.name || guest.email, email: guest.email }) : t('confirmToNoEmail', { name: guest.name || t('theGuest') })
  /** Asks before any e-mail to the guest; false = stop. */
  const okToSend = (what: string) => askConfirm(`${what} ${to}`)
  const errText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.failed'))

  // notEmailedText: shown instead of okText when the server says no e-mail went to the guest.
  const call = useCallback(async (url: string, body: unknown, okText: string, notEmailedText?: string) => {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = (await res.json().catch(() => ({}))) as { error?: string; created?: unknown[]; emailed?: unknown; skipped?: string; room?: number }
      if (!res.ok) {
        const text = j.error === 'over_open' && typeof j.room === 'number' ? t('errors.over_open', { amount: money(j.room, currency) }) : errText(j.error ?? 'failed')
        setMsg({ kind: 'error', text }); return false
      }
      if (Array.isArray(j.created) && j.created.length === 0) setMsg({ kind: 'ok', text: t('nothingNew') })
      else setMsg({ kind: 'ok', text: notEmailedText && j.emailed === false ? notEmailedText : okText })
      setOpen(null); setCustom(false); setVoucherForm(false); setVersion((v) => v + 1)
      return true
    } finally { setBusy(false) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, currency])

  const act = (p: Pay, action: string, extra: Record<string, unknown> = {}, okKey = 'saved') =>
    call(`/api/staff/payments/${p.id}`, { action, ...extra }, t(okKey))

  // 249: keep_deposit() closes a deposit that is kept in full (update_payment refuses a refund of 0).
  const keepDeposit = async (p: Pay) => {
    if (!(await askConfirm(t('keepDepositConfirm', { amount: money(p.paid_amount, p.currency) }), { danger: true }))) return
    setBusy(true); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('keep_deposit', { p_payment_id: p.id })
      if (error || !(data as { ok?: boolean } | null)?.ok) { setMsg({ kind: 'error', text: errText('failed') }); return }
      setMsg({ kind: 'ok', text: t('keepDepositDone') }); setOpen(null); setVersion((v) => v + 1)
    } finally { setBusy(false) }
  }

  const uploadInvoice = async (p: Pay, file: File, send: boolean) => {
    setBusy(true); setMsg(null)
    try {
      const fd = new FormData(); fd.append('file', file); fd.append('send', send ? '1' : '0')
      const res = await fetch(`/api/staff/payments/${p.id}/invoice`, { method: 'POST', body: fd })
      const j = (await res.json().catch(() => ({}))) as { error?: string; emailed?: boolean }
      if (!res.ok) { setMsg({ kind: 'error', text: errText(j.error ?? 'failed') }); return }
      setInvoiceFile(null)
      setMsg({ kind: 'ok', text: t(!send ? 'invoiceSavedOnly' : j.emailed ? 'invoiceEmailed' : 'invoiceNotEmailed') }); setVersion((v) => v + 1)
    } finally { setBusy(false) }
  }

  if (enabled === null) return null
  const live = pays.filter((p) => p.status !== 'cancelled')
  if (!enabled && !vouchersOn && !live.length) return null
  const cancelledBooking = bookingStatus === 'cancelled'
  const openPays = live.filter((p) => p.status === 'requested' || p.status === 'partly_paid')
  const hasBalance = live.some((p) => p.kind === 'balance' || p.kind === 'full')
  const anyRequest = live.some((p) => p.kind !== 'deposit' && p.kind !== 'voucher')

  const startForm = (p: Pay, mode: 'received' | 'edit' | 'refund') => {
    setOpen({ id: p.id, mode })
    // Refund (191): the whole deposit filled in; type less to keep part of it.
    setAmount(String(Math.round((mode === 'received' ? p.amount - p.paid_amount : mode === 'refund' ? Math.max(0, p.paid_amount - overCost) : p.amount) * 100) / 100))
    setMethod(p.method)
    setDue(p.due_date ?? '')
  }

  return (
    <div className="surface" id="booking-payments" data-testid="booking-payments" style={box}>
      {confirmDialog}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong>{t('title')}</strong>
        {openPays.length > 0 && (
          <span style={{ fontSize: 14 }} data-testid="payments-open-total">
            {t('openTotal', { amount: money(openPays.reduce((a, p) => a + p.amount - p.paid_amount, 0), openPays[0].currency) })}
          </span>
        )}
      </div>

      {!live.length && <p style={muted}>{t('none')}</p>}

      {/* Kevin 2026-12-29: the balance request CamperFlow sends by itself, and when. */}
      {plan?.balance && !cancelledBooking && (
        <p style={{ ...muted, color: 'rgb(var(--text))' }} data-testid="payments-planned" data-auto={plan.balance.auto ? '1' : '0'}>
          {kindTag(plan.balance.auto, false)}{' '}
          {plan.balance.auto
            ? t(plan.balance.withDeposit ? 'plannedBalanceDeposit' : 'plannedBalance', { date: dayText(plan.balance.date) })
              + (plan.balance.ifPaid ? ` ${t('plannedIfPaid')}` : '')
              + (!plan.to ? ` ${t('plannedNoAddress')}` : !plan.requestEmailOn ? ` ${t('plannedEmailOff')}` : '')
            : t('plannedManual')}
        </p>
      )}
      {plan?.deposit && !(plan.deposit.auto && plan.deposit.withBalance) && !cancelledBooking && (
        <p style={{ ...muted, color: 'rgb(var(--text))' }} data-testid="payments-planned-deposit" data-auto={plan.deposit.auto ? '1' : '0'}>
          {kindTag(plan.deposit.auto, false)}{' '}
          {plan.deposit.auto
            ? t('plannedDeposit', { date: dayText(plan.deposit.date), due: dayText(plan.deposit.due) })
              + (plan.deposit.ifFirstPaid ? ` ${t('plannedDepositIfPaid')}` : '')
              + (!plan.to ? ` ${t('plannedNoAddress')}` : !plan.requestEmailOn ? ` ${t('plannedEmailOff')}` : '')
            : t('plannedDepositManual', { due: dayText(plan.deposit.due) })}
        </p>
      )}

      {live.map((p) => {
        const overdue = (p.status === 'requested' || p.status === 'partly_paid') && !!p.due_date && p.due_date < today && !cancelledBooking
        const isOpen = p.status === 'requested' || p.status === 'partly_paid'
        return (
          <div key={p.id} data-testid="payment-row" data-number={p.number} data-status={p.status} data-kind={p.kind}
            data-overdue={overdue ? '1' : '0'}
            style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <div style={{ ...row, justifyContent: 'space-between' }}>
              <span><strong>{p.number}</strong> · {t(`kind.${p.kind}`)}{p.kind === 'voucher' ? (p.note ? ` ${p.note}` : '') : ` · ${t(`method.${p.method}`)}`}</span>
              <span>{money(p.amount, p.currency)}</span>
            </div>
            <p style={muted}>
              {t(`status.${p.status}`, { paid: money(p.paid_amount, p.currency) })}
              {p.due_date ? ` · ${t('due', { date: p.due_date })}` : ''}
              {p.kind !== 'deposit' && p.invoice_status === 'to_send' ? ` · ${t('invoiceToSend')}` : ''}
              {p.invoice_status === 'sent' ? ` · ${t('invoiceSent')}` : ''}
              {p.refund_status === 'to_refund' ? ` · ${t(p.kind === 'deposit' ? 'refundDue' : 'refundDueMoney')}` : ''}
              {p.refund_status === 'refunded'
                ? p.kind === 'deposit' && p.refunded_amount === 0
                  ? ` · ${t('depositKept', { amount: money(p.paid_amount, p.currency) })}`
                  : p.refunded_amount != null && p.refunded_amount < p.paid_amount
                  ? ` · ${t('partlyRefunded', { refunded: money(p.refunded_amount, p.currency), paid: money(p.paid_amount, p.currency), kept: money(Math.round((p.paid_amount - p.refunded_amount) * 100) / 100, p.currency) })}`
                  : ` · ${t('refunded')}`
                : ''}
            </p>
            {/* Kevin 2026-12-28/29: every e-mail this payment sent (or will send), one line each, with a View link. */}
            {p.kind !== 'voucher' && (() => {
              const owner = p.emailed_at ? p : sentWith(p)
              const sent = (owner?.emailed_at ? 1 : 0) + (p.paid_amount > 0 && p.paid_at && guest.email && plan?.receivedEmailOn !== false ? 1 : 0)
                + (p.method !== 'cash' ? p.reminder_count : 0) + (p.invoice_emailed_at ? 1 : 0)
              const isEmailsOpen = emailsOpen.has(p.id)
              return (
                <button type="button" data-testid="payment-emails-toggle" {...hint(th('bkPayEmails'))} aria-expanded={isEmailsOpen} data-sent={sent}
                  onClick={() => setEmailsOpen((all) => { const n = new Set(all); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n })}
                  style={{ ...muted, background: 'none', border: 'none', padding: '4px 0', textAlign: 'left', cursor: 'pointer', alignSelf: 'flex-start' }}>
                  {t('emails.fold', { count: sent })} {isEmailsOpen ? '▴' : '›'}
                </button>
              )
            })()}
            {p.kind !== 'voucher' && emailsOpen.has(p.id) && (
              <div data-testid="payment-emails" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ ...muted, fontWeight: 600 }}>{t('emails.title')}</span>
                <p style={{ ...muted, order: emailOrder(p).req }} data-testid="payment-sent" data-state={p.emailed_at ? (p.created_by ? 'sent' : 'auto') : sentWith(p) ? 'with' : 'not'}>
                  {t('emails.request')}{' '}
                  {(() => {
                    const owner = p.emailed_at ? p : sentWith(p)
                    if (!owner?.emailed_at) return <>· {notEmailedText(p)}</>
                    const with_ = together(p)
                    return <>{kindTag(!owner.created_by, true)} · {t('emails.emailedOn', { when: when(owner.emailed_at) })}
                      {with_.length > 0 && <span data-testid="payment-email-together"> {t('emails.together', { list: with_.map((o) => `${o.number} (${t(`kind.${o.kind}`)})`).join(', ') })}</span>}</>
                  })()}
                  {p.method !== 'cash' && <>{' · '}<PaymentEmailLink paymentId={p.id} type="request" label={p.emailed_at || sentWith(p) ? t('emails.view') : t('emails.preview')} /></>}
                </p>
                {p.paid_amount > 0 && p.paid_at && (
                  <p style={{ ...muted, order: emailOrder(p).rec }} data-testid="payment-email-received" data-state={guest.email && plan?.receivedEmailOn !== false ? 'auto' : 'not'}>
                    {t('emails.received')} {guest.email && plan?.receivedEmailOn !== false && <>{kindTag(true, true)} · </>}{!guest.email
                      ? t('emails.receivedNoAddress')
                      : plan?.receivedEmailOn === false
                        ? t('emails.receivedOff')
                        : t('emails.receivedAuto', { when: when(p.paid_at) })}
                    {guest.email && plan?.receivedEmailOn !== false && <>{' · '}<PaymentEmailLink paymentId={p.id} type="received" label={t('emails.view')} /></>}
                  </p>
                )}
                {p.method !== 'cash' && (p.reminder_count > 0 || (isOpen && !cancelledBooking)) && (
                  <p style={{ ...muted, order: emailOrder(p).rem }} data-testid="payment-email-reminder" data-state={p.reminder_count > 0 ? 'sent' : 'not'}>
                    {t('emails.reminder')} {kindTag(false, p.reminder_count > 0)} · {p.reminder_count > 0 && p.reminded_at
                      ? t('remindedOn', { count: p.reminder_count, when: when(p.reminded_at) })
                      : t('emails.reminderNotYet')}
                    {' · '}<PaymentEmailLink paymentId={p.id} type="reminder" label={p.reminder_count > 0 ? t('emails.view') : t('emails.preview')} />
                  </p>
                )}
                {p.kind !== 'deposit' && p.invoice_status === 'sent' && (
                  <p style={{ ...muted, order: emailOrder(p).inv }} data-testid="payment-email-invoice"
                    data-state={p.invoice_emailed_at ? 'emailed' : !p.invoice_path ? 'self' : (p.invoice_sent_at ?? '') < INVOICE_EMAIL_RECORDED_FROM ? 'unknown' : 'saved'}>
                    {t('emails.invoice')} {p.invoice_emailed_at && <>{kindTag(false, true)} · </>}{p.invoice_emailed_at
                      ? t('emails.invoiceEmailed', { when: when(p.invoice_emailed_at) })
                      : !p.invoice_path
                        ? t('emails.invoiceSelf', { when: p.invoice_sent_at ? when(p.invoice_sent_at) : '–' })
                        : (p.invoice_sent_at ?? '') < INVOICE_EMAIL_RECORDED_FROM
                          ? t('emails.invoiceUnknown', { when: p.invoice_sent_at ? when(p.invoice_sent_at) : '–' })
                          : t('emails.invoiceSavedOnly', { when: p.invoice_sent_at ? when(p.invoice_sent_at) : '–' })}
                    {p.invoice_emailed_at && <>{' · '}<PaymentEmailLink paymentId={p.id} type="invoice" label={t('emails.view')} /></>}
                    {p.invoice_path && <>{' · '}<button type="button" onClick={() => void openPdf(p.invoice_path!)} data-testid="payment-invoice-pdf" {...hint(th('bkPayInvoicePdf'))}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'rgb(var(--brand))', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}>{t('emails.pdf')}</button></>}
                  </p>
                )}
              </div>
            )}
            {overdue && (
              <p role="alert" data-testid="payment-overdue" style={{ ...muted, color: 'rgb(var(--danger))' }}>
                {t('overdueHelp')}
              </p>
            )}

            {open?.id === p.id ? (
              <form style={{ ...row, alignItems: 'flex-end' }} onSubmit={(e) => {
                e.preventDefault()
                if (open.mode === 'received') void act(p, 'received', { amount, method }, 'receivedOk')
                else if (open.mode === 'refund') void act(p, 'refunded', { amount }, 'saved')
                else void act(p, 'edit', { amount, dueDate: due || undefined, method }, 'saved')
              }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  {open.mode === 'refund' ? t('refundAmount', { currency: p.currency }) : t('amount', { currency: p.currency })}
                  <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.'))}
                    style={{ width: 130 }} data-testid="payment-amount" />
                </label>
                {open.mode !== 'refund' && <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                  {t('methodLabel')}
                  <select className="input" value={method} onChange={(e) => setMethod(e.target.value)} data-testid="payment-method">
                    <option value="transfer">{t('method.transfer')}</option>
                    <option value="cash">{t('method.cash')}</option>
                  </select>
                </label>}
                {open.mode === 'edit' && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                    {t('dueLabel')}
                    <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} data-testid="payment-due" />
                  </label>
                )}
                {open.mode === 'refund' && overCost > 0 && (
                  <p style={{ ...muted, flexBasis: '100%' }} data-testid="payment-refund-km">
                    {t('refundKmNote', { amount: money(overCost, p.currency), km: (kmTerms?.over_km ?? 0).toLocaleString(lang) })}
                  </p>
                )}
                <button type="submit" className="btn btn-primary" disabled={busy} data-testid="payment-save">
                  {open.mode === 'received' ? t('confirmReceived') : open.mode === 'refund' ? t('confirmRefund') : t('save')}
                </button>
                <button type="button" className="btn" onClick={() => setOpen(null)}>{t('close')}</button>
              </form>
            ) : (
              <div style={row}>
                {/* Usability PR 4: the row's one main button. */}
                {isOpen && !cancelledBooking ? (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => startForm(p, 'received')}
                    data-testid="payment-received" {...hint(th('received'))}>{p.method === 'cash' ? t('receivedCash') : t('received')}</button>
                ) : canManage && p.paid_amount > 0 && p.refund_status !== 'refunded' && (p.kind === 'deposit' || p.refund_status === 'to_refund') ? (
                  // Audit 2026-12-27: a card payment made twice (230) waits for a refund too. A deposit is refunded in one step.
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => startForm(p, 'refund')}
                    data-testid="payment-refunded" {...hint(th('refunded'))}>{p.kind === 'deposit' ? t('refundDeposit') : t('markRefundedMoney')}</button>
                ) : null}
                {(() => {
                  const more: React.ReactNode[] = []
                  if (bank && bookingNumber && !cancelledBooking && isOpenTransfer(p)) more.push(<PaymentQrButton key="qr" payment={p} bank={bank} bookingNumber={bookingNumber} />)
                  if (canManage && isOpen && !cancelledBooking && p.method !== 'cash') more.push(
                    <button key="remind" type="button" className={p.reminder_count > 0 ? 'btn btn-secondary' : 'btn'} disabled={busy} data-reminded={p.reminder_count > 0 ? '1' : '0'}
                      onClick={async () => {
                        if (await okToSend(t('confirmRemind', { number: p.number, amount: money(p.amount - p.paid_amount, p.currency), due: p.due_date ?? '–' }))) void act(p, 'resend', {}, 'reminderSent')
                      }}
                      data-testid="payment-remind" {...hint(th('remind'))}>{p.reminder_count > 0 ? t('remindAgain') : t('remind')}</button>)
                  if (canManage && p.status === 'requested' && p.paid_amount === 0) {
                    more.push(<button key="edit" type="button" className="btn" disabled={busy} onClick={() => startForm(p, 'edit')}
                      data-testid="payment-edit" {...hint(th(overdue ? 'moreTime' : 'edit'))}>{overdue ? t('moreTime') : t('edit')}</button>)
                    more.push(<button key="cancel" type="button" className="btn" disabled={busy}
                      onClick={async () => { if (await askConfirm(t('withdrawConfirm', { number: p.number, amount: money(p.amount, p.currency) }), { danger: true })) void act(p, 'cancel', {}, 'cancelled') }}
                      data-testid="payment-cancel" {...hint(th('withdraw'))}>{t('withdraw')}</button>)
                  }
                  if (canManage && p.kind === 'voucher' && p.status === 'paid' && p.invoice_status !== 'sent') more.push(
                    <button key="release" type="button" className="btn" disabled={busy}
                      onClick={async () => { if (await askConfirm(t('releaseConfirm', { number: p.note ?? p.number }))) void act(p, 'release_voucher', {}, 'voucherReleased') }}
                      data-testid="payment-voucher-release" {...hint(th('releaseVoucher'))}>{t('releaseVoucher')}</button>)
                  // A deposit to give back later: note it as owed without refunding yet.
                  if (canManage && p.kind === 'deposit' && p.paid_amount > 0 && !p.refund_status) more.push(
                    <button key="due" type="button" className="btn" disabled={busy} onClick={() => void act(p, 'refund_due', {}, 'saved')}
                      data-testid="payment-refund-due" {...hint(th('refundDue'))}>{t('markRefundDue')}</button>)
                  // 249: a deposit kept in full (damage, cleaning) is closed without a refund, so it stops waiting.
                  if (canManage && p.kind === 'deposit' && p.status === 'paid' && p.refund_status !== 'refunded') more.push(
                    <button key="keep" type="button" className="btn" disabled={busy} onClick={() => void keepDeposit(p)}
                      data-testid="payment-keep-deposit" {...hint(th('bkKeepDeposit'))}>{t('keepDeposit')}</button>)
                  // 238: a cancelled booking's paid rental money can be refunded too.
                  if (canManage && cancelledBooking && p.kind !== 'deposit' && p.kind !== 'voucher' && p.status !== 'cancelled' && p.paid_amount > 0 && !p.refund_status) more.push(
                    <button key="due-cancel" type="button" className="btn" disabled={busy} onClick={() => void act(p, 'refund_due', {}, 'saved')}
                      data-testid="payment-refund-due" {...hint(th('refundDue'))}>{t('markRefundDueMoney')}</button>)
                  if (!more.length) return null
                  const isMore = moreOpen.has(p.id)
                  return (
                    <>
                      <button type="button" className="btn" data-testid="payment-more" {...hint(th('bkPayMore'))} aria-expanded={isMore}
                        onClick={() => setMoreOpen((all) => { const n = new Set(all); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n })}>
                        {t('more')} {isMore ? '▴' : '⋯'}
                      </button>
                      {isMore && <div data-testid="payment-more-panel" style={{ ...row, flexBasis: '100%' }}>{more}</div>}
                    </>
                  )
                })()}
                {canManage && p.kind !== 'deposit' && p.paid_amount > 0 && p.invoice_status !== 'sent' && (p.kind !== 'voucher' || p.invoice_status === 'to_send') && (
                  <div data-testid="payment-invoice" style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <p className="helper-text" style={{ margin: 0, fontSize: 13 }} data-testid="payment-invoice-why">{t('invoiceWhy')}</p>
                    {invoiceFile?.id === p.id ? (
                      <div data-testid="payment-invoice-panel" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-2) var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
                        <span style={{ fontSize: 13, overflowWrap: 'anywhere' }} data-testid="payment-invoice-file">📄 {invoiceFile.file.name}</span>
                        <span style={{ fontSize: 13, color: 'rgb(var(--text-secondary))' }}>{t('invoiceKept')}</span>
                        {guest.email ? (
                          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, overflowWrap: 'anywhere' }}>
                            <input type="checkbox" checked={invoiceSend} disabled={busy} onChange={(e) => setInvoiceSend(e.target.checked)} data-testid="payment-invoice-email" />
                            {t('invoiceEmailTick', { email: guest.email })}
                          </label>
                        ) : (
                          <span style={{ fontSize: 13, color: 'rgb(var(--text-secondary))' }} data-testid="payment-invoice-noemail">{t('invoiceNoEmail')}</span>
                        )}
                        <div style={row}>
                          <button type="button" className="btn btn-primary" disabled={busy} data-testid="payment-invoice-save" {...hint(th('invoiceSave'))}
                            onClick={() => void uploadInvoice(p, invoiceFile.file, invoiceSend && !!guest.email)}>{t('invoiceSave')}</button>
                          <button type="button" className="btn" disabled={busy} onClick={() => setInvoiceFile(null)} data-testid="payment-invoice-cancel">{t('invoiceCancel')}</button>
                        </div>
                      </div>
                    ) : (
                      <div style={row}>
                        <label className="btn" style={{ cursor: busy ? 'default' : 'pointer' }} data-testid="payment-invoice-upload" {...hint(th('bkInvoiceUpload'))}>
                          {t('uploadInvoice')}
                          <input type="file" accept="application/pdf" hidden disabled={busy} data-testid="payment-invoice-input"
                            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { setInvoiceSend(true); setInvoiceFile({ id: p.id, file: f }) } }} />
                        </label>
                        <button type="button" className="btn" disabled={busy} onClick={() => void act(p, 'invoice_sent', {}, 'invoiceMarkedSent')}
                          data-testid="payment-invoice-sent" {...hint(th('invoiceSent'))}>{t('markInvoiceSent')}</button>
                      </div>
                    )}
                  </div>
                )}
                {/* 238: a voucher whose invoice was sent is not given back by itself on cancel. */}
                {cancelledBooking && p.kind === 'voucher' && p.status !== 'cancelled' && (
                  <p style={muted} data-testid="payment-voucher-kept">{t('voucherKeptOnCancel')}</p>
                )}
              </div>
            )}
          </div>
        )
      })}

      {canManage && (enabled || vouchersOn) && !cancelledBooking && (
        <div style={{ ...row, borderTop: live.length ? '1px solid rgb(var(--border))' : undefined, paddingTop: live.length ? 'var(--space-3)' : 0 }}>
          {enabled && !anyRequest && (
            <button type="button" className="btn btn-primary" disabled={busy} data-testid="payments-request-first" {...hint(th('requestFirst'))}
              onClick={async () => { if (await okToSend(t('confirmFirst'))) void call('/api/staff/payments', { bookingId, stage: 'approval' }, t('requestSent'), t('requestNotEmailed')) }}>{t('requestFirst')}</button>
          )}
          {enabled && anyRequest && !hasBalance && (
            <button type="button" className="btn" disabled={busy} data-testid="payments-request-balance" {...hint(th('requestBalance'))}
              onClick={async () => { if (await okToSend(t('confirmBalance'))) void call('/api/staff/payments', { bookingId, stage: 'balance' }, t('requestSent'), t('requestNotEmailed')) }}>{t('requestBalance')}</button>
          )}
          {enabled && (
            <button type="button" className="btn" disabled={busy} data-testid="payments-custom-toggle" {...hint(th('customRequest'))}
              onClick={() => { setCustom((c) => !c); setVoucherForm(false); setAmount(''); setDue(''); setMethod('transfer'); setCustomKind('custom') }}>{t('customRequest')}</button>
          )}
          {vouchersOn && (
            <button type="button" className="btn" disabled={busy} data-testid="payments-voucher-toggle" {...hint(th('useVoucher'))}
              onClick={() => { setVoucherForm((c) => !c); setCustom(false); setAmount(''); setVoucherCode(''); setVoucherLeft(null); voucherTyped.current = false }}>{t('useVoucher')}</button>
          )}
        </div>
      )}

      {voucherForm && (
        <form style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} data-testid="payments-voucher-form" onSubmit={(e) => {
          e.preventDefault()
          void call('/api/staff/payments/voucher', { bookingId, code: voucherCode, amount }, t('voucherUsed'))
        }}>
          <div style={{ ...row, alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              {t('voucherCode')}
              <input className="input" value={voucherCode} onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                autoCapitalize="characters" autoComplete="off" placeholder="ABCD-1234" style={{ width: 150 }} data-testid="voucher-code" required />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
              {t('amountPlain')}
              <input className="input" inputMode="decimal" value={amount} onChange={(e) => { voucherTyped.current = true; setAmount(e.target.value.replace(',', '.')) }}
                style={{ width: 130 }} data-testid="voucher-amount" required />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy} data-testid="voucher-apply" {...hint(th('bkVoucherApply'))}>{t('applyVoucher')}</button>
          </div>
          {voucherLeft != null && <p style={muted} data-testid="voucher-left">{t('voucherLeft', { amount: money(voucherLeft, currency) })}</p>}
          <p style={muted}>{t('voucherHelp')}</p>
        </form>
      )}

      {custom && (
        <form style={{ ...row, alignItems: 'flex-end' }} data-testid="payments-custom-form" onSubmit={(e) => {
          e.preventDefault()
          void (async () => {
            const n = Number(amount)
            if (!(await okToSend(t('confirmCustom', { amount: Number.isFinite(n) ? money(n, currency) : amount })))) return
            void call('/api/staff/payments', { bookingId, custom: { amount, dueDate: due || null, method, kind: customKind } }, t('requestSent'), t('requestNotEmailed'))
          })()
        }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('kindLabel')}
            <select className="input" value={customKind} onChange={(e) => setCustomKind(e.target.value)} data-testid="custom-kind">
              {['custom', 'first', 'balance', 'full', 'deposit'].map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('amountPlain')}
            <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.'))}
              style={{ width: 130 }} data-testid="custom-amount" required />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('dueLabel')}
            <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} data-testid="custom-due" />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('methodLabel')}
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value)} data-testid="custom-method">
              <option value="transfer">{t('method.transfer')}</option>
              <option value="cash">{t('method.cash')}</option>
            </select>
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy} data-testid="custom-send" {...hint(th('bkCustomSend'))}>{t('sendRequest')}</button>
        </form>
      )}

      {msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} data-testid="payments-msg" style={{ ...muted, color: msg.kind === 'error' ? 'rgb(var(--danger))' : undefined }}>{msg.text}</p>}
    </div>
  )
}
