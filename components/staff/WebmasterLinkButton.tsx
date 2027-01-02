'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import WhatsAppLink from '@/components/WhatsAppLink'
import { hint } from '@/lib/ui/hint'

// "Send to my webmaster" (159): makes a secret link to the website-setup page (embed code,
// analytics options, cookie-banner line, source-tracking switch). The link is shown once, works
// 14 days and can be cancelled here. Managers only (the database checks it again).

type Audience = 'both' | 'site' | 'ads'
const AUDIENCES: Audience[] = ['both', 'site', 'ads']

type LiveLink = { id: string; created_at: string; expires_at: string; last_used_at: string | null }

const small: React.CSSProperties = { fontSize: '13px', padding: '6px 12px' }
const muted: React.CSSProperties = { fontSize: '13px', color: 'rgb(var(--muted))', margin: 0 }

export default function WebmasterLinkButton() {
  const t = useTranslations('webmasterLink')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [url, setUrl] = useState<string | null>(null)
  const [links, setLinks] = useState<LiveLink[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  // One link; the tag on the end picks what the person sees (none = website + ads).
  const [audience, setAudience] = useState<Audience>('both')

  useEffect(() => {
    let alive = true
    supabase.rpc('list_webmaster_links').then(({ data }) => { if (alive) setLinks((data ?? []) as LiveLink[]) })
    return () => { alive = false }
  }, [supabase, version])

  const create = useCallback(async () => {
    setBusy(true); setMsg(null)
    const { data, error } = await supabase.rpc('create_webmaster_link')
    setBusy(false)
    const row = (Array.isArray(data) ? data[0] : data) as { token: string } | null
    if (error || !row?.token) { setMsg(error?.message.includes('too many') ? t('tooMany') : t('failed')); return }
    setUrl(`${window.location.origin}/${locale}/webmaster/${row.token}`)
    setVersion((v) => v + 1)
  }, [supabase, locale, t])

  const revoke = async (id: string) => {
    setBusy(true)
    await supabase.rpc('revoke_webmaster_link', { p_id: id })
    setBusy(false)
    setVersion((v) => v + 1)
  }

  const copy = async () => {
    if (!url) return
    try { await navigator.clipboard.writeText(shareUrl); setMsg(t('copied')) } catch { setMsg(t('copyFailed')) }
  }

  const shareUrl = url ? (audience === 'both' ? url : `${url}?for=${audience}`) : ''
  const message = url ? t(audience === 'site' ? 'messageSite' : audience === 'ads' ? 'messageAds' : 'message', { url: shareUrl }) : ''
  const date = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })

  return (
    <div data-testid="webmaster-link" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <div>
        <button type="button" className="btn btn-primary" disabled={busy} data-testid="webmaster-link-create" {...hint(tHint('webmasterCreate'))} onClick={() => void create()} style={small}>
          {t('button')}
        </button>
      </div>
      <p style={muted}>{t('help')}</p>
      {url && (
        <div data-testid="webmaster-link-result" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)' }}>
          <p style={{ ...muted, color: 'rgb(var(--text))' }}>{t('onceOnly')}</p>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
            {t('audience')}
            <select className="input" value={audience} data-testid="webmaster-link-audience" onChange={(e) => setAudience(e.target.value as Audience)} style={{ maxWidth: 320 }}>
              {AUDIENCES.map((a) => <option key={a} value={a}>{t(`audiences.${a}`)}</option>)}
            </select>
          </label>
          <input className="input" readOnly value={shareUrl} data-testid="webmaster-link-url" onFocus={(e) => e.currentTarget.select()} style={{ fontFamily: 'monospace', fontSize: 12 }} />
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="btn btn-secondary" data-testid="webmaster-link-copy" {...hint(tHint('webmasterCopy'))} onClick={() => void copy()} style={small}>{t('copy')}</button>
            <a className="btn btn-secondary" data-testid="webmaster-link-email" {...hint(tHint('stWebmasterEmail'))} style={{ ...small, textDecoration: 'none' }}
              href={`mailto:?subject=${encodeURIComponent(t('subject'))}&body=${encodeURIComponent(message)}`}>{t('email')}</a>
            <WhatsAppLink href={`https://wa.me/?text=${encodeURIComponent(message)}`} testId="webmaster-link-whatsapp">{t('whatsapp')}</WhatsAppLink>
          </div>
        </div>
      )}
      {msg && <p role="status" style={muted} data-testid="webmaster-link-msg">{msg}</p>}
      {links.length > 0 && (
        <div data-testid="webmaster-link-list" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
          <strong style={{ fontSize: 13 }}>{t('liveTitle')}</strong>
          {links.map((l) => (
            <div key={l.id} data-testid="webmaster-link-live" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ flex: 1, minWidth: 180 }}>
                {t('liveLine', { created: date(l.created_at), expires: date(l.expires_at) })}
                {l.last_used_at ? ` · ${t('opened', { date: date(l.last_used_at) })}` : ` · ${t('notOpened')}`}
              </span>
              <button type="button" className="btn btn-secondary" disabled={busy} data-testid="webmaster-link-revoke" {...hint(tHint('webmasterRevoke'))} onClick={() => void revoke(l.id)} style={small}>{t('revoke')}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
