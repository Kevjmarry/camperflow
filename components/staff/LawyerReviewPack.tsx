'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { TERMS_LOCALES, isTermsLocale, type TermsLocale } from '@/lib/legal/terms'
import { hint } from '@/lib/ui/hint'

// "Get your documents checked by a lawyer" on Terms & contracts: downloads the review pack (ZIP)
// and shows an email to copy and send from the manager's own address. CamperFlow sends nothing.
// Managers only (the server checks too).

const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }

type DocRef = { id: string; kind: string; variant: string | null; locale: string; version: number; title: string }
type Review = { reviewed_on: string; reviewer: string | null; documents: DocRef[]; created_at: string; settings?: Record<string, unknown> | null }
// Settings recorded with a lawyer check (migration 133), compared with the current values.
const COMPANY_KEYS = ['name', 'address', 'email', 'registration_id', 'vat_id'] as const
const SETTING_KEYS = ['pickup_time', 'dropoff_time', 'contract_pickup_place', 'final_payment_due_days', 'driver_min_age',
  'driver_max_age', 'driver_min_licence_years', 'id_photo_retention_days', 'contract_signing_mode', 'contract_signing_mode_company'] as const
const norm = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())
const docLabel = (d: DocRef) => `${d.title} v${d.version} (${d.locale.toUpperCase()})`
const today = () => new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD in local time

