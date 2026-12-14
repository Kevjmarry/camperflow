'use client'

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import PageContainer from '@/components/PageContainer'
import BackLink from '@/components/staff/BackLink'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { TERMS_LOCALES, MAX_TERMS_PDF_BYTES, termsPublicUrl, type LegalDocument, type TermsLocale } from '@/lib/legal/terms'
import ContractTemplateEditor from '@/components/staff/ContractTemplateEditor'
import LawyerReviewPack from '@/components/staff/LawyerReviewPack'
import LegalVersionActions from '@/components/staff/LegalVersionActions'

// Digital booking flow, Phase 1 (migration 105): "Terms & conditions".
// Managers upload the T&C PDF per language and publish it as a new version; older versions
// stay listed and viewable. Other staff see the list read-only.
// Contract templates (migration 107) are edited below, in ContractTemplateEditor.

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }

export default function TermsSettingsPage() {
  const t = useTranslations('staffTerms')
  const params = useParams()
  const locale = (params.locale as string) || 'en'
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id

  const [docs, setDocs] = useState<LegalDocument[]>([])
  const [canManage, setCanManage] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  const [docLocale, setDocLocale] = useState<TermsLocale>('sk')
  const [title, setTitle] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [fileKey, setFileKey] = useState(0) // remount the file input to clear it
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { router.replace(`/${locale}/staff/login`); return }
    if (!companyId) return
    const [profileRes, docsRes] = await Promise.all([
      supabase.from('staff_profiles').select('role, can_manage')
        .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle(),
      supabase.from('legal_documents')
        .select('id, locale, version, title, storage_path, sha256, published_at, retired_at')
        .eq('company_id', companyId).eq('kind', 'terms')
        .order('locale').order('version', { ascending: false }),
    ])
    if (docsRes.error) setError(docsRes.error.message)
    setCanManage(profileRes.data?.role === 'admin' || profileRes.data?.can_manage === true)
    setDocs((docsRes.data ?? []) as LegalDocument[])
    setLoaded(true)
  }, [supabase, companyId, locale, router])

  useEffect(() => {
    Promise.resolve().then(load)
  }, [load])

  async function publish(e: FormEvent) {
    e.preventDefault()
    setMsg('')
    setError('')
    if (!file || !title.trim()) { setError(t('errors.required')); return }
    if (file.size > MAX_TERMS_PDF_BYTES) { setError(t('errors.too_large')); return }
    setBusy(true)
    try {
      const body = new FormData()
      body.set('locale', docLocale)
      body.set('title', title.trim())
      body.set('file', file)
      const res = await fetch('/api/staff/legal/terms', { method: 'POST', body })
      const out = (await res.json().catch(() => ({}))) as { version?: number; unchanged?: boolean; error?: string }
      if (!res.ok) {
        const code = out.error ?? 'generic'
        setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'))
        return
      }
      setMsg(out.unchanged ? t('unchanged', { version: out.version ?? 1 }) : t('published', { version: out.version ?? 1 }))
      setFile(null)
      setFileKey((k) => k + 1)
      await load()
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  const byLocale = TERMS_LOCALES.map((l) => ({ locale: l, versions: docs.filter((d) => d.locale === l) }))
    .filter((g) => g.versions.length > 0)
  const fmt = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <PageContainer maxWidth="800px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div><BackLink href={`/${locale}/staff/company`}>{t('back')}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div>
              <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h1>
              <p style={helper}>{t('subtitle')}</p>
            </div>
            {error && <p role="alert" data-testid="terms-error" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}

            {loaded && canManage && (
              <form style={card} onSubmit={publish} data-testid="terms-form">
                <h2 style={{ margin: 0, fontSize: '18px' }}>{t('upload.title')}</h2>
                <p style={helper}>{t('upload.help')}</p>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {t('upload.language')}
                  <select className="input" data-testid="terms-locale" value={docLocale} onChange={(e) => setDocLocale(e.target.value as TermsLocale)}>
                    {TERMS_LOCALES.map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {t('upload.docTitle')}
                  <input className="input" data-testid="terms-title" value={title} maxLength={200}
                    placeholder={t('upload.docTitlePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {t('upload.file')}
                  <input key={fileKey} type="file" accept="application/pdf,.pdf" data-testid="terms-file"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                </label>
                <p style={helper}>{t('upload.warning')}</p>
                <div style={row}>
                  <button type="submit" className="btn btn-primary" data-testid="terms-publish" disabled={busy}>
                    {busy ? t('upload.publishing') : t('upload.publish')}
                  </button>
                  {msg && <span role="status" data-testid="terms-msg" style={{ color: 'rgb(var(--success))' }}>{msg}</span>}
                </div>
              </form>
            )}

            <section style={card} data-testid="terms-versions" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('versions.title')}</h2>
              {!loaded ? <p style={helper}>…</p> : byLocale.length === 0 ? (
                <p style={helper} data-testid="terms-none">{t('versions.none')}</p>
              ) : byLocale.map((g) => (
                <div key={g.locale} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  <strong>{t(`languages.${g.locale}`)}</strong>
                  {/* Only the current version per language; older ones are folded away (they pile up over time). */}
                  {g.versions.filter((d) => !d.retired_at).map((d) => (
                    <div key={d.id} style={{ ...row, justifyContent: 'space-between' }} data-testid={`terms-row-${d.locale}-${d.version}`}>
                      <span>
                        {t('versions.version', { version: d.version })} · {d.title}
                        <span style={{ ...helper, display: 'block' }}>
                          {d.retired_at
                            ? t('versions.retired', { from: fmt(d.published_at), to: fmt(d.retired_at) })
                            : t('versions.current', { from: fmt(d.published_at) })}
                        </span>
                      </span>
                      <span style={row}>
                        <a href={termsPublicUrl(d.storage_path)} target="_blank" rel="noopener noreferrer" className="btn btn-secondary">
                          {t('versions.view')}
                        </a>
                        {canManage && <LegalVersionActions id={d.id} current={!d.retired_at} onDone={load} />}
                      </span>
                    </div>
                  ))}
                  {g.versions.some((d) => d.retired_at) && (
                    <details data-testid={`terms-older-${g.locale}`}>
                      <summary style={{ cursor: 'pointer', fontSize: '14px', color: 'rgb(var(--muted))' }}>
                        {t('versions.older', { n: g.versions.filter((d) => d.retired_at).length })}
                      </summary>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
                        {g.versions.filter((d) => d.retired_at).map((d) => (
                        <div key={d.id} style={{ ...row, justifyContent: 'space-between' }} data-testid={`terms-row-${d.locale}-${d.version}`}>
                          <span>
                            {t('versions.version', { version: d.version })} · {d.title}
                            <span style={{ ...helper, display: 'block' }}>
                              {d.retired_at
                                ? t('versions.retired', { from: fmt(d.published_at), to: fmt(d.retired_at) })
                                : t('versions.current', { from: fmt(d.published_at) })}
                            </span>
                          </span>
                          <span style={row}>
                            <a href={termsPublicUrl(d.storage_path)} target="_blank" rel="noopener noreferrer" className="btn btn-secondary">
                              {t('versions.view')}
                            </a>
                            {canManage && <LegalVersionActions id={d.id} current={!d.retired_at} onDone={load} />}
                          </span>
                        </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </section>

            {loaded && companyId && <ContractTemplateEditor companyId={companyId} canManage={canManage} locale={locale} />}

            {loaded && companyId && canManage && <LawyerReviewPack companyId={companyId} locale={locale} />}
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
