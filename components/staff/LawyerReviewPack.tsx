'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { TERMS_LOCALES, isTermsLocale, type TermsLocale } from '@/lib/legal/terms'

// "Get your documents checked by a lawyer" on Terms & contracts: downloads the review pack (ZIP)
// and shows an email to copy and send from the manager's own address. CamperFlow sends nothing.
// Managers only (the server checks too).

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }

export default function LawyerReviewPack({ companyId, locale }: { companyId: string; locale: string }) {
  const t = useTranslations('lawyerPack')
  const supabase = useMemo(() => createClient(), [])
  const [lang, setLang] = useState<TermsLocale>(isTermsLocale(locale) ? locale : 'en')
  const [email, setEmail] = useState<{ subject: string; body: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // Start in the company's main guest language.
  useEffect(() => {
    supabase.from('company_settings').select('default_guest_language').eq('id', companyId).maybeSingle()
      .then(({ data }) => { if (isTermsLocale(data?.default_guest_language)) setLang(data!.default_guest_language as TermsLocale) })
  }, [supabase, companyId])

  useEffect(() => {
    let alive = true
    setEmail(null)
    fetch(`/api/staff/legal/review-pack?locale=${lang}&format=email`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!alive) return
        if (res.ok) { setEmail(data); setMsg(null) }
        else setMsg({ ok: false, text: t(res.status === 404 ? 'errors.noDocuments' : 'errors.failed') })
      })
      .catch(() => { if (alive) setMsg({ ok: false, text: t('errors.failed') }) })
    return () => { alive = false }
  }, [lang, t])

  const download = async () => {
    setBusy(true); setMsg(null)
    try {
      const res = await fetch(`/api/staff/legal/review-pack?locale=${lang}`)
      if (!res.ok) { setMsg({ ok: false, text: t(res.status === 404 ? 'errors.noDocuments' : 'errors.failed') }); return }
      const blob = await res.blob()
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'review-pack.zip'
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = name
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setMsg({ ok: true, text: t('downloaded') })
    } catch {
      setMsg({ ok: false, text: t('errors.failed') })
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!email) return
    try {
      await navigator.clipboard.writeText(`${t('subjectLabel')}: ${email.subject}\n\n${email.body}`)
      setMsg({ ok: true, text: t('copied') })
    } catch {
      setMsg({ ok: false, text: t('errors.failed') })
    }
  }

  return (
    <section style={card} data-testid="lawyer-pack" data-lang={lang}>
      <div>
        <h2 style={{ margin: 0, fontSize: '18px' }}>{t('title')}</h2>
        <p style={{ margin: '4px 0 0', fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help')}</p>
      </div>
      <p style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))', fontStyle: 'italic' }}>{t('disclaimer')}</p>

      <div style={row}>
        <label style={{ fontSize: '14px', display: 'flex', gap: 6, alignItems: 'center' }}>
          {t('language')}
          <select value={lang} onChange={(e) => setLang(e.target.value as TermsLocale)} data-testid="lawyer-pack-lang" disabled={busy}>
            {TERMS_LOCALES.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-primary" onClick={download} disabled={busy} data-testid="lawyer-pack-download">
          {busy ? t('downloading') : t('download')}
        </button>
      </div>

      {email && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <strong style={{ fontSize: '15px' }}>{t('emailTitle')}</strong>
          <div style={{ fontSize: '14px' }} data-testid="lawyer-pack-subject"><span style={{ color: 'rgb(var(--muted))' }}>{t('subjectLabel')}:</span> {email.subject}</div>
          <textarea readOnly value={email.body} rows={14} data-testid="lawyer-pack-body"
            style={{ width: '100%', fontSize: '13px', fontFamily: 'inherit', padding: 'var(--space-2)', borderRadius: '8px', border: '1px solid rgb(var(--border))', background: 'rgb(var(--surface))', color: 'rgb(var(--text))', resize: 'vertical' }} />
          <div><button type="button" className="btn btn-secondary" onClick={copy} data-testid="lawyer-pack-copy">{t('copy')}</button></div>
        </div>
      )}

      {msg && <p role="status" data-testid="lawyer-pack-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ margin: 0, fontSize: '14px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </section>
  )
}
