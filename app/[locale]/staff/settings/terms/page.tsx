'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import PageContainer from '@/components/PageContainer'
import BackLink from '@/components/staff/BackLink'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { TERMS_LOCALES, isTermsLocale, termsPublicUrl, type LegalDocument, type TermsLocale } from '@/lib/legal/terms'
import ContractTemplateEditor from '@/components/staff/ContractTemplateEditor'
import LawyerReviewPack from '@/components/staff/LawyerReviewPack'
import LegalVersionActions from '@/components/staff/LegalVersionActions'
import TermsPublishForm from '@/components/staff/TermsPublishForm'
import PrivacyLinkSettings from '@/components/staff/PrivacyLinkSettings'
import YourDocuments from '@/components/staff/documents/YourDocuments'

// Digital booking flow, Phase 1 (migration 105): "Terms & conditions".
// Kevin 2026-12-14: the one place for documents. Managers upload their T&C and contract in
// "Your documents" (168) at the top; "Show to guests" publishes a T&C PDF as a new version here,
// "Make contract template" fills the editor below. Older versions stay listed and viewable.
// Other staff see the list read-only.
// Contract templates (migration 107) are edited below, in ContractTemplateEditor.

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }

export default function TermsSettingsPage() {
  const t = useTranslations('staffTerms')
  const th = useTranslations('hints')
  const params = useParams()
  const locale = (params.locale as string) || 'en'
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const { company } = useTheme()
  const companyId = company?.id
  // Dates show in the company's time zone, as contracts print them.
  const timeZone = company?.company_timezone || 'Europe/Bratislava'

  const [docs, setDocs] = useState<LegalDocument[]>([])
  const [canManage, setCanManage] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [languages, setLanguages] = useState<TermsLocale[]>([...TERMS_LOCALES])
  const [defaultLanguage, setDefaultLanguage] = useState<TermsLocale>('en')

  const load = useCallback(async () => {
    // A failed check right after a redirect (WebKit) isn't a sign-out: fall back to the stored session.
    const user = (await supabase.auth.getUser()).data.user ?? (await supabase.auth.getSession()).data.session?.user ?? null
    if (!user) { router.replace(`/${locale}/staff/login`); return }
    if (!companyId) return
    const [profileRes, docsRes, langRes] = await Promise.all([
      supabase.from('staff_profiles').select('role, can_manage')
        .eq('auth_user_id', user.id).eq('company_id', companyId).maybeSingle(),
      supabase.from('legal_documents')
        .select('id, locale, version, title, storage_path, sha256, published_at, retired_at')
        .eq('company_id', companyId).eq('kind', 'terms')
        .order('locale').order('version', { ascending: false }),
      supabase.from('company_settings').select('guest_languages_order, default_guest_language')
        .eq('id', companyId).maybeSingle(),
    ])
    if (docsRes.error) setError(docsRes.error.message)
    setCanManage(profileRes.data?.role === 'admin' || profileRes.data?.can_manage === true)
    setDocs((docsRes.data ?? []) as LegalDocument[])
    // The publish form offers the company's guest languages (all T&C languages if none are set).
    const order = ((langRes.data?.guest_languages_order ?? []) as unknown[]).map((l) => String(l).toLowerCase()).filter(isTermsLocale)
    if (order.length) setLanguages(order)
    const def = String(langRes.data?.default_guest_language ?? '').toLowerCase()
    setDefaultLanguage(isTermsLocale(def) ? def : order[0] ?? 'en')
    setLoaded(true)
  }, [supabase, companyId, locale, router])

  useEffect(() => {
    Promise.resolve().then(load)
  }, [load])

  const byLocale = TERMS_LOCALES.map((l) => ({ locale: l, versions: docs.filter((d) => d.locale === l) }))
    .filter((g) => g.versions.length > 0)
  const fmt = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone })

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div><BackLink href={`/${locale}/staff/company`}>{t('back')}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div>
              <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>{t('title')}</h1>
              <p style={helper}>{t('subtitle')}</p>
            </div>
            {error && <p role="alert" data-testid="terms-error" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}

            {loaded && canManage && companyId && (
              <div id="documents" data-testid="terms-documents" style={{ scrollMarginTop: 80 }}>
                <YourDocuments companyId={companyId} onTermsChanged={() => void load()} />
              </div>
            )}

            <section style={card} id="terms-versions" data-testid="terms-versions" data-loaded={loaded ? 'true' : 'false'}>
              <h2 style={{ margin: 0, fontSize: '18px' }}>{t('versions.title')}</h2>
              {loaded && canManage && companyId && (
                <TermsPublishForm companyId={companyId} languages={languages} defaultLanguage={defaultLanguage}
                  docs={docs} timeZone={timeZone} locale={locale} onPublished={() => void load()} />
              )}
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
                        <a href={termsPublicUrl(d.storage_path)} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" {...hint(th('stTermsView'))}>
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
                            <a href={termsPublicUrl(d.storage_path)} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" {...hint(th('stTermsView'))}>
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

            {/* Migration 198: the privacy-policy link next to the T&C checkbox in the widget. */}
            {loaded && canManage && companyId && <PrivacyLinkSettings companyId={companyId} languages={languages} />}

            {loaded && companyId && <ContractTemplateEditor companyId={companyId} canManage={canManage} locale={locale} />}

            {loaded && companyId && canManage && <LawyerReviewPack companyId={companyId} locale={locale} />}
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
