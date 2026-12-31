'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { loadEarnings } from '@/lib/finance/bookingTotal'
import { googleAdsCsv, googleAdsRows } from '@/lib/finance/conversionExport'
import { downloadCsv, CONV_NAME_KEY } from '@/components/staff/reports/EarningsReport'
import { hint } from '@/lib/ui/hint'

// Usability audit PR 5 (Kevin 2026-12-31): the Google Ads conversions file is a set-up-once job for
// whoever runs the ads, so it lives with the widget settings, not on the daily Reports page.
// Same file as before (widget analytics step 3): bookings confirmed from widget requests in the
// last 90 days that carry a Google click id; company-scoped reads under RLS.

const muted: React.CSSProperties = { fontSize: 13, color: 'rgb(var(--muted))', margin: 0 }

export default function GoogleAdsExport({ companyId }: { companyId: string }) {
  const t = useTranslations('reports')
  const tHint = useTranslations('hints')
  const supabase = useMemo(() => createClient(), [])
  const [convName, setConvName] = useState(() =>
    (typeof window !== 'undefined' && window.localStorage.getItem(CONV_NAME_KEY)) || 'Confirmed booking')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const exportGoogle = async () => {
    setBusy(true); setMsg(null)
    try {
      window.localStorage.setItem(CONV_NAME_KEY, convName.trim() || 'Confirmed booking')
      // The company's "now" (demo clock aware) and zone, without loading any booking.
      const base = await loadEarnings(supabase, companyId, '', '', [])
      const since = new Date(Date.parse(base.now) - 90 * 86_400_000).toISOString()
      const { data: reqs } = await supabase.from('booking_requests').select('booking_id')
        .eq('company_id', companyId).eq('status', 'confirmed').gte('created_at', since)
        .not('booking_id', 'is', null).not('attribution', 'is', null).limit(1000)
      const ids = ((reqs ?? []) as { booking_id: string }[]).map((r) => r.booking_id)
      const loaded = ids.length ? await loadEarnings(supabase, companyId, '', '', ids) : base
      // A booking cancelled after it was confirmed is no conversion.
      const rows = loaded.rows.filter((r) => r.status !== 'cancelled')
      const n = googleAdsRows(rows, base.now).length
      downloadCsv(`google-ads-conversions-${base.today}.csv`, googleAdsCsv(rows, { conversionName: convName, timeZone: base.timeZone, currency: base.currency, now: base.now }), false)
      setMsg(t('export.done', { n }))
    } catch { setMsg(t('export.failed')) }
    setBusy(false)
  }

  return (
    <div data-testid="ads-export" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <span className="label" style={{ display: 'block' }}>{t('export.googleTitle')}</span>
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          {t('export.conversionName')}
          <input className="input" value={convName} maxLength={100} data-testid="ads-conversion-name"
            onChange={(e) => setConvName(e.target.value)} style={{ width: 220 }} />
        </label>
        <button type="button" className="btn" disabled={busy} data-testid="ads-export-google" {...hint(tHint('exportGoogleAds'))} onClick={() => void exportGoogle()}>
          {t('export.google')}
        </button>
      </div>
      <p style={muted}>{t('export.googleHelp')}</p>
      {msg && <p role="status" style={muted} data-testid="ads-export-msg">{msg}</p>}
    </div>
  )
}
