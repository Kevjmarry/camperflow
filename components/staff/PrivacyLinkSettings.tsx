'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { TermsLocale } from '@/lib/legal/terms'

// Migration 198, on Terms & conditions: the privacy-policy link per guest language, shown in the
// booking widget next to the T&C checkbox (get_widget_privacy_url). Managers save (RLS); scoped to
// the company. Empty languages fall back to the default language's link.

const URL_RE = /^https:\/\/\S+$/

export default function PrivacyLinkSettings({ companyId, languages }: { companyId: string; languages: TermsLocale[] }) {
  const t = useTranslations('staffTerms')
  const supabase = useMemo(() => createClient(), [])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('company_settings').select('privacy_policy_urls').eq('id', companyId).maybeSingle()
      .then(({ data }) => {
        if (!alive) return
        const raw = (data as { privacy_policy_urls?: Record<string, unknown> } | null)?.privacy_policy_urls ?? {}
        setUrls(Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>)
        setLoaded(true)
      })
    return () => { alive = false }
  }, [supabase, companyId])

  // Languages with a stored link stay listed even if they're no longer guest languages.
  const shown = [...languages, ...Object.keys(urls).filter((l) => !languages.includes(l as TermsLocale))]

  const save = async () => {
    const clean: Record<string, string> = Object.fromEntries(Object.entries(urls).map(([l, v]) => [l, v.trim()] as const).filter(([, v]) => v))
    if (Object.values(clean).some((v) => !URL_RE.test(v) || v.length > 500)) { setMsg({ ok: false, text: t('privacy.errors.url') }); return }
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.from('company_settings').update({ privacy_policy_urls: clean }).eq('id', companyId).select('id')
    setBusy(false)
    setMsg(error || !data?.length ? { ok: false, text: t('privacy.errors.save') } : { ok: true, text: t('privacy.saved') })
  }

  const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
  return (
    <section style={card} id="privacy-links" data-testid="privacy-links" data-loaded={loaded ? 'true' : 'false'}>
      <h2 style={{ margin: 0, fontSize: '18px' }}>{t('privacy.title')}</h2>
      <p style={{ margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }}>{t('privacy.helper')}</p>
      {shown.map((l) => (
        <label key={l} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
          {t(`languages.${l}`)}
          <input className="input" type="url" inputMode="url" placeholder="https://" value={urls[l] ?? ''} disabled={!loaded || busy}
            data-testid={`privacy-url-${l}`} onChange={(e) => { setUrls((u) => ({ ...u, [l]: e.target.value })); setMsg(null) }} />
        </label>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={!loaded || busy} onClick={save} data-testid="privacy-save">{t('privacy.save')}</button>
        {msg && <span role="status" data-testid="privacy-msg" data-ok={msg.ok ? 'true' : 'false'}
          style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
      </div>
    </section>
  )
}
