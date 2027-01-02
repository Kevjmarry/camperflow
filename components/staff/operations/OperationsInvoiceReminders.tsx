'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { OpsInvoiceReminder } from '@/lib/staff/operations/getOpsInvoiceReminders'
import type { OpsWhatsAppTemplates } from '@/lib/staff/operations/getOpsWhatsAppTemplates'
import { replaceTemplatePlaceholders } from '@/lib/whatsapp/replaceTemplatePlaceholders'
import { reminderMessage } from '@/lib/whatsapp/reminderDefaults'
import { whatsappLink, reminderButtons } from '@/lib/customers/whatsapp'
import WhatsAppLink from '@/components/WhatsAppLink'

interface Props {
  reminders: OpsInvoiceReminder[]
  whatsappTemplates: OpsWhatsAppTemplates
}

function formatDate(iso: string, locale: string): string {
  return new Date(iso).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export default function OperationsInvoiceReminders({ reminders, whatsappTemplates }: Props) {
  const { locale } = useParams<{ locale: string }>()
  const t = useTranslations('staff.operations.reminders')
  const th = useTranslations('hints')
  const [mounted, setMounted] = useState(false)
  const [visible, setVisible] = useState<OpsInvoiceReminder[]>(reminders)
  const [handling, setHandling] = useState<Set<string>>(new Set())
  const [copiedIds, setCopiedIds] = useState<Set<string>>(new Set())

  useEffect(() => { setMounted(true) }, [])

  const markHandled = async (r: OpsInvoiceReminder) => {
    setHandling((prev) => new Set(prev).add(r.id))
    try {
      const res = await fetch(`/api/staff/bookings/${r.bookingId}/mark-reminder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: r.type }),
      })
      if (res.ok) {
        setVisible((prev) => prev.filter((x) => x.id !== r.id))
      }
    } finally {
      setHandling((prev) => {
        const next = new Set(prev)
        next.delete(r.id)
        return next
      })
    }
  }

  const copyMessage = async (id: string, message: string) => {
    try {
      await navigator.clipboard.writeText(message)
      setCopiedIds((prev) => new Set(prev).add(id))
      setTimeout(() => {
        setCopiedIds((prev) => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }, 2000)
    } catch {
      // clipboard unavailable — silently ignore
    }
  }

  const FALLBACK_TEMPLATES = {
    review_request: 'Hello again, thank you for renting the {vehicle_name}! We hope you enjoyed your trip. We\'d love if you could share your experience with a quick review.',
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.camperflow.io'

  const buildMessage = (r: OpsInvoiceReminder): string | null => {
    if (r.type !== 'pre_arrival' && r.type !== 'return_prep' && r.type !== 'review_request') return null
    const template =
      r.type === 'pre_arrival'
        ? reminderMessage(whatsappTemplates.pre_arrival, 'pre_arrival', locale)
        : r.type === 'review_request'
          ? (whatsappTemplates.review_request ?? FALLBACK_TEMPLATES.review_request)
          : reminderMessage(whatsappTemplates.return_prep, 'return_prep', locale)
    return replaceTemplatePlaceholders(template, {
      customer_name: r.customerName,
      vehicle_name: r.vehicleName,
      pickup_date: r.pickupAt ? formatDate(r.pickupAt, locale) : '',
      return_date: r.returnAt ? formatDate(r.returnAt, locale) : '',
      guest_link: r.type === 'review_request'
        ? `${appUrl}/${locale}/guest/feedback?code=${r.bookingNumber}&token=${r.guestAccessToken}`
        : `${appUrl}/${locale}/guest?code=${r.bookingNumber}&token=${r.guestAccessToken}`,
      booking_code: r.bookingNumber,
      company_phone: whatsappTemplates.company_phone,
      map_link: whatsappTemplates.map_link,
    })
  }

  return (
    <div className="surface" style={{ padding: 'var(--space-6)' }}>
      <style>{`
        /* ── Mobile card layout (<768px) ── */
        @media (max-width: 767px) {
          .ops-reminder-row {
            align-items: flex-start !important;
          }
          /* Density audit: wrap onto ~2 lines instead of stacking 5; the booking code is on the booking page. */
          .ops-reminder-mid {
            flex-direction: row !important;
            flex-wrap: wrap !important;
            align-items: baseline !important;
            gap: 2px 8px !important;
          }
          .ops-reminder-code {
            display: none !important;
          }
          /* A long task name wraps inside its column instead of running under "View" (demo audit 2026-12-28). */
          .ops-reminder-type {
            flex-shrink: 1 !important;
            min-width: 0;
            max-width: 100%;
            overflow-wrap: anywhere;
          }
          /* Hide the standalone end-of-row timing on mobile */
          .ops-reminder-timing-desktop {
            display: none !important;
          }
          /* Show timing inlined inside the stacked middle block on mobile */
          .ops-reminder-timing-mobile {
            display: inline !important;
          }
          .ops-reminder-view {
            align-self: flex-start;
            margin-top: 1px;
          }
        }
        @media (min-width: 768px) {
          .ops-reminder-timing-mobile {
            display: none;
          }
        }
        .ops-reminder-row-link {
          display: flex;
          text-decoration: none;
          color: inherit;
          cursor: pointer;
        }
        .ops-reminder-row-link:hover {
          background: rgb(var(--brand) / 0.04);
        }
      `}</style>

      <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
        {t('title')}
        <span
          style={{
            marginLeft: 'var(--space-3)',
            fontSize: '13px',
            fontWeight: 400,
            color: 'rgb(var(--muted))',
            background: 'rgb(var(--brand-light))',
            padding: '2px 8px',
            borderRadius: '999px',
          }}
        >
          {visible.length}
        </span>
      </h2>

      {visible.length === 0 ? (
        <p style={{ fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('empty')}</p>
      ) : (
        <div style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
          {visible.map((r, idx) => {
            const isLoading = handling.has(r.id)
            const isCheckable = r.type !== 'review_imported'
            const bookingHref = `/${locale}/staff/bookings/${r.bookingId}${mounted ? '#reminders' : ''}`
            const generatedMessage = buildMessage(r)
            const isCopied = copiedIds.has(r.id)

            const daysUntilReturn = r.daysUntilReturn ?? 0
            const timingLabel =
              r.type === 'return_prep'
                ? (daysUntilReturn <= 0 ? t('timing.returnToday')
                  : daysUntilReturn === 1 ? t('timing.returnTomorrow')
                  : t('timing.returnInDays', { count: daysUntilReturn }))
              : r.type === 'pre_arrival'
                ? (r.daysUntilPickup <= 0 ? t('timing.pickupToday')
                  : r.daysUntilPickup === 1 ? t('timing.pickupTomorrow')
                  : t('timing.pickupInDays', { count: r.daysUntilPickup }))
              : r.type === 'review_request'
                ? (r.returnIsToday ? t('timing.returnToday')
                  : daysUntilReturn === -1 ? t('timing.returnYesterday')
                  : t('timing.returnDaysAgo', { count: Math.abs(daysUntilReturn) || 1 }))
              : r.daysUntilPickup <= 0 ? t('timing.pickupToday')
              : r.daysUntilPickup === 1 ? t('timing.pickupTomorrow')
              : t('timing.pickupInDays', { count: r.daysUntilPickup })

            const mainRowContent = (
              <>
                {/* 45 px touch tap area around the 13 px tick box; the box looks and sits the same */}
                <label
                  data-testid="reminder-check-target"
                  {...(isCheckable ? hint(th('opsReminderDone')) : {})}
                  style={{ padding: '16px', margin: '-16px', display: 'inline-flex', flexShrink: 0, cursor: isCheckable && !isLoading ? 'pointer' : 'default', pointerEvents: isCheckable ? 'auto' : 'none' }}
                >
                <input
                  type="checkbox"
                  disabled={!isCheckable || isLoading}
                  onChange={isCheckable ? () => markHandled(r) : undefined}
                  aria-hidden={!isCheckable}
                  aria-label={
                    r.type === 'balance_invoice'
                      ? 'Final payment received'
                      : `Mark ${r.bookingNumber} handled`
                  }
                  style={{ cursor: isCheckable && !isLoading ? 'pointer' : 'default', visibility: isCheckable ? 'visible' : 'hidden' }}
                />
                </label>
                <div
                  className="ops-reminder-mid"
                  style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 'var(--space-2)', flexWrap: 'wrap' }}
                >
                  <span className="ops-reminder-type" style={{ fontSize: '12px', fontWeight: 500, color: 'rgb(var(--brand))', flexShrink: 0 }}>
                    {t(`type.${r.type}`)}
                  </span>
                  <span style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))' }}>
                    {r.vehicleName}
                  </span>
                  <span style={{ fontSize: '13px', color: 'rgb(var(--muted))' }}>
                    {r.customerName}<span className="ops-reminder-code"> · {r.bookingNumber}</span>
                  </span>
                  {generatedMessage && reminderButtons(r.customerPhone, r.whatsapp).copy && (
                    <button className="tap-area"
                      type="button"
                      onClick={() => copyMessage(r.id, generatedMessage)}
                      style={{
                        padding: '2px 8px',
                        fontSize: '12px',
                        fontWeight: 500,
                        borderRadius: 'var(--radius)',
                        border: '1px solid rgb(var(--border))',
                        background: isCopied ? 'rgb(var(--success) / 0.12)' : 'none',
                        color: isCopied ? 'rgb(var(--success))' : 'rgb(var(--muted))',
                        cursor: 'pointer',
                        transition: 'color 0.15s, background 0.15s',
                        flexShrink: 0,
                        lineHeight: '1.4',
                      }}
                    >
                      {isCopied ? t('copied') : t('copyWhatsApp')}
                    </button>
                  )}
                  {generatedMessage && (() => {
                    // Opens WhatsApp with this booking's customer and the message already typed.
                    const wa = whatsappLink(r.customerPhone, generatedMessage)
                    return wa && reminderButtons(r.customerPhone, r.whatsapp).whatsapp ? (
                      <WhatsAppLink href={wa} size="sm" testId={`reminder-whatsapp-${r.id}`}>{t('sendWhatsApp')}</WhatsAppLink>
                    ) : null
                  })()}
                  {r.type === 'review_request' && !whatsappTemplates.google_review_url && (
                    // Settings audit fix 7: a link to where the review link is set (Guest messages review card).
                    <Link href={`/${locale}/staff/settings/messages#msg-wa_review_request`} data-testid="ops-no-review-link" {...hint(th('opsReviewLink'))}
                      style={{ fontSize: '12px', color: 'rgb(var(--warning, 161 98 7))', flexShrink: 0, textDecoration: 'underline' }}>
                      {t('noReviewLink')}
                    </Link>
                  )}
                  {/* Timing shown here only on mobile */}
                  <span className="ops-reminder-timing-mobile" style={{ fontSize: '12px', color: 'rgb(var(--muted))' }}>
                    {timingLabel}
                  </span>
                </div>
                {/* Timing shown here only on desktop */}
                <span className="ops-reminder-timing-desktop" style={{ fontSize: '12px', color: 'rgb(var(--muted))', flexShrink: 0 }}>
                  {timingLabel}
                </span>
                {isCheckable && (
                  <Link
                    href={bookingHref}
                    className="ops-reminder-view"
                    {...hint(th('opsViewBooking'))}
                    style={{ fontSize: '13px', color: 'rgb(var(--brand))', textDecoration: 'none', flexShrink: 0 }}
                  >
                    {t('view')}
                  </Link>
                )}
              </>
            )

            const rowStyle: React.CSSProperties = {
              padding: 'var(--space-3) var(--space-4)',
              borderTop: idx > 0 ? '1px solid rgb(var(--border))' : undefined,
              opacity: isLoading ? 0.5 : 1,
              transition: 'opacity 0.15s',
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-3)',
            }

            return isCheckable ? (
              <div key={r.id} className="ops-reminder-row" data-booking={r.bookingNumber} data-type={r.type} style={rowStyle}>
                {mainRowContent}
              </div>
            ) : (
              <Link
                key={r.id}
                href={bookingHref}
                className="ops-reminder-row ops-reminder-row-link"
                {...hint(th('opsViewBooking'))}
                data-booking={r.bookingNumber}
                data-type={r.type}
                style={rowStyle}
              >
                {mainRowContent}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
