'use client'

import { useState, useEffect, useRef, FormEvent } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import type { DayPrefill } from './WidgetEnquirySection'
import { quote, localName, type PricingData } from '@/lib/booking/pricing'
import type { RequestOptions } from '@/lib/booking/requestOptions'
import WidgetQuote from './WidgetQuote'
import { termsPublicUrl } from '@/lib/legal/terms'

// Booking system PR 5: the request-to-book form, shown instead of the enquiry form when the
// company has booking requests switched on. Sends to /api/widget/request (PR 4), which
// holds the dates for 48 hours and emails the company and the guest.

interface FormVehicle {
  id: string
  name: string
  registration: string
}

interface Props {
  companyId: string
  vehicles: FormVehicle[]
  primaryColor: string
  prefill?: DayPrefill | null
  pricing: PricingData | null
  options: RequestOptions
}

function hexToRgb(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!m) return '54 143 139'
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`
}

const INPUT_STYLE: React.CSSProperties = {
  width: '100%', padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6,
  outline: 'none', fontFamily: 'inherit', color: '#282828', background: '#fff', boxSizing: 'border-box',
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'block', fontSize: 13, fontWeight: 500, color: '#374151', marginBottom: 4,
}

const SERVER_ERRORS = ['dates_taken', 'too_many', 'rate_limited', 'disabled', 'invalid_dates', 'terms_required', 'terms_outdated'] as const

export default function WidgetRequestForm({ companyId, vehicles, primaryColor, prefill, pricing, options }: Props) {
  const t = useTranslations('widget')
  const locale = useLocale()
  const brandRgb = hexToRgb(primaryColor)

  const [vehicleId, setVehicleId] = useState(vehicles.length === 1 ? vehicles[0].id : '')
  const [pickupDate, setPickupDate] = useState('')
  const [returnDate, setReturnDate] = useState('')
  const [extras, setExtras] = useState<Record<string, number>>({})
  const [packageId, setPackageId] = useState<string>('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('')
  const [website, setWebsite] = useState('') // honeypot: people never see or fill this
  const [termsAccepted, setTermsAccepted] = useState(false) // T&C (migration 105): never pre-ticked
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')

  const returnInputRef = useRef<HTMLInputElement>(null)
  const startedAt = useRef(0)
  useEffect(() => { startedAt.current = Date.now() }, [])

  const today = new Date().toISOString().slice(0, 10)

  useEffect(() => {
    if (prefill == null) return
    setVehicleId(prefill.vehicleId)
    setPickupDate(prefill.pickupDate)
    setReturnDate(prefill.returnDate ?? '')
    if (!prefill.returnDate) setTimeout(() => returnInputRef.current?.focus(), 100)
  }, [prefill])

  const extraName = (id: string) => {
    const e = options.extras.find((x) => x.catalog_extra_id === id)
    return (e && (localName(e.name_i18n, locale) || e.name)) || ''
  }
  const extraNames = Object.fromEntries(options.extras.map((e) => [e.catalog_extra_id, extraName(e.catalog_extra_id)]))

  // Only what the chosen vehicle offers.
  const visibleExtras = options.extras.filter((e) => !vehicleId || !e.disabled_for.includes(vehicleId))
  const visiblePackages = options.packages.filter((p) => !vehicleId || !p.disabled_for.includes(vehicleId))
  const chosenExtras = Object.fromEntries(
    Object.entries(extras).filter(([id, n]) => n > 0 && visibleExtras.some((e) => e.catalog_extra_id === id)),
  )
  const chosenPackage = visiblePackages.some((p) => p.id === packageId) ? packageId : ''

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (vehicles.length > 1 && !vehicleId) { setError(t('enquiry.errorVehicle')); return }
    if (!name.trim() || !email.trim() || !pickupDate || !returnDate) { setError(t('enquiry.errorRequired')); return }
    if (returnDate <= pickupDate) { setError(t('enquiry.errorReturnDate')); return }
    if (options.terms && !termsAccepted) { setError(t('request.terms.required')); return }
    if (pricing) {
      const q = quote(pricing, { vehicleId, pickupDate, returnDate })
      if (!q.ok && q.reason === 'min_stay') { setError(t('request.errors.minStay', { n: q.minNights ?? 1 })); return }
    }

    setSubmitting(true)
    try {
      const res = await fetch('/api/widget/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, vehicleId, pickupDate, returnDate,
          name: name.trim(), email: email.trim(), phone: phone.trim(), message: message.trim(),
          locale, extras: chosenExtras, packageId: chosenPackage || null,
          website, startedAt: startedAt.current,
          termsDocumentId: options.terms && termsAccepted ? options.terms.id : null,
          rebookCode: options.rebook?.code ?? null, // returning-guest discount (migration 125)
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSubmitted(true)
      } else {
        const code = (SERVER_ERRORS as readonly string[]).includes(data.error) ? data.error : null
        setError(code ? t(`request.errors.${code}`) : t('enquiry.errorGeneric'))
      }
    } catch {
      setError(t('enquiry.errorNetwork'))
    } finally {
      setSubmitting(false)
    }
  }

  if (submitted) {
    return (
      <div data-testid="request-success" style={{
        padding: '20px 24px', background: `rgb(${brandRgb} / 0.08)`, border: `1px solid rgb(${brandRgb} / 0.30)`,
        borderRadius: 8, fontSize: 14, color: '#282828', lineHeight: 1.6,
      }}>
        <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 15 }}>{t('request.successTitle')}</div>
        {t('request.successMessage')}
      </div>
    )
  }

  const sectionTitle: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: '#282828', margin: '0 0 8px' }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 520 }} noValidate data-testid="request-form">

      {vehicles.length > 1 && (
        <div>
          <label htmlFor="wf-vehicle" style={LABEL_STYLE}>
            {t('enquiry.vehicleLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <select id="wf-vehicle" value={vehicleId} onChange={e => setVehicleId(e.target.value)} style={{ ...INPUT_STYLE, cursor: 'pointer' }} required>
            <option value="">{t('enquiry.vehiclePlaceholder')}</option>
            {vehicles.map(v => <option key={v.id} value={v.id}>{v.name} – {v.registration}</option>)}
          </select>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-pickup" style={LABEL_STYLE}>
            {t('enquiry.pickupLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input id="wf-pickup" type="date" min={today} value={pickupDate} style={INPUT_STYLE} required
            onChange={e => { setPickupDate(e.target.value); if (returnDate && e.target.value >= returnDate) setReturnDate('') }} />
        </div>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-return" style={LABEL_STYLE}>
            {t('enquiry.returnLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input id="wf-return" ref={returnInputRef} type="date" min={pickupDate || today} value={returnDate}
            onChange={e => setReturnDate(e.target.value)} style={INPUT_STYLE} required />
        </div>
      </div>

      {visiblePackages.length > 0 && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={sectionTitle}>{t('request.packageTitle')}</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer' }}>
              <input type="radio" name="wf-package" id="wf-package-none" checked={chosenPackage === ''} onChange={() => setPackageId('')} />
              {t('request.packageNone')}
            </label>
            {visiblePackages.map(p => {
              const perks = localName(p.description_i18n, locale)
              const items = p.items.map(i => `${extraName(i.catalog_extra_id)}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`).filter(Boolean)
              return (
                <label key={p.id} style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer', alignItems: 'flex-start' }}>
                  <input type="radio" name="wf-package" id={`wf-package-${p.id}`} data-testid={`package-${p.id}`}
                    checked={chosenPackage === p.id} onChange={() => setPackageId(p.id)} style={{ marginTop: 3 }} />
                  <span>
                    <span style={{ fontWeight: 500 }}>{localName(p.name_i18n, locale)}</span>
                    {perks && <span style={{ display: 'block', fontSize: 13, color: '#666' }}>{perks}</span>}
                    {items.length > 0 && (
                      <span style={{ display: 'block', fontSize: 12, color: '#888' }}>{t('request.packageIncludes', { items: items.join(', ') })}</span>
                    )}
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>
      )}

      {visibleExtras.length > 0 && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={sectionTitle}>{t('request.extrasTitle')}</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {visibleExtras.map(x => (
              <div key={x.catalog_extra_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <label htmlFor={`wf-extra-${x.catalog_extra_id}`} style={{ fontSize: 14 }}>{extraNames[x.catalog_extra_id]}</label>
                <input
                  id={`wf-extra-${x.catalog_extra_id}`}
                  data-testid={`extra-qty-${x.catalog_extra_id}`}
                  type="number" inputMode="numeric" min={0} max={x.max_quantity}
                  value={extras[x.catalog_extra_id] ?? 0}
                  onChange={e => {
                    const n = Math.max(0, Math.min(x.max_quantity, Math.floor(Number(e.target.value) || 0)))
                    setExtras(prev => ({ ...prev, [x.catalog_extra_id]: n }))
                  }}
                  style={{ ...INPUT_STYLE, width: 72, textAlign: 'center' }}
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <WidgetQuote pricing={pricing} vehicleId={vehicleId} pickupDate={pickupDate} returnDate={returnDate}
        extras={chosenExtras} packageId={chosenPackage || null} extraNames={extraNames} />

      <div>
        <label htmlFor="wf-name" style={LABEL_STYLE}>{t('enquiry.nameLabel')} <span style={{ color: '#ef4444' }}>*</span></label>
        <input id="wf-name" type="text" value={name} onChange={e => setName(e.target.value)} placeholder={t('enquiry.namePlaceholder')}
          style={INPUT_STYLE} required autoComplete="name" />
      </div>

      <div>
        <label htmlFor="wf-email" style={LABEL_STYLE}>{t('enquiry.emailLabel')} <span style={{ color: '#ef4444' }}>*</span></label>
        <input id="wf-email" type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={t('enquiry.emailPlaceholder')}
          style={INPUT_STYLE} required autoComplete="email" />
      </div>

      <div>
        <label htmlFor="wf-phone" style={LABEL_STYLE}>{t('enquiry.phoneLabel')}</label>
        <input id="wf-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder={t('enquiry.phonePlaceholder')}
          style={INPUT_STYLE} autoComplete="tel" />
      </div>

      <div>
        <label htmlFor="wf-message" style={LABEL_STYLE}>{t('enquiry.messageLabel')}</label>
        <textarea id="wf-message" value={message} onChange={e => setMessage(e.target.value)} placeholder={t('enquiry.messagePlaceholder')}
          rows={3} style={{ ...INPUT_STYLE, resize: 'vertical', lineHeight: 1.5 }} />
      </div>

      {/* Honeypot: hidden from people and screen readers; bots tend to fill it in. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: -10000, top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="wf-website">Website</label>
        <input id="wf-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} />
      </div>

      {options.terms && (
        <label htmlFor="wf-terms" data-testid="terms-label" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: '#374151', cursor: 'pointer' }}>
          <input id="wf-terms" type="checkbox" data-testid="terms-accept" checked={termsAccepted}
            onChange={e => setTermsAccepted(e.target.checked)} style={{ marginTop: 2 }} />
          <span>
            {t.rich('request.terms.accept', {
              link: (chunks) => (
                <a href={termsPublicUrl(options.terms!.storage_path)} target="_blank" rel="noopener noreferrer"
                  data-testid="terms-link" style={{ color: `rgb(${brandRgb})`, textDecoration: 'underline' }}>{chunks}</a>
              ),
            })}
            {' '}<span style={{ color: '#ef4444' }}>*</span>
          </span>
        </label>
      )}

      {error && (
        <div role="alert" data-testid="request-error" style={{
          padding: '8px 12px', background: 'rgb(239 68 68 / 0.08)', border: '1px solid rgb(239 68 68 / 0.35)',
          borderRadius: 6, fontSize: 13, color: '#b91c1c',
        }}>
          {error}
        </div>
      )}

      <div>
        <button type="submit" disabled={submitting} data-testid="request-submit" style={{
          padding: '10px 24px', fontSize: 14, fontWeight: 600, color: '#fff',
          background: submitting ? `rgb(${brandRgb} / 0.60)` : `rgb(${brandRgb})`,
          border: 'none', borderRadius: 6, cursor: submitting ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
        }}>
          {submitting ? t('request.submitting') : t('request.submit')}
        </button>
      </div>
    </form>
  )
}
