'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'

// Kevin 2026-12-29: "Preview e-mail" on a payment: the request (and, while it's unpaid, the reminder)
// exactly as the guest gets it, for this booking. Read from /api/staff/payments/[id]/preview; nothing
// is sent.

type Mail = { subject: string; text: string; to: string | null }

export default function PaymentEmailPreview({ paymentId, number, canRemind }: { paymentId: string; number: string; canRemind: boolean }) {
  const t = useTranslations('bookingPayments.preview')
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<'request' | 'reminder'>('request')
  const [mail, setMail] = useState<Mail | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open) return
    let alive = true
    setMail(null); setFailed(false)
    void fetch(`/api/staff/payments/${paymentId}/preview${type === 'reminder' ? '?type=reminder' : ''}`, { cache: 'no-store' })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<Mail> })
      .then((m) => { if (alive) setMail(m) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [open, type, paymentId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const tab = (k: 'request' | 'reminder') => (
    <button type="button" className={type === k ? 'btn btn-primary' : 'btn'} aria-pressed={type === k} onClick={() => setType(k)}
      data-testid={`payment-preview-tab-${k}`}>{t(k)}</button>
  )

  return (
    <>
      <button type="button" className="btn" onClick={() => { setType('request'); setOpen(true) }} data-testid="payment-preview">{t('button')}</button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={t('title', { number })} data-testid="payment-preview-dialog"
          onClick={(e) => { if (e.target === e.currentTarget) setOpen(false) }}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgb(0 0 0 / 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div className="surface" style={{ width: 'min(640px, 100%)', maxHeight: '90vh', overflowY: 'auto', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', alignItems: 'baseline', flexWrap: 'wrap' }}>
              <strong>{t('title', { number })}</strong>
              <button type="button" className="btn" onClick={() => setOpen(false)} data-testid="payment-preview-close">{t('close')}</button>
            </div>
            {canRemind && <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>{tab('request')}{tab('reminder')}</div>}
            <p className="helper-text" style={{ margin: 0, fontSize: 13 }}>{t(type === 'reminder' ? 'reminderNote' : 'requestNote')}</p>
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
