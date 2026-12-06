'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { FUEL_LEVELS, MAX_PHOTOS, MIN_PHOTOS, isVehiclePhotos, uploadGuestPhotos, type ReportKind } from '@/lib/guest/reports'

// Guest portal PR 5 (migration 123): one form per kind (problem, out-of-hours return, lost item).
// Photos go up through single-use tickets (no guest account); the report is checked again in
// guest_submit_report(). Once sent it can't be changed.

const ERRORS = ['closed', 'invalid_input', 'too_many', 'already_sent', 'photos', 'upload', 'not_found', 'disabled']

export default function GuestReportForm({ code, token, kind }: { code: string; token: string; kind: ReportKind }) {
  const t = useTranslations('guestPortal.reports')
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [files, setFiles] = useState<File[]>([])
  const [description, setDescription] = useState('')
  const [urgency, setUrgency] = useState<'can_drive' | 'need_help'>('can_drive')
  const [where, setWhere] = useState('')
  const [km, setKm] = useState('')
  const [fuel, setFuel] = useState('')
  const [keys, setKeys] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const max = MAX_PHOTOS[kind], min = MIN_PHOTOS[kind]
  const p = `report-${kind}`

  const addFiles = (list: FileList | null) => {
    if (!list) return
    const picked = Array.from(list) // copy now: the input is cleared right after, which empties the live FileList
    setFiles((f) => [...f, ...picked].slice(0, max))
    setMsg(null)
  }

  const valid = () => {
    if (files.length < min) return t('errors.minPhotos', { count: min })
    if (kind === 'problem' && description.trim().length < 5) return t('errors.description')
    if (kind === 'lost_item' && description.trim().length < 3) return t('errors.description')
    if (kind === 'self_return' && (!/^[0-9]{1,7}$/.test(km.trim()) || !fuel || !keys)) return t('errors.selfReturn')
    return null
  }

  const submit = async () => {
    const problem = valid()
    if (problem) { setMsg({ ok: false, text: problem }); return }
    setBusy(true); setMsg(null)
    const up = await uploadGuestPhotos(supabase, code, token, kind, files)
    if ('error' in up) {
      setBusy(false)
      setMsg({ ok: false, text: t(`errors.${ERRORS.includes(up.error) ? up.error : 'generic'}`) })
      return
    }
    const details = kind === 'problem' ? { urgency, description: description.trim() }
      : kind === 'lost_item' ? { description: description.trim(), where: where.trim() }
      : isVehiclePhotos(kind) ? { note: note.trim() }
      : { km: km.trim(), fuel, keys_in_box: true, note: note.trim() }
    const { data, error } = await supabase.rpc('guest_submit_report', {
      p_code: code, p_token: token, p_kind: kind, p_details: details, p_photos: up.paths,
    })
    setBusy(false)
    const r = data as { ok?: boolean; error?: string } | null
    if (error || !r?.ok) {
      setMsg({ ok: false, text: t(`errors.${r?.error && ERRORS.includes(r.error) ? r.error : 'generic'}`) })
      return
    }
    setMsg({ ok: true, text: t(`sent.${kind}`) })
    setFiles([]); setDescription(''); setWhere(''); setKm(''); setFuel(''); setKeys(false); setNote('')
    router.refresh()
  }

  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }

  return (
    <div data-testid={`${p}-form`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {kind === 'problem' && (
        <div role="radiogroup" style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          {(['can_drive', 'need_help'] as const).map((u) => (
            <label key={u} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
              <input type="radio" name={`${p}-urgency`} checked={urgency === u} onChange={() => setUrgency(u)} data-testid={`${p}-urgency-${u}`} />
              {t(`urgency.${u}`)}
            </label>
          ))}
        </div>
      )}

      {(kind === 'problem' || kind === 'lost_item') && (
        <label style={label}>{kind === 'problem' ? t('fields.problem') : t('fields.lostWhat')}
          <textarea className="input" rows={3} maxLength={kind === 'problem' ? 2000 : 1000} value={description}
            onChange={(e) => setDescription(e.target.value)} data-testid={`${p}-description`} />
        </label>
      )}
      {kind === 'lost_item' && (
        <label style={label}>{t('fields.lostWhere')}
          <input className="input" maxLength={200} value={where} onChange={(e) => setWhere(e.target.value)} data-testid={`${p}-where`} />
        </label>
      )}

      {kind === 'self_return' && (
        <>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <label style={label}>{t('fields.km')}
              <input className="input" inputMode="numeric" maxLength={7} value={km} onChange={(e) => setKm(e.target.value)}
                data-testid={`${p}-km`} style={{ width: 140 }} />
            </label>
            <label style={label}>{t('fields.fuel')}
              <select className="input" value={fuel} onChange={(e) => setFuel(e.target.value)} data-testid={`${p}-fuel`}>
                <option value="">–</option>
                {FUEL_LEVELS.map((f) => <option key={f} value={f}>{t(`fuel.${f}`)}</option>)}
              </select>
            </label>
          </div>
          <label style={label}>{t('fields.note')}
            <textarea className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} data-testid={`${p}-note`} />
          </label>
        </>
      )}

      {isVehiclePhotos(kind) && (
        <label style={label}>{t('fields.vehicleNote')}
          <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-testid={`${p}-note`} />
        </label>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: 14 }}>
          {kind === 'self_return' || isVehiclePhotos(kind) ? t('photos.selfReturn', { min, max }) : t('photos.optional', { max })}
        </span>
        <input type="file" accept="image/*" multiple disabled={busy || files.length >= max}
          onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} data-testid={`${p}-photos`} />
        {files.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }} data-testid={`${p}-photo-list`} data-count={files.length}>
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>
                {f.name}{' '}
                <button type="button" onClick={() => setFiles((all) => all.filter((_, j) => j !== i))} disabled={busy}
                  style={{ background: 'none', border: 0, color: 'rgb(var(--brand))', cursor: 'pointer', fontSize: 12 }}>
                  {t('photos.remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {kind === 'self_return' && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14 }}>
          <input type="checkbox" checked={keys} onChange={(e) => setKeys(e.target.checked)} data-testid={`${p}-keys`} style={{ marginTop: 3 }} />
          {t('fields.keys')}
        </label>
      )}

      <div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={submit} data-testid={`${p}-submit`}>
          {busy ? t('sending') : t(`submit.${kind}`)}
        </button>
      </div>
      {msg && <span role="status" data-testid={`${p}-msg`} data-ok={msg.ok ? 'true' : 'false'}
        style={{ fontSize: 14, color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</span>}
    </div>
  )
}
