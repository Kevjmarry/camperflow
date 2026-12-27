'use client'

import { useRef, useState, useEffect, useCallback } from 'react'
import { useTranslations } from 'next-intl'
import WidgetEnquiryForm from './WidgetEnquiryForm'
import WidgetRequestForm, { scrollIntoFrameView } from './WidgetRequestForm'
import type { RequestOptions } from '@/lib/booking/requestOptions'
import type { PricingData } from '@/lib/booking/pricing'
import type { SiteChoice } from './WidgetClient'

interface FormVehicle {
  id: string
  name: string
  registration: string
}

export interface DayPrefill {
  vehicleId: string
  pickupDate: string
  returnDate?: string
  seq: number
  quiet?: boolean
  /** With quiet: open the form without scrolling (auto minimum stay, Kevin 2026-12-23). */
  reveal?: boolean
}

interface Props {
  companyId: string
  vehicles: FormVehicle[]
  primaryColor: string
  prefill?: DayPrefill | null
  pricing?: PricingData | null
  /** Booking PR 5: set when the company takes booking requests; shows the request form. */
  requestOptions?: RequestOptions | null
  /** Staff test link (176): passed to the request form. */
  testToken?: string | null
  /** Locations (194): the guest's pickup and return sites, sent with the request. */
  siteChoice?: SiteChoice | null
  /** Are these dates free for this van (no booking, block or closed day)? Unknown = free. */
  isStayFree?: (vehicleId: string, from: string, to: string) => boolean
  onDatesChange?: (vehicleId: string, from: string, to: string) => void
  followVehicleId?: string
  onVehicleChange?: (vehicleId: string) => void
}

function hexToRgb(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!m) return '54 143 139'
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`
}

export default function WidgetEnquirySection({ companyId, vehicles, primaryColor, prefill, pricing = null, requestOptions = null, testToken = null, siteChoice = null, isStayFree, onDatesChange, followVehicleId, onVehicleChange }: Props) {
  const t = useTranslations('widget')
  // URL preselection on load (?from=&to=) starts with the form open, without scrolling the host page.
  const [open, setOpen] = useState(!!prefill?.quiet)
  // Calendar taps that choose both days open the form in place, without scrolling the page.
  const [revealedSeq, setRevealedSeq] = useState<number | null>(null)
  if (prefill?.quiet && prefill.reveal && prefill.seq !== revealedSeq) {
    setRevealedSeq(prefill.seq)
    if (!open) setOpen(true)
  }
  const formRef = useRef<HTMLDivElement>(null)
  const brandRgb = hexToRgb(primaryColor)

  const handleOpen = useCallback(() => {
    setOpen(true)
    // Allow React to apply display:block before scrolling/focusing
    setTimeout(() => {
      if (formRef.current) {
        // Through the website (widget.js / its own frame) like Back to dates, so a sticky menu is allowed for.
        scrollIntoFrameView(formRef.current)
        const first = formRef.current.querySelector<HTMLElement>('select, input, textarea')
        first?.focus({ preventScroll: true })
      }
    }, 60)
  }, [])

  useEffect(() => {
    if (prefill == null) return
    if (prefill.quiet) return
    handleOpen()
  }, [prefill, handleOpen])

  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid #e5e5e5' }}>

      {/* CTA button — hidden once form is open */}
      <button
        onClick={handleOpen}
        aria-expanded={open}
        style={{
          display: open ? 'none' : 'inline-flex',
          alignItems: 'center',
          padding: '10px 22px',
          fontSize: 14,
          fontWeight: 600,
          color: 'rgb(var(--wt-on-brand))',
          background: `rgb(${brandRgb})`,
          border: 'none',
          borderRadius: 7,
          cursor: 'pointer',
          fontFamily: 'inherit',
          transition: 'opacity 0.15s',
        }}
      >
        {requestOptions ? t('request.ctaButton') : t('enquiry.ctaButton')}
      </button>

      {/* Form — always mounted so vehicle selection is preserved; shown via CSS only */}
      <div ref={formRef} style={{ display: open ? 'block' : 'none' }}>
        <h2 style={{ fontSize: 16, fontWeight: 700, margin: '0 0 4px', color: '#282828' }}>
          {requestOptions ? t('request.formTitle') : t('enquiry.formTitle')}
        </h2>
        <p style={{ fontSize: 13, color: '#666', margin: '0 0 20px' }}>
          {requestOptions ? t('request.formSubtitle') : t('enquiry.formSubtitle')}
        </p>
        {requestOptions ? (
          <WidgetRequestForm
            companyId={companyId}
            vehicles={vehicles}
            primaryColor={primaryColor}
            prefill={prefill}
            pricing={pricing}
            options={requestOptions}
            testToken={testToken}
            siteChoice={siteChoice}
            isStayFree={isStayFree}
            onDatesChange={onDatesChange}
            followVehicleId={followVehicleId}
            onVehicleChange={onVehicleChange}
          />
        ) : (
          <WidgetEnquiryForm
            companyId={companyId}
            vehicles={vehicles}
            primaryColor={primaryColor}
            prefill={prefill}
            pricing={pricing}
          />
        )}
      </div>
    </div>
  )
}
