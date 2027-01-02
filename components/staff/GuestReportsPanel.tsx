'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { GUEST_REPORT_BUCKET, isVehiclePhotos, type ReportKind, type ReportStatus } from '@/lib/guest/reports'
import WhatsAppLink from '@/components/WhatsAppLink'
import { whatsappLink } from '@/lib/customers/whatsapp'
import { hint } from '@/lib/ui/hint'

// Guest portal PR 5 (migration 123): what the guest sent from the trip page (problems, out-of-hours
// return, lost items), on the staff booking page and the return checklist. Read-only evidence: the
// guest's text and photos can't be changed. Managers set the status and a reply the guest sees
// (staff_handle_guest_report checks the company and the manager right). Hidden when there is none.
// Usability PR 4 (Kevin 2026-12-31): one primary "Mark handled" (lost items: Found / Not found), the
// reply stays optional; WhatsApp and Call the guest; "Add to van issues" makes a vehicle_issues row
// (company and van of the booking, RLS checks the van is the staff member's company).

interface Row {
  id: string; kind: ReportKind; status: ReportStatus; details: Record<string, unknown>; photos: string[]
  staff_reply: string | null; handled_at: string | null; created_at: string
}

export default function GuestReportsPanel({ bookingId, companyId, canManage = true, vehicleId, guestPhone, guestName, bookingNumber, onOpenReports }: {
  bookingId: string; companyId?: string | null; canManage?: boolean
  /** The booking's van: "Add to van issues" needs it (disabled without). Undefined = the button is not offered. */
  vehicleId?: string | null
  /** For WhatsApp and Call (null for a don't-contact client). */
  guestPhone?: string | null
  guestName?: string
  bookingNumber?: string
  /** How many reports are still open, after each load (the booking page then shows the panel on top). */
  onOpenReports?: (open: number) => void
}) {
  const t = useTranslations('guestReports')
  const th = useTranslations('hints')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [rows, setRows] = useState<Row[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, { status: ReportStatus; reply: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  // Reports already on the van's issue list (same booking, same title), so the button is not pressed twice.
  const [issued, setIssued] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    let q = supabase.from('guest_reports').select('id, kind, status, details, photos, staff_reply, handled_at, created_at').eq('booking_id', bookingId)
    if (companyId) q = q.eq('company_id', companyId)
    const { data } = await q.order('created_at', { ascending: false })
    const list = (data ?? []) as Row[]
    setRows(list)
    setDrafts(Object.fromEntries(list.map((r) => [r.id, { status: r.status, reply: r.staff_reply ?? '' }])))
    onOpenReports?.(list.filter((r) => r.status === 'open').length)
    if (vehicleId && companyId && list.length) {
      const { data: vi } = await supabase.from('vehicle_issues').select('title').eq('company_id', companyId).eq('vehicle_id', vehicleId).eq('booking_id', bookingId)
      const titles = new Set(((vi ?? []) as { title: string | null }[]).map((x) => x.title ?? ''))
      setIssued(new Set(list.filter((r) => titles.has(issueTitle(r))).map((r) => r.id)))
    }
    const paths = list.flatMap((r) => r.photos)
    if (paths.length) {
      const { data: signed } = await supabase.storage.from(GUEST_REPORT_BUCKET).createSignedUrls(paths, 3600)
      setUrls(Object.fromEntries((signed ?? []).filter((s) => s.signedUrl).map((s) => [s.path ?? '', s.signedUrl])))
    }
    setLoaded(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- onOpenReports and issueTitle are stable enough: a load per booking
  }, [supabase, bookingId, companyId, vehicleId])
  useEffect(() => { Promise.resolve().then(load) }, [load])

  /** The van issue's title: the guest's own words (first line, 120 characters), else the report kind. */
  function issueTitle(r: Row): string {
    const d = r.details
    const text = (typeof d.description === 'string' && d.description.trim()) || (typeof d.note === 'string' && d.note.trim()) || t(`kinds.${r.kind}`)
    const line = text.split(/\r?\n/)[0].trim()
    return line.length > 120 ? `${line.slice(0, 117)}…` : line
  }

  const save = async (r: Row, status: ReportStatus) => {
    const d = drafts[r.id] ?? { status: r.status, reply: '' }
    setBusy(r.id); setMsg(null)
    const { data, error } = await supabase.rpc('staff_handle_guest_report', { p_id: r.id, p_status: status, p_reply: d.reply })
    setBusy(null)
    const res = data as { ok?: boolean; error?: string } | null
    if (error || !res?.ok) { setMsg({ id: r.id, ok: false, text: res?.error === 'forbidden' ? t('managersOnly') : t('saveFailed') }); return }
    setMsg({ id: r.id, ok: true, text: t('saved') })
    await load()
  }

  const addIssue = async (r: Row) => {
    if (!vehicleId || !companyId) return
    setBusy(r.id); setMsg(null)
    const d = r.details
    const text = [typeof d.description === 'string' ? d.description : '', typeof d.where === 'string' && d.where ? `${t('where')}: ${d.where}` : '',
      typeof d.note === 'string' ? d.note : ''].filter(Boolean).join('\n')
    const { error } = await supabase.from('vehicle_issues').insert({
      company_id: companyId, vehicle_id: vehicleId, booking_id: bookingId, source_booking_id: bookingId,
      title: issueTitle(r), description: `${t('issueSource', { number: bookingNumber ?? '' })}${text ? `\n${text}` : ''}`.slice(0, 2000),
      severity: r.kind === 'problem' && d.urgency === 'need_help' ? 'high' : 'low', blocking: false, resolved: false,
    })
    setBusy(null)
    if (error) { setMsg({ id: r.id, ok: false, text: t('issueFailed') }); return }
    setIssued((s) => new Set(s).add(r.id))
    setMsg({ id: r.id, ok: true, text: t('issueAdded') })
  }

  if (!loaded || rows.length === 0) return null
  const first = (guestName ?? '').replace(/^(\[\?\]|\?)\s*/, '').trim().split(/\s+/)[0] ?? ''
  const wa = whatsappLink(guestPhone, t('whatsappGreeting', { name: first, number: bookingNumber ?? '' }))
  const tel = (guestPhone ?? '').replace(/[^\d+]/g, '')
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <div className="surface" data-testid="guest-reports" style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 16 }}>{t('title')}</strong>
        {(wa || tel) && (
          <span style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            {wa && <WhatsAppLink href={wa} size="sm" testId="guest-report-whatsapp">WhatsApp</WhatsAppLink>}
            {tel && <a href={`tel:${tel}`} className="btn btn-secondary" data-testid="guest-report-call"
              style={{ fontSize: 13, minHeight: 36, padding: '4px 12px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>📞 {t('call')}</a>}
          </span>
        )}
      </div>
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
                  <a key={p} href={urls[p]} target="_blank" rel="noopener noreferrer" {...hint(th('bkPhotoOpen'))}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- signed storage URL, short-lived */}
                    <img src={urls[p]} alt="" style={{ width: 88, height: 88, objectFit: 'cover', borderRadius: 6, border: '1px solid rgb(var(--border))' }} />
                  </a>
                ) : <span key={p} style={{ width: 88, height: 88, borderRadius: 6, background: 'rgb(var(--border))' }} />)}
              </div>
            )}
            {canManage ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {r.status !== 'open' && <span data-testid="guest-report-state">{t(`statuses.${r.status}`)}{r.handled_at ? ` · ${when(r.handled_at)}` : ''}</span>}
                <input className="input" maxLength={1000} placeholder={t('replyOptional')} value={draft.reply} disabled={busy === r.id}
                  data-testid="guest-report-reply"
                  onChange={(e) => setDrafts((all) => ({ ...all, [r.id]: { ...draft, reply: e.target.value } }))} />
                <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                  {r.kind === 'lost_item' ? (
                    <>
                      <button type="button" className={r.status === 'open' ? 'btn btn-primary' : 'btn btn-secondary'} disabled={busy === r.id}
                        onClick={() => save(r, 'found')} data-testid="guest-report-found" {...hint(th('bkReportFound'))}>{t('markFound')}</button>
                      <button type="button" className="btn btn-secondary" disabled={busy === r.id}
                        onClick={() => save(r, 'not_found')} data-testid="guest-report-not-found" {...hint(th('bkReportNotFound'))}>{t('markNotFound')}</button>
                    </>
                  ) : r.status === 'open' ? (
                    <button type="button" className="btn btn-primary" disabled={busy === r.id}
                      onClick={() => save(r, 'handled')} data-testid="guest-report-handled" {...hint(th('bkReportHandled'))}>{t('markHandled')}</button>
                  ) : (
                    <button type="button" className="btn btn-secondary" disabled={busy === r.id}
                      onClick={() => save(r, r.status)} data-testid="guest-report-save">{t('saveReply')}</button>
                  )}
                  {vehicleId !== undefined && (
                    <button type="button" className="btn btn-secondary" disabled={busy === r.id || !vehicleId || issued.has(r.id)}
                      title={!vehicleId ? t('issueNoVan') : undefined} data-testid="guest-report-add-issue" {...hint(th('bkReportAddIssue'))} data-added={issued.has(r.id) ? 'true' : 'false'}
                      onClick={() => void addIssue(r)}>{issued.has(r.id) ? `✓ ${t('issueOnList')}` : t('addIssue')}</button>
                  )}
                </div>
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
