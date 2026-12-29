'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'

// Company e-mail sender (migration 217), at the top of Guest messages (moved 2026-12-23): guest e-mails
// and offers can come from the company's own address once its domain is verified. Saves on its
// own through /api/staff/company/email-sender (not the page's Save button).

type SenderRecord = { type: string; name: string; value: string; priority: number | null; status: string }
type Sender = { address: string; domain: string; status: 'pending' | 'verified' | 'failed'; verifiedAt: string | null; records: SenderRecord[] }

const box: React.CSSProperties = { padding: 'var(--space-3)', borderRadius: 'var(--radius)', fontSize: '14px' }

export default function EmailSenderSettings({ isAdmin }: { isAdmin: boolean }) {
  const t = useTranslations('emailSender')
  const tHint = useTranslations('hints')
  const [sender, setSender] = useState<Sender | null>(null)
  const [platform, setPlatform] = useState('noreply@camperflow.io')
  const [address, setAddress] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/staff/company/email-sender').then((r) => r.json()).then((d) => {
      if (cancelled) return
      setSender(d.sender ?? null)
      setAddress(d.sender?.address ?? '')
      if (typeof d.platformAddress === 'string') setPlatform(d.platformAddress)
      setLoaded(true)
    }).catch(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [])

  const call = async (method: 'POST' | 'DELETE', body?: object) => {
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/staff/company/email-sender', {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      })
      const d = await res.json().catch(() => ({}))
      if ('sender' in d) { setSender(d.sender ?? null); if (method === 'DELETE') setAddress('') }
      if (!res.ok) {
        const code = typeof d.error === 'string' ? d.error : ''
        setError(['invalid_address', 'domain_taken', 'resend_failed', 'forbidden'].includes(code) ? t(`error.${code}`) : t('error.failed'))
      }
    } catch {
      setError(t('error.failed'))
    } finally {
      setBusy(false)
    }
  }

  const copy = async (i: number, value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(i); setTimeout(() => setCopied(null), 1500) } catch { /* clipboard refused */ }
  }

  const statusColor = sender?.status === 'verified' ? 'var(--success)' : sender?.status === 'failed' ? 'var(--error)' : 'var(--warning)'

  return (
    <div id="email-sender" data-testid="email-sender" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <h2 style={{ fontSize: '20px', margin: 0, color: 'rgb(var(--text))' }}>{t('title')}</h2>
      <p style={{ margin: 0, fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help', { platform })}</p>

      {loaded && (
        <>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 260px' }}>
              <label htmlFor="email_sender_address" style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: 4 }}>{t('address')}</label>
              <input id="email_sender_address" data-testid="email-sender-address" className="input" type="email" inputMode="email" autoComplete="off"
                style={{ width: '100%' }} placeholder="info@yourcompany.com" value={address} disabled={!isAdmin || busy}
                onChange={(e) => setAddress(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (address.trim()) void call('POST', { action: 'save', address }) } }} />
            </div>
            {isAdmin && (
              <button type="button" className="btn btn-primary" data-testid="email-sender-save" {...hint(tHint('emailSenderSave'))}
                disabled={busy || !address.trim() || address.trim().toLowerCase() === sender?.address}
                onClick={() => call('POST', { action: 'save', address })}>{t('save')}</button>
            )}
          </div>

          {sender && (
            <>
              <p data-testid="email-sender-status" data-status={sender.status} role="status"
                style={{ ...box, margin: 0, background: `rgb(${statusColor} / 0.1)`, border: `1px solid rgb(${statusColor} / 0.3)` }}>
                {t(`status.${sender.status}`, { address: sender.address, domain: sender.domain })}
              </p>

              {sender.status !== 'verified' && sender.records.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  <p style={{ margin: 0, fontSize: '14px' }}>{t('recordsHelp', { domain: sender.domain })}</p>
                  <div className="scroll">
                    <table data-testid="email-sender-records" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                      <thead>
                        <tr style={{ textAlign: 'left' }}>
                          <th style={{ padding: '4px 8px' }}>{t('type')}</th>
                          <th style={{ padding: '4px 8px' }}>{t('name')}</th>
                          <th style={{ padding: '4px 8px' }}>{t('value')}</th>
                          <th style={{ padding: '4px 8px' }}>{t('priority')}</th>
                          <th style={{ padding: '4px 8px' }} />
                        </tr>
                      </thead>
                      <tbody>
                        {sender.records.map((r, i) => (
                          <tr key={i} data-testid={`email-sender-record-${i}`} style={{ borderTop: '1px solid rgb(var(--border))' }}>
                            <td style={{ padding: '6px 8px' }}>{r.type}</td>
                            <td style={{ padding: '6px 8px', wordBreak: 'break-all' }}>{r.name}</td>
                            <td style={{ padding: '6px 8px', wordBreak: 'break-all', fontFamily: 'monospace' }}>{r.value}</td>
                            <td style={{ padding: '6px 8px' }}>{r.priority ?? ''}</td>
                            <td style={{ padding: '6px 8px' }}>
                              <button {...hint(tHint('emailSenderCopyRecord'))} type="button" className="btn btn-secondary" style={{ fontSize: '12px', padding: '4px 10px' }}
                                onClick={() => copy(i, r.value)}>{copied === i ? t('copied') : t('copy')}</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {isAdmin && (
                <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                  {sender.status !== 'verified' && (
                    <button type="button" className="btn btn-primary" data-testid="email-sender-verify" {...hint(tHint('emailSenderVerify'))} disabled={busy}
                      onClick={() => call('POST', { action: 'verify' })}>{busy ? t('checking') : t('verify')}</button>
                  )}
                  <button type="button" className="btn btn-secondary" data-testid="email-sender-remove" {...hint(tHint('emailSenderRemove'))} disabled={busy}
                    onClick={() => call('DELETE')}>{t('remove', { platform })}</button>
                </div>
              )}
            </>
          )}
          {error && <p role="alert" data-testid="email-sender-error" style={{ margin: 0, color: 'rgb(var(--error))', fontSize: '14px' }}>{error}</p>}
        </>
      )}
    </div>
  )
}
