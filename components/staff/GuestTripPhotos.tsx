'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { GUEST_REPORT_BUCKET } from '@/lib/guest/reports'

// Guest portal PR 6a (migration 124): photos the guest shared for marketing, on the staff booking
// page, with the consent they gave (wording, language, when). Withdrawn consent = "don't use", and
// no download. Scoped to the company (RLS + company_id). Hidden when there are none.

interface Row { id: string; path: string; consent_text: string; consent_locale: string; consented_at: string; withdrawn_at: string | null }

export default function GuestTripPhotos({ bookingId, companyId }: { bookingId: string; companyId: string }) {
  const t = useTranslations('guestTripPhotos')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [urls, setUrls] = useState<Record<string, { view: string; download: string }>>({})

  useEffect(() => {
    let alive = true
    ;(async () => {
      const { data } = await supabase.from('guest_trip_photos')
        .select('id, path, consent_text, consent_locale, consented_at, withdrawn_at')
        .eq('booking_id', bookingId).eq('company_id', companyId).order('created_at')
      const list = (data ?? []) as Row[]
      if (!alive) return
      setRows(list)
      const usable = list.filter((r) => !r.withdrawn_at).map((r) => r.path)
      if (usable.length === 0) return
      const bucket = supabase.storage.from(GUEST_REPORT_BUCKET)
      const [view, dl] = await Promise.all([
        bucket.createSignedUrls(usable, 3600),
        bucket.createSignedUrls(usable, 3600, { download: true }),
      ])
      if (!alive) return
      const map: Record<string, { view: string; download: string }> = {}
      for (const v of view.data ?? []) if (v.path && v.signedUrl) map[v.path] = { view: v.signedUrl, download: '' }
      for (const d of dl.data ?? []) if (d.path && d.signedUrl && map[d.path]) map[d.path].download = d.signedUrl
      setUrls(map)
    })()
    return () => { alive = false }
  }, [supabase, bookingId, companyId])

  if (rows.length === 0) return null
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const first = rows[0]

  return (
    <div className="surface" data-testid="guest-trip-photos" data-count={rows.length}
      style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <strong style={{ fontSize: 16 }}>{t('title')}</strong>
      <p style={{ margin: 0, fontSize: 13, color: 'rgb(var(--muted))' }}>
        {t('consentGiven', { when: when(first.consented_at), lang: first.consent_locale.toUpperCase() })} “{first.consent_text}”
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {rows.map((r) => r.withdrawn_at ? (
          <div key={r.id} data-testid="guest-trip-photo" data-withdrawn="true"
            style={{ width: 120, height: 120, borderRadius: 8, border: '1px dashed rgb(var(--danger))', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontSize: 12, color: 'rgb(var(--danger))', padding: 6 }}>
            {t('withdrawn', { when: when(r.withdrawn_at) })}
          </div>
        ) : (
          <div key={r.id} data-testid="guest-trip-photo" data-withdrawn="false" style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'center' }}>
            {urls[r.path] ? (
              // eslint-disable-next-line @next/next/no-img-element -- signed storage URL, short-lived
              <img src={urls[r.path].view} alt="" style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8, border: '1px solid rgb(var(--border))' }} />
            ) : <span style={{ width: 120, height: 120, borderRadius: 8, background: 'rgb(var(--border))' }} />}
            {urls[r.path]?.download && <a href={urls[r.path].download} data-testid="guest-trip-photo-download" style={{ fontSize: 12 }}>{t('download')}</a>}
          </div>
        ))}
      </div>
    </div>
  )
}
