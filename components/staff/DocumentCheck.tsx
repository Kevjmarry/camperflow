'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { cleanValue } from '@/lib/onboarding/extractSettings'
import { CHECK_COLUMNS, type CheckRow, type DocSource } from '@/lib/onboarding/consistency'

// "Check my documents against my settings": the company's published T&Cs and contract (and any
// files picked here) compared with its CamperFlow settings. A mismatch can be fixed by taking the
// document's value ("Use …", saved with the manager's own session, scoped by company id) or by
// updating the document.

type Sources = { terms: string | null; contract: string[]; upload: string[] }
const SOURCES: DocSource[] = ['terms', 'contract', 'upload']

export default function DocumentCheck({ companyId, onSaved }: { companyId: string; onSaved?: () => void }) {
  const t = useTranslations('documentCheck')
  const tf = useTranslations('documentImport.fields')
  const supabase = useMemo(() => createClient(), [])
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<CheckRow[] | null>(null)
  const [sources, setSources] = useState<Sources | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const run = async () => {
    setBusy(true); setMsg(null); setRows(null)
    try {
      const body = new FormData()
      for (const f of files) body.append('files', f)
      const res = await fetch('/api/staff/onboarding/check', { method: 'POST', body })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMsg({ ok: false, text: t(res.status === 404 ? 'errors.noDocuments' : res.status === 400 ? 'errors.invalid' : res.status === 503 ? 'errors.notConfigured' : 'errors.failed') })
        return
      }
      setRows(data.rows ?? [])
      setSources(data.sources ?? null)
    } catch {
      setMsg({ ok: false, text: t('errors.failed') })
    } finally {
      setBusy(false)
    }
  }

  const applyValue = async (row: CheckRow, value: string | number) => {
    setMsg(null)
    const clean = cleanValue(row.field, value)
    if (clean === null) { setMsg({ ok: false, text: t('errors.save') }); return }
    const { table, column } = CHECK_COLUMNS[row.field]
    setBusy(true)
    const { data, error } = await supabase.from(table).update({ [column]: clean }).eq('id', companyId).select('id')
    setBusy(false)
    if (error || !data?.length) { setMsg({ ok: false, text: t('errors.save') }); return }
    setRows((rs) => (rs ?? []).map((r) => (r.field === row.field
      ? { ...r, setting: clean, status: Object.values(r.docs).every((d) => String(d!.value) === String(clean)) ? 'match' : 'mismatch' }
      : r)))
    setMsg({ ok: true, text: t('saved', { field: tf(row.field) }) })
    onSaved?.()
  }

  const shown = (v: unknown) => (v === null || v === undefined || v === '' ? t('notSet') : String(v))
  const problems = (rows ?? []).filter((r) => r.status === 'mismatch' || r.status === 'not_set' || r.docsDisagree)
  const matches = (rows ?? []).filter((r) => r.status === 'match' && !r.docsDisagree)
  const silent = (rows ?? []).filter((r) => r.status === 'not_mentioned')

  return (
    <details id="check" className="surface" data-testid="doc-check" style={{ padding: 'var(--space-6)' }}>
      <summary style={{ cursor: 'pointer', fontSize: '18px', fontWeight: 600, color: 'rgb(var(--text))' }}>{t('title')}</summary>
      <p style={{ margin: 'var(--space-2) 0 var(--space-4)', fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help')}</p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
        <button type="button" className="btn btn-primary" onClick={run} disabled={busy} data-testid="doc-check-run">
          {busy && !rows ? t('checking') : t('check')}
        </button>
        <label style={{ fontSize: '13px', color: 'rgb(var(--muted))', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {t('filesLabel')}
          <input type="file" multiple accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
            data-testid="doc-check-files" disabled={busy}
            onChange={(e) => { setFiles(Array.from(e.target.files ?? []).slice(0, 3)); setRows(null); setMsg(null) }} />
        </label>
      </div>

      {rows && sources && (
        <div data-testid="doc-check-results" data-problems={problems.length} style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))' }} data-testid="doc-check-sources">
            {t('checked', { list: [sources.terms, ...sources.contract, ...sources.upload].filter(Boolean).join(' · ') })}
          </p>

          {problems.length === 0
            ? <p style={{ margin: 0, fontSize: '14px', color: 'rgb(var(--success))', fontWeight: 600 }} data-testid="doc-check-ok">{t('allGood')}</p>
            : <p style={{ margin: 0, fontSize: '14px', fontWeight: 600 }}>{t('problemsTitle', { count: problems.length })}</p>}

          {problems.map((r) => (
            <div key={r.field} data-testid={`doc-check-row-${r.field}`} data-status={r.status} data-disagree={r.docsDisagree ? 'true' : 'false'}
              style={{ border: '1.5px solid rgb(var(--danger) / 0.5)', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: '14px' }}>
              <strong>{tf(r.field)}</strong>
              <span>{t('setting', { value: shown(r.setting) })}</span>
              {SOURCES.filter((s) => r.docs[s]).map((s) => (
                <div key={s} style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
                  <span>{t(`source.${s}`, { value: String(r.docs[s]!.value) })}</span>
                  {String(r.docs[s]!.value) !== String(r.setting ?? '') && (
                    <button type="button" className="btn btn-secondary" style={{ fontSize: '13px', padding: '2px 10px' }} disabled={busy}
                      data-testid={`doc-check-use-${r.field}-${s}`} onClick={() => applyValue(r, r.docs[s]!.value)}>
                      {t('use', { value: String(r.docs[s]!.value) })}
                    </button>
                  )}
                  <blockquote style={{ margin: 0, width: '100%', fontSize: '12px', color: 'rgb(var(--muted))', borderLeft: '3px solid rgb(var(--border))', paddingLeft: 8 }}>
                    “{r.docs[s]!.quote}”
                  </blockquote>
                </div>
              ))}
              {r.docsDisagree && <span style={{ color: 'rgb(var(--danger))', fontSize: '13px' }} data-testid={`doc-check-disagree-${r.field}`}>{t('docsDisagree')}</span>}
              {r.status !== 'match' && <span style={{ color: 'rgb(var(--muted))', fontSize: '13px' }}>{t('orUpdate')}</span>}
            </div>
          ))}

          {matches.length > 0 && (
            <details data-testid="doc-check-matches" data-count={matches.length}>
              <summary style={{ cursor: 'pointer', fontSize: '14px' }}>{t('matchesTitle', { count: matches.length })}</summary>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: '14px' }}>
                {matches.map((r) => <li key={r.field} data-testid={`doc-check-match-${r.field}`}>✓ {tf(r.field)}: {shown(r.setting)}</li>)}
              </ul>
            </details>
          )}
          {silent.length > 0 && (
            <p style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--muted))' }} data-testid="doc-check-silent">
              {t('notMentioned', { list: silent.map((r) => tf(r.field)).join(', ') })}
            </p>
          )}
        </div>
      )}
      {msg && <p role="status" data-testid="doc-check-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ margin: 'var(--space-3) 0 0', fontSize: '14px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </details>
  )
}
