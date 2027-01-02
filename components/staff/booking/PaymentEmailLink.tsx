'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'

// Kevin 2026-12-29: each e-mail line on a payment ("Payment request", "Reminder", "Tax invoice") has a
// View link: the e-mail exactly as the guest gets (or got) it, for this booking, built by the sending
// code (/api/staff/payments/[id]/preview). Nothing is sent from here.

type Mail = { subject: string; text: string; to: string | null }
export type EmailType = 'request' | 'reminder' | 'invoice' | 'received'

export default function PaymentEmailLink({ paymentId, type, label }: { paymentId: string; type: EmailType; label: string }) {
  const t = useTranslations('bookingPayments.preview')
  const th = useTranslations('hints')
  const [open, setOpen] = useState(false)
  const [mail, setMail] = useState<Mail | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open) return
    let alive = true
    setMail(null); setFailed(false)
    void fetch(`/api/staff/payments/${paymentId}/preview?type=${type}`, { cache: 'no-store' })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<Mail> })
      .then((m) => { if (alive) setMail(m) })
      .catch(() => { if (alive) setFailed(true) })
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => { alive = false; window.removeEventListener('keydown', onKey) }
  }, [open, type, paymentId])

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid={`payment-email-view-${type}`} {...hint(th('bkEmailView'))}
        style={{ background: 'none', border: 'none', padding: 0, color: 'rgb(var(--brand))', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}>
        {label}
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={t(`title.${type}`)} data-testid="payment-preview-dialog" data-type={type}
          onClick={(e) => { if (e.target === e.currentTarget) setOpen(false) }}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgb(0 0 0 / 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div className="surface" style={{ width: 'min(640px, 100%)', maxHeight: '90vh', overflowY: 'auto', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', textAlign: 'left' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', alignItems: 'baseline', flexWrap: 'wrap' }}>
              <strong>{t(`title.${type}`)}</strong>
              <button type="button" className="btn" onClick={() => setOpen(false)} data-testid="payment-preview-close">{t('close')}</button>
            </div>
            <p className="helper-text" style={{ margin: 0, fontSize: 13 }}>{t(`note.${type}`)}</p>
            {failed && <p role="alert" style={{ margin: 0, color: 'rgb(var(--error))' }}>{t('failed')}</p>}
            {!mail && !failed && <p style={{ margin: 0, fontSize: 13 }}>{t('loading')}</p>}
            {mail && (
              <div data-testid="payment-preview-mail" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div style={{ fontSize: 13, overflowWrap: 'anywhere' }}><span style={{ color: 'rgb(var(--text-secondary))' }}>{t('to')}</span> {mail.to ?? t('noAddress')}</div>
                <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere' }} data-testid="payment-preview-subject">{mail.subject}</div>
                <pre data-testid="payment-preview-text" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.5, padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>{mail.text}</pre>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
