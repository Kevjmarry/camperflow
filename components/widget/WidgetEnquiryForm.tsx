'use client'

import { useState, useEffect, useRef, FormEvent } from 'react'
import { useLocalToday } from '@/lib/hooks/useLocalToday'
import { useTranslations } from 'next-intl'
import type { DayPrefill } from './WidgetEnquirySection'
import type { PricingData } from '@/lib/booking/pricing'
import WidgetQuote from './WidgetQuote'
import { postWidgetEvent } from '@/lib/widget/events'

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
  pricing?: PricingData | null
}

function hexToRgb(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!m) return '54 143 139'
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`
}

const INPUT_STYLE: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  fontSize: 14,
  border: '1px solid #d1d5db',
  borderRadius: 6,
  outline: 'none',
  fontFamily: 'inherit',
  color: '#282828',
  background: '#fff',
  boxSizing: 'border-box',
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'block',
  fontSize: 13,
  fontWeight: 500,
  color: '#374151',
  marginBottom: 4,
}

export default function WidgetEnquiryForm({ companyId, vehicles, primaryColor, prefill, pricing = null }: Props) {
  const t = useTranslations('widget')
  const brandRgb = hexToRgb(primaryColor)

  const [vehicleId, setVehicleId] = useState(vehicles.length === 1 ? vehicles[0].id : '')
  const [pickupDate, setPickupDate] = useState('')
  const [returnDate, setReturnDate] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const [website, setWebsite] = useState('') // honeypot: people never see or fill this
  // Time the form was opened: the server ignores submissions made faster than a person could.
  const startedAt = useRef(0)
  useEffect(() => { startedAt.current = Date.now() }, [])

  const returnInputRef = useRef<HTMLInputElement>(null)

  // Local date (YYYY-MM-DD) of the visitor, not UTC: after midnight in Europe UTC is still yesterday.
  const today = useLocalToday()

  // Booking-step events for the embedding page: once per vehicle + dates combination.
  const lastDatesEvent = useRef('')
  useEffect(() => {
    if (!pickupDate || !returnDate || returnDate <= pickupDate) return
    const key = `${vehicleId}|${pickupDate}|${returnDate}`
    if (key === lastDatesEvent.current) return
    lastDatesEvent.current = key
    postWidgetEvent('dates_selected', { vehicleId: vehicleId || undefined, from: pickupDate, to: returnDate })
  }, [vehicleId, pickupDate, returnDate])

  // Apply timeline range-click prefill: set vehicle + pickup date + optional return date
  useEffect(() => {
    if (prefill == null) return
    setVehicleId(prefill.vehicleId)
    setPickupDate(prefill.pickupDate)
    setReturnDate(prefill.returnDate ?? '')
    // Only focus the return input when return date is not yet set
    if (!prefill.returnDate && !prefill.quiet) {
      setTimeout(() => returnInputRef.current?.focus(), 100)
    }
  }, [prefill])

  // Derive vehicle display name for the email
  const selectedVehicle = vehicles.find(v => v.id === vehicleId)
  const vehicleName = selectedVehicle
    ? (selectedVehicle.registration ? `${selectedVehicle.name} (${selectedVehicle.registration})` : selectedVehicle.name)
    : ''

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    if (!name.trim() || !email.trim() || !pickupDate || !returnDate) {
      setError(t('enquiry.errorRequired'))
      return
    }
    if (returnDate <= pickupDate) {
      setError(t('enquiry.errorReturnDate'))
      return
    }
    if (vehicles.length > 1 && !vehicleId) {
      setError(t('enquiry.errorVehicle'))
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch('/api/widget/enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          vehicleName,
          pickupDate,
          returnDate,
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          message: message.trim(),
          website,
          startedAt: startedAt.current,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error === 'rate_limited' ? t('enquiry.errorRateLimited') : (data.error ?? t('enquiry.errorGeneric')))
      } else {
        setSubmitted(true)
        postWidgetEvent('enquiry_sent', { vehicleId: vehicleId || undefined, from: pickupDate, to: returnDate })
      }
    } catch {
      setError(t('enquiry.errorNetwork'))
    } finally {
      setSubmitting(false)
    }
  }

  if (submitted) {
    return (
      <div style={{
        padding: '20px 24px',
        background: `rgb(${brandRgb} / 0.08)`,
        border: `1px solid rgb(${brandRgb} / 0.30)`,
        borderRadius: 8,
        fontSize: 14,
        color: '#282828',
        lineHeight: 1.6,
      }}>
        <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 15 }}>{t('enquiry.successTitle')}</div>
        {t('enquiry.successMessage')}
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 520, position: 'relative' }} noValidate>

      {/* Honeypot: hidden from people and screen readers; bots tend to fill it in. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: -10000, top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="we-website">Website</label>
        <input id="we-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} />
      </div>

      {/* Vehicle selector — only shown when multiple vehicles */}
      {vehicles.length > 1 && (
        <div>
          <label htmlFor="wf-vehicle" style={LABEL_STYLE}>
            {t('enquiry.vehicleLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <select
            id="wf-vehicle"
            value={vehicleId}
            onChange={e => setVehicleId(e.target.value)}
            style={{ ...INPUT_STYLE, cursor: 'pointer' }}
            required
          >
            <option value="">{t('enquiry.vehiclePlaceholder')}</option>
            {vehicles.map(v => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Date row */}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-pickup" style={LABEL_STYLE}>
            {t('enquiry.pickupLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input
            id="wf-pickup"
            type="date"
            min={today || undefined}
            value={pickupDate}
            onChange={e => {
              setPickupDate(e.target.value)
              if (returnDate && e.target.value >= returnDate) setReturnDate('')
            }}
            style={INPUT_STYLE}
            required
          />
        </div>
        <div style={{ flex: '1 1 160px' }}>
          <label htmlFor="wf-return" style={LABEL_STYLE}>
            {t('enquiry.returnLabel')} <span style={{ color: '#ef4444' }}>*</span>
          </label>
          <input
            id="wf-return"
            ref={returnInputRef}
            type="date"
            min={pickupDate || today || undefined}
            value={returnDate}
            onChange={e => setReturnDate(e.target.value)}
            style={INPUT_STYLE}
            required
          />
        </div>
      </div>

      {/* Estimated price (booking PR 3) */}
      <WidgetQuote pricing={pricing} vehicleId={vehicleId} pickupDate={pickupDate} returnDate={returnDate} />

      {/* Name */}
      <div>
        <label htmlFor="wf-name" style={LABEL_STYLE}>
          {t('enquiry.nameLabel')} <span style={{ color: '#ef4444' }}>*</span>
        </label>
        <input
          id="wf-name"
          type="text"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder={t('enquiry.namePlaceholder')}
          style={INPUT_STYLE}
          required
          autoComplete="name"
        />
      </div>

      {/* Email */}
      <div>
        <label htmlFor="wf-email" style={LABEL_STYLE}>
          {t('enquiry.emailLabel')} <span style={{ color: '#ef4444' }}>*</span>
        </label>
        <input
          id="wf-email"
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          placeholder={t('enquiry.emailPlaceholder')}
          style={INPUT_STYLE}
          required
          autoComplete="email"
        />
      </div>

      {/* Phone */}
      <div>
        <label htmlFor="wf-phone" style={LABEL_STYLE}>{t('enquiry.phoneLabel')}</label>
        <input
          id="wf-phone"
          type="tel"
          value={phone}
          onChange={e => setPhone(e.target.value)}
          placeholder={t('enquiry.phonePlaceholder')}
          style={INPUT_STYLE}
          autoComplete="tel"
        />
      </div>

      {/* Message */}
      <div>
        <label htmlFor="wf-message" style={LABEL_STYLE}>{t('enquiry.messageLabel')}</label>
        <textarea
          id="wf-message"
          value={message}
          onChange={e => setMessage(e.target.value)}
          placeholder={t('enquiry.messagePlaceholder')}
          rows={3}
          style={{ ...INPUT_STYLE, resize: 'vertical', lineHeight: 1.5 }}
        />
      </div>

      {/* Error */}
      {error && (
        <div style={{
          padding: '8px 12px',
          background: 'rgb(239 68 68 / 0.08)',
          border: '1px solid rgb(239 68 68 / 0.35)',
          borderRadius: 6,
          fontSize: 13,
          color: '#b91c1c',
        }}>
          {error}
        </div>
      )}

      {/* Submit */}
      <div>
        <button
          type="submit"
          disabled={submitting}
          style={{
            padding: '10px 24px',
            fontSize: 14,
            fontWeight: 600,
            color: 'rgb(var(--wt-on-brand))',
            background: submitting ? `rgb(${brandRgb} / 0.60)` : `rgb(${brandRgb})`,
            border: 'none',
            borderRadius: 6,
            cursor: submitting ? 'not-allowed' : 'pointer',
            transition: 'opacity 0.15s',
            fontFamily: 'inherit',
          }}
        >
          {submitting ? t('enquiry.submitting') : t('enquiry.submit')}
        </button>
      </div>
    </form>
  )
}
