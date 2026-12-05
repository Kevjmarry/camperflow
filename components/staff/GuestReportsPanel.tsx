'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { GUEST_REPORT_BUCKET, isVehiclePhotos, type ReportKind, type ReportStatus } from '@/lib/guest/reports'

// Guest portal PR 5 (migration 123): what the guest sent from the trip page (problems, out-of-hours
// return, lost items), on the staff booking page and the return checklist. Read-only evidence: the
// guest's text and photos can't be changed. Managers set the status and a reply the guest sees
// (staff_handle_guest_report checks the company and the manager right). Hidden when there is none.

interface Row {
  id: string; kind: ReportKind; status: ReportStatus; details: Record<string, unknown>; photos: string[]
  staff_reply: string | null; handled_at: string | null; created_at: string
}

export default function GuestReportsPanel({ bookingId, companyId, canManage = true }: { bookingId: string; companyId?: string | null; canManage?: boolean }) {
  const t = useTranslations('guestReports')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, { status: ReportStatus; reply: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    let q = supabase.from('guest_reports').select('id, kind, status, details, photos, staff_reply, handled_at, created_at').eq('booking_id', bookingId)
    if (companyId) q = q.eq('company_id', companyId)
    const { data } = await q.order('created_at', { ascending: false })
    const list = (data ?? []) as Row[]
    setRows(list)
    setDrafts(Object.fromEntries(list.map((r) => [r.id, { status: r.status, reply: r.staff_reply ?? '' }])))
    const paths = list.flatMap((r) => r.photos)
    if (paths.length) {
      const { data: signed } = await supabase.storage.from(GUEST_REPORT_BUCKET).createSignedUrls(paths, 3600)
      setUrls(Object.fromEntries((signed ?? []).filter((s) => s.signedUrl).map((s) => [s.path ?? '', s.signedUrl])))
    }
    setLoaded(true)
  }, [supabase, bookingId, companyId])
  useEffect(() => { Promise.resolve().then(load) }, [load])

  const save = async (r: Row) => {
    const d = drafts[r.id]
    setBusy(r.id); setMsg(null)
    const { data, error } = await supabase.rpc('staff_handle_guest_report', { p_id: r.id, p_status: d.status, p_reply: d.reply })
    setBusy(null)
    const res = data as { ok?: boolean; error?: string } | null
    if (error || !res?.ok) { setMsg({ id: r.id, ok: false, text: res?.error === 'forbidden' ? t('managersOnly') : t('saveFailed') }); return }
    setMsg({ id: r.id, ok: true, text: t('saved') })
    await load()
  }

  if (!loaded || rows.length === 0) return null
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const statuses = (k: ReportKind): ReportStatus[] => (k === 'lost_item' ? ['open', 'found', 'not_found'] : ['open', 'handled'])

  return (
    <div className="surface" data-testid="guest-reports" style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <strong style={{ fontSize: 16 }}>{t('title')}</strong>
      {rows.map((r) => {
        const d = r.details
        const draft = drafts[r.id] ?? { status: r.status, reply: '' }
        return (
          <div key={r.id} data-testid="guest-report" data-kind={r.kind} data-status={r.status} data-id={r.id}
            style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong>{t(`kinds.${r.kind}`)}{r.kind === 'problem' && d.urgency === 'need_help' ? ` · ${t('needHelp')}` : ''}</strong>
              <span style={{ color: 'rgb(var(--muted))' }}>{t('sentAt', { when: when(r.created_at) })}</span>
            </div>
            {typeof d.description === 'string' && <span data-testid="guest-report-description">{d.description}</span>}
            {typeof d.where === 'string' && <span>{t('where')}: {d.where}</span>}
            {r.kind === 'self_return' && (
              <span data-testid="guest-report-self-return">
                {t('km')}: {String(d.km ?? '')} · {t('fuel')}: {t(`fuelLevels.${String(d.fuel ?? 'empty')}`)} · {t('keysInBox')}
                {typeof d.note === 'string' && d.note ? ` · ${d.note}` : ''}
              </span>
            )}
            {isVehiclePhotos(r.kind) && typeof d.note === 'string' && d.note && <span data-testid="guest-report-note">{d.note}</span>}
            {r.photos.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} data-testid="guest-report-photos" data-count={r.photos.length}>
                {r.photos.map((p) => urls[p] ? (
                  <a key={p} href={urls[p]} target="_blank" rel="noopener noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL, short-lived */}
                    <img src={urls[p]} alt="" style={{ width: 88, height: 88, objectFit: 'cover', borderRadius: 6, border: '1px solid rgb(var(--border))' }} />
                  </a>
                ) : <span key={p} style={{ width: 88, height: 88, borderRadius: 6, background: 'rgb(var(--border))' }} />)}
              </div>
            )}
            {canManage ? (
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <select className="input" value={draft.status} disabled={busy === r.id} data-testid="guest-report-status"
                  onChange={(e) => setDrafts((all) => ({ ...all, [r.id]: { ...draft, status: e.target.value as ReportStatus } }))} style={{ width: 'auto' }}>
                  {statuses(r.kind).map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
                </select>
                <input className="input" maxLength={1000} placeholder={t('replyPlaceholder')} value={draft.reply} disabled={busy === r.id}
                  data-testid="guest-report-reply" style={{ flex: '1 1 200px' }}
                  onChange={(e) => setDrafts((all) => ({ ...all, [r.id]: { ...draft, reply: e.target.value } }))} />
                <button type="button" className="btn btn-secondary" disabled={busy === r.id} onClick={() => save(r)} data-testid="guest-report-save">{t('save')}</button>
              </div>
            ) : (
              <span>{t(`statuses.${r.status}`)}{r.staff_reply ? ` · ${r.staff_reply}` : ''}</span>
            )}
            {msg?.id === r.id && <span role="status" data-testid="guest-report-msg" data-ok={msg.ok ? 'true' : 'false'}
              style={{ color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
          </div>
        )
      })}
    </div>
  )
}
