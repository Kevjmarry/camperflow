'use client'

import { useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ui/useConfirm'
import {
  LEGAL_BUCKET, MAX_TERMS_TITLE, MAX_TERMS_UPLOAD_BYTES, isPdfBytes, termsEffectiveDate, termsPath,
  type LegalDocument, type TermsLocale,
} from '@/lib/legal/terms'
import { hint } from '@/lib/ui/hint'

// "Publish a new version" (Setup → Terms & contracts, Versions). The title is exactly what
// {{terms.version}} prints in contracts. The PDF goes straight to storage under its fingerprint,
// then /api/staff/legal/terms/publish checks it and publishes it (the previous current version of
// that language is retired, never changed). Nothing here goes through "Your documents".

const ERRORS = ['invalid_input', 'title_taken', 'too_large', 'not_pdf', 'same_file', 'file_missing', 'hash_mismatch', 'forbidden'] as const

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export default function TermsPublishForm({ companyId, languages, defaultLanguage, docs, timeZone, locale, onPublished }: {
  companyId: string
  languages: TermsLocale[]
  defaultLanguage: TermsLocale
  docs: LegalDocument[]
  timeZone: string
  locale: string
  onPublished: () => void
}) {
  const t = useTranslations('staffTerms')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [confirmDialog, askConfirm] = useConfirm()
  const fileRef = useRef<HTMLInputElement>(null)
  const [lang, setLang] = useState<TermsLocale>(languages.includes(defaultLanguage) ? defaultLanguage : languages[0])
  const [title, setTitle] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const errorText = (code: string) =>
    t(`publish.errors.${(ERRORS as readonly string[]).includes(code) ? code : 'generic'}`)

  const publish = async () => {
    setMsg(null)
    const name = title.trim()
    if (!name || !file) { setMsg({ ok: false, text: t('publish.errors.required') }); return }
    if (name.length > MAX_TERMS_TITLE) { setMsg({ ok: false, text: t('publish.errors.invalid_input') }); return }
    if (docs.some((d) => d.locale === lang && d.title === name)) { setMsg({ ok: false, text: errorText('title_taken') }); return }
    if (file.size > MAX_TERMS_UPLOAD_BYTES) { setMsg({ ok: false, text: errorText('too_large') }); return }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!isPdfBytes(bytes)) { setMsg({ ok: false, text: errorText('not_pdf') }); return }

    const effective = termsEffectiveDate(new Date().toISOString(), timeZone, locale)
    const ok = await askConfirm(t('publish.confirm', {
      language: t(`languages.${lang}`), title: name, file: file.name, date: effective,
    }))
    if (!ok) return

    setBusy(true)
    try {
      const sha256 = await sha256Hex(bytes)
      const up = await supabase.storage.from(LEGAL_BUCKET)
        .upload(termsPath(companyId, lang, sha256), bytes, { contentType: 'application/pdf', upsert: false })
      // The same file was uploaded before: the stored copy is identical (its name is its fingerprint).
      if (up.error && !/exists|duplicate/i.test(up.error.message)) throw new Error('upload')
      const res = await fetch('/api/staff/legal/terms/publish', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: lang, title: name, sha256 }),
      })
      const out = (await res.json().catch(() => ({}))) as { version?: number; error?: string }
      if (!res.ok) { setMsg({ ok: false, text: errorText(out.error ?? '') }); return }
      setMsg({ ok: true, text: t('publish.published', { title: name, date: effective }) })
      setTitle(''); setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      onPublished()
    } catch {
      setMsg({ ok: false, text: errorText('') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="terms-publish-form" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', paddingBottom: 'var(--space-3)', borderBottom: '1px solid rgb(var(--border))' }}>
      <strong>{t('publish.title')}</strong>
      <p style={{ margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }}>{t('publish.help')}</p>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>{t('publish.language')}</span>
        <select className="input" data-testid="terms-publish-language" value={lang} disabled={busy}
          onChange={(e) => setLang(e.target.value as TermsLocale)}>
          {languages.map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>{t('publish.docTitle')}</span>
        <input className="input" data-testid="terms-publish-title" value={title} maxLength={MAX_TERMS_TITLE} disabled={busy}
          placeholder={t('publish.docTitlePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
        <span style={{ color: 'rgb(var(--muted))', fontSize: '13px' }}>{t('publish.docTitleHelp')}</span>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>{t('publish.file')}</span>
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" data-testid="terms-publish-file" disabled={busy}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <div>
        <button type="button" className="btn btn-primary" data-testid="terms-publish-submit" {...hint(tHint('termsPublish'))} disabled={busy} onClick={() => void publish()}>
          {busy ? t('publish.publishing') : t('publish.button')}
        </button>
      </div>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} data-testid={msg.ok ? 'terms-publish-done' : 'terms-publish-error'}
          style={{ margin: 0, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>
      )}
      {confirmDialog}
    </div>
  )
}
