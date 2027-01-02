'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { supportSwitch, type SupportStatus } from '@/lib/staff/supportSwitch'
import { hint } from '@/lib/ui/hint'

// Support access (migration 232). Only CamperFlow support people see this:
// - inside a customer company: a yellow line "You're in Alpine as CamperFlow support · Leave";
// - at home: a short line with a link to the Support page.
// Everyone else gets nothing (support_status says is_agent false). Asked once per page load.

let statusOnce: Promise<SupportStatus | null> | null = null

export default function SupportBanner() {
  const t = useTranslations('support')
  const tHint = useTranslations('hints')
  const locale = useLocale()
  const pathname = usePathname()
  const supabase = useMemo(() => createClient(), [])
  const [s, setS] = useState<SupportStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    statusOnce ??= Promise.resolve(supabase.rpc('support_status')).then(({ data, error }) => (error ? null : (data as SupportStatus)), () => { statusOnce = null; return null })
    statusOnce.then((v) => { if (alive) setS(v) })
    return () => { alive = false }
  }, [supabase])

  if (!s?.is_agent) return null
  const inside = !!s.in_company_id
  if (!inside && pathname?.endsWith('/staff/support')) return null

  const leave = async () => {
    setBusy(true); setError(null)
    const r = await supportSwitch(supabase, { leave: true })
    if (!r.ok) { setBusy(false); setError(r.error === 'unsynced' ? t('unsynced') : t('failed')); return }
    window.location.href = `/${locale}/staff/support`
  }

  return (
    <div role="status" data-testid="support-banner" data-inside={inside ? 'true' : 'false'}
      style={{ margin: 'var(--space-2) auto', maxWidth: 1400, width: 'calc(100% - 2 * var(--space-3))', padding: 'var(--space-2) var(--space-3)',
        background: inside ? 'rgb(var(--warning) / 0.18)' : 'rgb(var(--brand) / 0.08)', border: `1px solid rgb(${inside ? 'var(--warning)' : 'var(--brand)'} / 0.5)`,
        borderRadius: 'var(--radius)', display: 'flex', gap: 'var(--space-3)', alignItems: 'center', flexWrap: 'wrap', fontSize: 14, boxSizing: 'border-box' }}>
      <span style={{ flex: '1 1 220px', fontWeight: inside ? 600 : 400 }}>
        {inside ? t('banner.inside', { company: s.in_company_name ?? '' }) : t('banner.home', { name: s.display_name ?? '' })}
      </span>
      {error && <span role="alert" style={{ color: 'rgb(var(--error))', fontSize: 13 }}>{error}</span>}
      {inside ? (
        <button type="button" className="btn btn-secondary" onClick={leave} disabled={busy} data-testid="support-leave" {...hint(tHint('supportLeave'))} style={{ fontSize: 13, padding: '6px 12px' }}>
          {t('banner.leave')}
        </button>
      ) : (
        <Link href={`/${locale}/staff/support`} className="btn btn-primary" data-testid="support-page-link" {...hint(tHint('stSupportPage'))} style={{ fontSize: 13, padding: '6px 12px', textDecoration: 'none' }}>
          {t('banner.open')}
        </Link>
      )}
    </div>
  )
}
