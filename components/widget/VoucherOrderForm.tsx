'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { formatMoney } from '@/lib/booking/pricing'

// Gift vouchers V2 (migration 182): order a voucher inside the booking widget (?view=voucher).
// Sends to /api/widget/voucher; the database checks the switches, the minimum and the limits.
// The buyer gets the payment details by e-mail; the voucher (with its code) comes after payment.

import { voucherPresets } from '@/lib/vouchers/presets'

export interface VoucherOptions { min: number; months: number; currency: string; terms: string | null; presets?: number[] | null }

const INPUT: React.CSSProperties = {
  width: '100%', padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6,
  outline: 'none', fontFamily: 'inherit', color: '#282828', background: '#fff', boxSizing: 'border-box',
}
const LABEL: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 4 }
const ERRORS = ['below_min', 'address_required', 'rate_limited', 'disabled'] as const

export default function VoucherOrderForm({ companyId, options, bookingHref }: { companyId: string; options: VoucherOptions; bookingHref: string | null }) {
  const t = useTranslations('widget.voucher')
  const locale = useLocale()
  const money = (n: number) => formatMoney(n, options.currency, locale)
  // 228 (Kevin 2026-12-27): the company's quick amounts; nothing picked at the start.
  const presets = voucherPresets(options)
  const [amount, setAmount] = useState('')
  const [buyerName, setBuyerName] = useState('')
  const [buyerEmail, setBuyerEmail] = useState('')
  const [buyerPhone, setBuyerPhone] = useState('')
  const [recipientName, setRecipientName] = useState('')
  const [message, setMessage] = useState('')
  const [delivery, setDelivery] = useState<'email' | 'post'>('email')
  const [postalAddress, setPostalAddress] = useState('')
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [website, setWebsite] = useState('') // honeypot
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ number: string; cardUrl: string | null } | null>(null)
  const startedAt = useRef(0)
  // ready: set once the form is interactive (hydrated), so typing before then isn't lost.
  const [ready, setReady] = useState(false)
  useEffect(() => { startedAt.current = Date.now(); setReady(true) }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    const n = Math.round(Number(amount.replace(',', '.')) * 100) / 100
    if (!(n > 0) || !(n >= options.min)) { setError(options.min > 0 ? t('errors.below_min', { min: money(options.min) }) : t('errors.amount')); return }
    if (!buyerName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail.trim())) { setError(t('errors.required')); return }
    if (delivery === 'post' && !postalAddress.trim()) { setError(t('errors.address_required')); return }
    if (!termsAccepted) { setError(t('errors.terms')); return }
    setBusy(true)
    try {
      const res = await fetch('/api/widget/voucher', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, amount: n, buyerName, buyerEmail, buyerPhone, recipientName, message, delivery, postalAddress,
          locale, termsAccepted, website, startedAt: startedAt.current,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { number?: string; error?: string; cardUrl?: string | null }
      if (res.ok) {
        setDone({ number: data.number ?? '', cardUrl: typeof data.cardUrl === 'string' && data.cardUrl.includes('/api/voucher/card?v=') ? data.cardUrl : null })
      } else {
        const code = (ERRORS as readonly string[]).includes(data.error ?? '') ? data.error! : null
        setError(code ? t(`errors.${code}`, { min: money(options.min) }) : t('errors.generic'))
      }
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <div data-testid="voucher-order-done" role="status" style={{ padding: '20px 16px', borderRadius: 8, background: 'rgb(var(--wt-brand) / 0.08)', fontSize: 14 }}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 6 }}>{t('done.title')}</div>
        <p style={{ margin: '0 0 8px' }}>{t('done.text', { number: done.number, email: buyerEmail.trim() })}</p>
        <p style={{ margin: 0, color: '#6b7280' }}>{delivery === 'email' ? t('done.afterEmail') : t('done.afterPost')}</p>
        {done.cardUrl && (
          <div style={{ marginTop: 14 }}>
            {/* Stripe's card page can't open inside the website's frame: a new tab. */}
            <a href={done.cardUrl} target="_blank" rel="noopener noreferrer" data-testid="voucher-order-card"
              style={{ display: 'inline-block', padding: '10px 18px', borderRadius: 8, fontWeight: 600, textDecoration: 'none', background: 'rgb(var(--wt-brand))', color: 'rgb(var(--wt-on-brand))' }}>
              {t('done.payByCard')}
            </a>
            <p style={{ margin: '6px 0 0', color: '#6b7280', fontSize: 13 }}>{t('done.payByCardHelp')}</p>
          </div>
        )}
      </div>
    )
  }

  return (
    <form data-testid="voucher-order-form" data-ready={ready ? 'true' : 'false'} onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 560 }}>
      <div>
        <div style={{ fontSize: 18, fontWeight: 700, color: 'rgb(var(--wt-text))' }}>{t('title')}</div>
        <p style={{ fontSize: 13, color: '#6b7280', margin: '4px 0 0' }}>{options.min > 0 ? t('subtitle', { months: options.months, min: money(options.min) }) : t('subtitleNoMin', { months: options.months })}</p>
      </div>

      <div>
        <label htmlFor="vo-amount" style={LABEL}>{t('amount', { currency: options.currency })}</label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
          {presets.map((p) => (
            <button key={p} type="button" data-testid={`voucher-preset-${p}`} onClick={() => setAmount(String(p))}
              style={{ padding: '6px 12px', fontSize: 14, borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit',
                border: `1px solid ${Number(amount) === p ? 'rgb(var(--wt-brand))' : '#d1d5db'}`,
                background: Number(amount) === p ? 'rgb(var(--wt-brand) / 0.1)' : '#fff' }}>
              {money(p)}
            </button>
          ))}
        </div>
        <input id="vo-amount" data-testid="voucher-order-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ ...INPUT, maxWidth: 180 }} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <div><label htmlFor="vo-name" style={LABEL}>{t('buyerName')} <span style={{ color: '#ef4444' }}>*</span></label>
          <input id="vo-name" data-testid="voucher-order-name" autoComplete="name" maxLength={200} value={buyerName} onChange={(e) => setBuyerName(e.target.value)} style={INPUT} /></div>
        <div><label htmlFor="vo-email" style={LABEL}>{t('buyerEmail')} <span style={{ color: '#ef4444' }}>*</span></label>
          <input id="vo-email" data-testid="voucher-order-email" type="email" autoComplete="email" maxLength={254} value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} style={INPUT} /></div>
        <div><label htmlFor="vo-phone" style={LABEL}>{t('buyerPhone')}</label>
          <input id="vo-phone" data-testid="voucher-order-phone" type="tel" autoComplete="tel" maxLength={40} value={buyerPhone} onChange={(e) => setBuyerPhone(e.target.value)} style={INPUT} /></div>
        <div><label htmlFor="vo-recipient" style={LABEL}>{t('recipient')}</label>
          <input id="vo-recipient" data-testid="voucher-order-recipient" maxLength={200} value={recipientName} onChange={(e) => setRecipientName(e.target.value)} style={INPUT} /></div>
      </div>
      <div><label htmlFor="vo-message" style={LABEL}>{t('message')}</label>
        <textarea id="vo-message" data-testid="voucher-order-message" rows={2} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} style={{ ...INPUT, resize: 'vertical' }} /></div>

      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={LABEL}>{t('delivery')}</legend>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 14 }}>
          {(['email', 'post'] as const).map((d) => (
            <label key={d} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input type="radio" name="vo-delivery" data-testid={`voucher-order-delivery-${d}`} checked={delivery === d} onChange={() => setDelivery(d)} />
              {t(`deliveryOption.${d}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {delivery === 'post' && (
        <div><label htmlFor="vo-address" style={LABEL}>{t('address')} <span style={{ color: '#ef4444' }}>*</span></label>
          <textarea id="vo-address" data-testid="voucher-order-address" rows={3} maxLength={500} value={postalAddress} onChange={(e) => setPostalAddress(e.target.value)} style={{ ...INPUT, resize: 'vertical' }} /></div>
      )}

      {options.terms && (
        <div data-testid="voucher-order-terms" style={{ fontSize: 12, color: '#4b5563', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 6, padding: '8px 10px', whiteSpace: 'pre-line' }}>
          {options.terms}
        </div>
      )}
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: '#374151', cursor: 'pointer' }}>
        <input type="checkbox" data-testid="voucher-order-accept" checked={termsAccepted} onChange={(e) => setTermsAccepted(e.target.checked)} style={{ marginTop: 2 }} />
        <span>{t('accept')} <span style={{ color: '#ef4444' }}>*</span></span>
      </label>

      {/* Honeypot: hidden from people and screen readers. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: -10000, width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="vo-website">Website</label>
        <input id="vo-website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>

      {error && (
        <div role="alert" data-testid="voucher-order-error" style={{ padding: '8px 12px', background: 'rgb(239 68 68 / 0.08)', border: '1px solid rgb(239 68 68 / 0.35)', borderRadius: 6, fontSize: 13, color: '#b91c1c' }}>
          {error}
        </div>
      )}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="submit" disabled={busy} data-testid="voucher-order-submit" style={{
          padding: '10px 24px', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-on-brand))', border: 'none', borderRadius: 6, fontFamily: 'inherit',
          background: busy ? 'rgb(var(--wt-brand) / 0.6)' : 'rgb(var(--wt-brand))', cursor: busy ? 'not-allowed' : 'pointer',
        }}>
          {busy ? t('sending') : t('submit')}
        </button>
        {bookingHref && <a href={bookingHref} data-testid="voucher-back" style={{ fontSize: 13, color: 'rgb(var(--wt-brand-text))' }}>{t('back')}</a>}
      </div>
    </form>
  )
}
