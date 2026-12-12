'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import AddonLocked from '@/components/staff/billing/AddonLocked'

// Request source switch (migration 158): store ad-click ids and utm values with widget requests.
// Off by default, part of the online_booking add-on. Saves company_settings.attribution_enabled
// for the staff member's own company (RLS). Shows the consent line for the website's cookie banner.

const pre: React.CSSProperties = {
  margin: 'var(--space-2) 0 0', padding: 'var(--space-3)', background: 'rgb(var(--surface-alt, var(--surface)))', border: '1px solid rgb(var(--border))',
  borderRadius: 'var(--radius)', fontSize: 12, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
}

export default function WidgetAttributionSetting({ companyId, enabled, webmaster }: {
  companyId: string; enabled: boolean
  /** Webmaster page (159): state comes from the page; saving goes through the link's token. */
  webmaster?: { token: string; attributionOn: boolean }
}) {
  const t = useTranslations('widgetEmbed')
  const supabase = useMemo(() => createClient(), [])
  const [on, setOn] = useState<boolean | null>(webmaster ? webmaster.attributionOn : null)
  // A webmaster link only opens while the company has the add-on.
  const [addon, setAddon] = useState<boolean | null>(webmaster ? true : null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (webmaster) return
    let alive = true
    Promise.all([
      supabase.from('company_settings').select('attribution_enabled').eq('id', companyId).maybeSingle(),
      supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'online_booking' }),
    ]).then(([s, a]) => {
      if (!alive) return
      setOn(!!(s.data as { attribution_enabled?: boolean } | null)?.attribution_enabled)
      setAddon(a.data === true)
    })
    return () => { alive = false }
  }, [supabase, companyId, webmaster])

  const toggle = async (next: boolean) => {
    // Shown at once; put back if the save fails.
    setBusy(true); setFailed(false); setOn(next)
    const { data, error } = webmaster
      ? await supabase.rpc('set_webmaster_attribution', { p_token: webmaster.token, p_on: next })
      : await supabase.from('company_settings').update({ attribution_enabled: next }).eq('id', companyId)
    setBusy(false)
    if (error || (webmaster && data !== true)) { setFailed(true); setOn(!next) }
  }

  if (on === null || addon === null) return null
  return (
    <div data-testid="embed-attribution" data-on={on ? '1' : '0'} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', marginTop: 'var(--space-3)' }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
        <input type="checkbox" checked={on} disabled={!enabled || !addon || busy} data-testid="embed-attribution-toggle"
          onChange={(e) => void toggle(e.target.checked)} />
        {t('attributionLabel')}
      </label>
      {!addon && <AddonLocked addon="online_booking" feature="attribution" variant="inline" testId="embed-attribution-addon" />}
      <p className="helper-text" style={{ margin: 0 }}>{t('attributionGdpr')}</p>
      {failed && <p role="alert" style={{ margin: 0, fontSize: 13, color: 'rgb(var(--danger))' }}>{t('attributionFailed')}</p>}
      {on && (
        <div>
          <p className="helper-text" style={{ margin: 0 }}>{t('attributionConsentHelp')}</p>
          <pre style={pre} data-testid="embed-attribution-consent">{'window.CamperFlow && CamperFlow.consent ? CamperFlow.consent(true) : (window.camperflowConsent = true);'}</pre>
        </div>
      )}
    </div>
  )
}
