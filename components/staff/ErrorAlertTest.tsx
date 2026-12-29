'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'

// Error alerts check (Kevin 2026-12-25): one button for company admins (Company settings → Advanced)
// that sends a test error, so the alert e-mail can be confirmed.
export default function ErrorAlertTest() {
  const t = useTranslations('staffCompany.errorTest')
  const tHint = useTranslations('hints')
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'off' | 'failed'>('idle')
  const send = async () => {
    setState('busy')
    try {
      const res = await fetch('/api/staff/error-test', { method: 'POST' })
      const out = (await res.json().catch(() => ({}))) as { ok?: boolean; enabled?: boolean }
      setState(!res.ok || !out.ok ? 'failed' : out.enabled ? 'sent' : 'off')
    } catch {
      setState('failed')
    }
  }
  return (
    <section data-testid="error-test" style={{ margin: 'var(--space-5) 0', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
      <h3 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 var(--space-2)', color: 'rgb(var(--text))' }}>{t('title')}</h3>
      <p className="helper-text" style={{ margin: '0 0 var(--space-3)' }}>{t('description')}</p>
      <button type="button" className="btn btn-secondary" data-testid="error-test-send" {...hint(tHint('errorTest'))} disabled={state === 'busy'} onClick={send}>
        {t('button')}
      </button>
      {state !== 'idle' && state !== 'busy' && (
        <p role="status" data-testid="error-test-msg" style={{ margin: 'var(--space-2) 0 0', fontSize: 14, color: state === 'failed' ? 'rgb(var(--error))' : 'rgb(var(--text))' }}>
          {t(state)}
        </p>
      )}
    </section>
  )
}