export default function LawyerReviewPack({ companyId, locale }: { companyId: string; locale: string }) {
  const t = useTranslations('lawyerPack')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [lang, setLang] = useState<TermsLocale>(isTermsLocale(locale) ? locale : 'en')
  const [email, setEmail] = useState<{ subject: string; body: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // "My lawyer has checked these documents" (migration 132): latest record and the current documents.
  const [review, setReview] = useState<Review | null>(null)
  const [current, setCurrent] = useState<DocRef[]>([])
  const [nowSettings, setNowSettings] = useState<Record<string, unknown> | null>(null)
  const [tick, setTick] = useState(false)
  const [reviewer, setReviewer] = useState('')
  const [reviewedOn, setReviewedOn] = useState(today)
  const [recMsg, setRecMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const loadRecord = useCallback(async () => {
    const [docs, last, co, cs] = await Promise.all([
      supabase.from('legal_documents').select('id, kind, variant, locale, version, title').eq('company_id', companyId).is('retired_at', null),
      // '*': works before and after migration 133 adds the settings column.
      supabase.from('legal_reviews').select('*').eq('company_id', companyId)
        .order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('companies').select(COMPANY_KEYS.join(', ')).eq('id', companyId).maybeSingle(),
      supabase.from('company_settings').select(SETTING_KEYS.join(', ')).eq('id', companyId).maybeSingle(),
    ])
    setCurrent((docs.data ?? []) as DocRef[])
    setReview((last.data as Review | null) ?? null)
    setNowSettings(co.data && cs.data ? { ...(co.data as object), ...(cs.data as object) } : null)
  }, [supabase, companyId])
  useEffect(() => { void loadRecord() }, [loadRecord])

  // Documents published or replaced after the recorded check.
  const checkedIds = new Set((review?.documents ?? []).map((d) => d.id))
  const changed = review ? current.filter((d) => !checkedIds.has(d.id)) : []
  // Settings changed after the recorded check (only for checks recorded with settings).
  const snap = review?.settings
  const changedSettings = snap && nowSettings
    ? [...COMPANY_KEYS, ...SETTING_KEYS].filter((k) => k in snap && norm(snap[k]) !== norm(nowSettings[k]))
    : []

  const saveRecord = async () => {
    setRecMsg(null)
    if (!tick || !/^\d{4}-\d{2}-\d{2}$/.test(reviewedOn)) { setRecMsg({ ok: false, text: t('record.error') }); return }
    setBusy(true)
    const { error } = await supabase.from('legal_reviews')
      .insert({ company_id: companyId, reviewed_on: reviewedOn, reviewer: reviewer.trim().slice(0, 200) || null })
    setBusy(false)
    if (error) { setRecMsg({ ok: false, text: t('record.error') }); return }
    setTick(false); setReviewer('')
    setRecMsg({ ok: true, text: t('record.saved') })
    await loadRecord()
  }
  const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { dateStyle: 'long' })

  // Start in the company's main guest language, unless a language was already picked meanwhile.
  const langPicked = useRef(false)
  useEffect(() => {
    supabase.from('company_settings').select('default_guest_language').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!langPicked.current && isTermsLocale(data?.default_guest_language)) setLang(data!.default_guest_language as TermsLocale)
      })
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
    <section style={card} id="lawyer" data-testid="lawyer-pack" data-lang={lang}>
      <div>
        <h2 style={{ margin: 0, fontSize: '18px' }}>{t('title')}</h2>
        <p style={{ margin: '4px 0 0', fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help')}</p>
      </div>
      <p style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))', fontStyle: 'italic' }}>{t('disclaimer')}</p>

      <div style={row}>
        <label style={{ fontSize: '14px', display: 'flex', gap: 6, alignItems: 'center' }}>
          {t('language')}
          <select value={lang} onChange={(e) => { langPicked.current = true; setLang(e.target.value as TermsLocale) }} data-testid="lawyer-pack-lang" disabled={busy}>
            {TERMS_LOCALES.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-primary" onClick={download} disabled={busy} data-testid="lawyer-pack-download" {...hint(tHint('lawyerDownload'))}>
          {busy ? t('downloading') : t('download')}
        </button>
      </div>

      {email && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <strong style={{ fontSize: '15px' }}>{t('emailTitle')}</strong>
          <div style={{ fontSize: '14px' }} data-testid="lawyer-pack-subject"><span style={{ color: 'rgb(var(--muted))' }}>{t('subjectLabel')}:</span> {email.subject}</div>
          <textarea readOnly value={email.body} rows={14} data-testid="lawyer-pack-body"
            style={{ width: '100%', fontSize: '13px', fontFamily: 'inherit', padding: 'var(--space-2)', borderRadius: '8px', border: '1px solid rgb(var(--border))', background: 'rgb(var(--surface))', color: 'rgb(var(--text))', resize: 'vertical' }} />
          <div><button type="button" className="btn btn-secondary" onClick={copy} data-testid="lawyer-pack-copy" {...hint(tHint('lawyerCopy'))}>{t('copy')}</button></div>
        </div>
      )}

      <div style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
        data-testid="lawyer-check" data-recorded={review ? 'true' : 'false'} data-changed={changed.length > 0 ? 'true' : 'false'}
        data-settings-changed={changedSettings.length > 0 ? 'true' : 'false'}>
        <strong style={{ fontSize: '15px' }}>{t('record.title')}</strong>
        <span style={{ fontSize: '14px' }} data-testid="lawyer-check-current">
          {review
            ? (review.reviewer ? t('record.currentBy', { date: fmtDate(review.reviewed_on), reviewer: review.reviewer }) : t('record.current', { date: fmtDate(review.reviewed_on) }))
            : t('record.none')}
        </span>
        {changed.length > 0 && (
          <span style={{ fontSize: '14px', color: 'rgb(var(--danger))' }} data-testid="lawyer-check-changed">
            {t('record.changed', { list: changed.map(docLabel).join(', ') })}
          </span>
        )}
        {changedSettings.length > 0 && (
          <span style={{ fontSize: '14px', color: 'rgb(var(--danger))' }} data-testid="lawyer-check-settings-changed">
            {t('record.settingsChanged', { list: changedSettings.map((k) => t(`record.setting.${k}`)).join(', ') })}
          </span>
        )}
        <label style={{ fontSize: '14px', display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={tick} onChange={(e) => setTick(e.target.checked)} data-testid="lawyer-check-tick" disabled={busy} />
          {t('record.tick')}
        </label>
        {tick && (
          <div style={row}>
            <label style={{ fontSize: '13px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {t('record.reviewer')}
              <input type="text" value={reviewer} maxLength={200} onChange={(e) => setReviewer(e.target.value)} data-testid="lawyer-check-reviewer" className="input" />
            </label>
            <label style={{ fontSize: '13px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {t('record.date')}
              <input type="date" value={reviewedOn} max={today()} onChange={(e) => setReviewedOn(e.target.value)} data-testid="lawyer-check-date" className="input" />
            </label>
            <button type="button" className="btn btn-primary" onClick={saveRecord} disabled={busy} data-testid="lawyer-check-save" {...hint(tHint('lawyerRecord'))} style={{ alignSelf: 'flex-end' }}>
              {t('record.save')}
            </button>
          </div>
        )}
        {recMsg && <p role="status" data-testid="lawyer-check-msg" data-ok={recMsg.ok ? 'true' : 'false'}
          style={{ margin: 0, fontSize: '14px', color: recMsg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{recMsg.text}</p>}
      </div>

      {msg && <p role="status" data-testid="lawyer-pack-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ margin: 0, fontSize: '14px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </section>
  )
}
