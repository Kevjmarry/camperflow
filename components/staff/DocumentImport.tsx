'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { IMPORT_FIELDS, cleanValue, type ImportField, type Suggestion } from '@/lib/onboarding/extractSettings'

// "Speed up setup": the manager uploads their T&Cs / contract, reviews what was found (each value
// with the sentence it came from) and saves only what they tick. Saving uses the manager's own
// session, scoped by company id, like the Company page itself.

const COMPANY_FIELDS: Partial<Record<ImportField, string>> = {
  company_name: 'name', address: 'address', email: 'email', registration_id: 'registration_id', vat_id: 'vat_id',
}
const SETTINGS_FIELDS: Partial<Record<ImportField, string>> = {
  pickup_time: 'pickup_time', dropoff_time: 'dropoff_time', final_payment_due_days: 'final_payment_due_days',
  driver_min_age: 'driver_min_age', driver_max_age: 'driver_max_age', driver_min_licence_years: 'driver_min_licence_years',
}
const isNote = (f: ImportField) => f.startsWith('note_')

type FileStatus = { name: string; ok: boolean; error?: string }

export default function DocumentImport({ companyId, startOpen = false, onSaved }: {
  companyId: string; startOpen?: boolean; onSaved?: () => void
}) {
  const t = useTranslations('documentImport')
  const supabase = useMemo(() => createClient(), [])
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<Suggestion[] | null>(null)
  const [status, setStatus] = useState<FileStatus[]>([])
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [edited, setEdited] = useState<Record<string, string>>({})
  const [current, setCurrent] = useState<Record<string, unknown>>({})
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const box = useRef<HTMLDetailsElement>(null)

  // Opened from the "Getting started" card (link to #import).
  useEffect(() => {
    if (window.location.hash === '#import' && box.current) { box.current.open = true; box.current.scrollIntoView({ block: 'start' }) }
  }, [])

  useEffect(() => {
    if (!found) return
    let cancelled = false
    void (async () => {
      const [c, s] = await Promise.all([
        supabase.from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle(),
        supabase.from('company_settings')
          .select('pickup_time, dropoff_time, final_payment_due_days, driver_min_age, driver_max_age, driver_min_licence_years')
          .eq('id', companyId).maybeSingle(),
      ])
      if (!cancelled) setCurrent({ ...(c.data ?? {}), ...(s.data ?? {}) })
    })()
    return () => { cancelled = true }
  }, [found, companyId, supabase])

  const read = async () => {
    setBusy(true); setMsg(null); setFound(null)
    try {
      const body = new FormData()
      for (const f of files) body.append('files', f)
      const res = await fetch('/api/staff/onboarding/extract', { method: 'POST', body })
      const data = await res.json().catch(() => ({}))
      setStatus(data.files ?? [])
      if (!res.ok) { setMsg({ ok: false, text: t(res.status === 400 ? 'errors.invalid' : res.status === 503 ? 'errors.notConfigured' : 'errors.failed') }); return }
      const list = (data.suggestions ?? []) as Suggestion[]
      setFound(list)
      setPicked({})
      setEdited(Object.fromEntries(list.map((s) => [s.field, String(s.value)])))
    } catch {
      setMsg({ ok: false, text: t('errors.failed') })
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    setMsg(null)
    const company: Record<string, unknown> = {}
    const settings: Record<string, unknown> = {}
    for (const s of found ?? []) {
      if (isNote(s.field) || !picked[s.field]) continue
      const value = cleanValue(s.field, edited[s.field])
      if (value === null) { setMsg({ ok: false, text: t('errors.value', { field: t(`fields.${s.field}`) }) }); return }
      const col = COMPANY_FIELDS[s.field]
      if (col) company[col] = value
      else settings[SETTINGS_FIELDS[s.field]!] = value
    }
    if (!Object.keys(company).length && !Object.keys(settings).length) { setMsg({ ok: false, text: t('errors.nothing') }); return }
    setBusy(true)
    try {
      if (Object.keys(company).length) {
        const { data, error } = await supabase.from('companies').update(company).eq('id', companyId).select('id')
        if (error || !data?.length) throw error ?? new Error('not saved')
      }
      if (Object.keys(settings).length) {
        const { data, error } = await supabase.from('company_settings').update(settings).eq('id', companyId).select('id')
        if (error || !data?.length) throw error ?? new Error('not saved')
      }
      setMsg({ ok: true, text: t('saved') })
      onSaved?.()
    } catch {
      setMsg({ ok: false, text: t('errors.save') })
    } finally {
      setBusy(false)
    }
  }

  const settingsFound = (found ?? []).filter((s) => !isNote(s.field))
  const notes = (found ?? []).filter((s) => isNote(s.field))
  const shown = (v: unknown) => (v === null || v === undefined || v === '' ? t('empty') : String(v))

  return (
    <details ref={box} id="import" className="surface" open={startOpen} data-testid="doc-import" style={{ padding: 'var(--space-6)' }}>
      <summary style={{ cursor: 'pointer', fontSize: '18px', fontWeight: 600, color: 'rgb(var(--text))' }}>{t('title')}</summary>
      <p style={{ margin: 'var(--space-2) 0 var(--space-4)', fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help')}</p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
        <input type="file" multiple accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
          data-testid="doc-import-files" disabled={busy}
          onChange={(e) => { const chosen = Array.from(e.target.files ?? []).slice(0, 3); setFiles(chosen); setFound(null); setMsg(null) }} />
        <button type="button" className="btn btn-primary" onClick={read} disabled={busy || files.length === 0} data-testid="doc-import-run">
          {busy && !found ? t('reading') : t('read')}
        </button>
      </div>
      <p style={{ margin: '6px 0 0', fontSize: '12px', color: 'rgb(var(--muted))' }}>{t('privacy')}</p>

      {status.some((f) => !f.ok) && (
        <ul data-testid="doc-import-file-errors" style={{ margin: 'var(--space-3) 0 0', fontSize: '13px', color: 'rgb(var(--danger))' }}>
          {status.filter((f) => !f.ok).map((f) => <li key={f.name}>{t(`fileError.${f.error === 'unsupported' ? 'unsupported' : 'unreadable'}`, { name: f.name })}</li>)}
        </ul>
      )}

      {found && (
        <div data-testid="doc-import-results" data-count={found.length} style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {found.length === 0 && <p style={{ margin: 0, fontSize: '14px' }}>{t('noneFound')}</p>}
          {settingsFound.length > 0 && <p style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>{t('foundTitle')}</p>}
          {settingsFound.map((s) => (
            <div key={s.field} data-testid={`doc-import-row-${s.field}`}
              style={{ border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
                <input type="checkbox" checked={!!picked[s.field]} data-testid={`doc-import-pick-${s.field}`}
                  onChange={(e) => setPicked((p) => ({ ...p, [s.field]: e.target.checked }))} />
                {t(`fields.${s.field}`)}
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center', fontSize: '14px' }}>
                <input className="input" value={edited[s.field] ?? ''} data-testid={`doc-import-value-${s.field}`}
                  inputMode={IMPORT_FIELDS[s.field].kind === 'int' ? 'numeric' : undefined}
                  onChange={(e) => setEdited((v) => ({ ...v, [s.field]: e.target.value }))} style={{ maxWidth: 320 }} />
                <span style={{ color: 'rgb(var(--muted))' }}>{t('now', { value: shown(current[COMPANY_FIELDS[s.field] ?? SETTINGS_FIELDS[s.field]!]) })}</span>
              </div>
              <blockquote style={{ margin: 0, fontSize: '12px', color: 'rgb(var(--muted))', borderLeft: '3px solid rgb(var(--border))', paddingLeft: 8 }}>
                “{s.quote}” <span>({s.file})</span>
              </blockquote>
            </div>
          ))}

          {notes.length > 0 && (
            <div data-testid="doc-import-notes">
              <p style={{ margin: '0 0 6px', fontSize: '14px', fontWeight: 600 }}>{t('notesTitle')}</p>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: '14px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {notes.map((s) => (
                  <li key={s.field} data-testid={`doc-import-note-${s.field}`}><strong>{t(`fields.${s.field}`)}:</strong> {String(s.value)}</li>
                ))}
              </ul>
            </div>
          )}

          {settingsFound.length > 0 && (
            <div>
              <button type="button" className="btn btn-primary" onClick={save} disabled={busy} data-testid="doc-import-save">{t('save')}</button>
            </div>
          )}
        </div>
      )}
      {msg && <p role="status" data-testid="doc-import-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ margin: 'var(--space-3) 0 0', fontSize: '14px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </details>
  )
}
