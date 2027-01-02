'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { TERMS_LOCALES, isTermsLocale, type TermsLocale } from '@/lib/legal/terms'
import LegalVersionActions from '@/components/staff/LegalVersionActions'
import { CONTRACT_BOXES, CONTRACT_FIELDS, FIELD_GROUPS } from '@/lib/contracts/fields'
import { checkTemplate, EXTRAS_TABLE, EQUIPMENT_TABLE, type TemplateProblem } from '@/lib/contracts/template'
import { hint } from '@/lib/ui/hint'

// Digital contracts (migrations 107/108): managers write the contract template per type (individual /
// company) and language, preview it as a PDF with a made-up booking, and publish it as a new
// version. Published versions never change; older ones stay listed.

type Variant = 'individual' | 'company'
interface TemplateRow {
  id: string
  variant: Variant
  locale: TermsLocale
  version: number
  title: string
  template_body: string
  published_at: string
  retired_at: string | null
}

const helper: React.CSSProperties = { margin: 0, color: 'rgb(var(--muted))', fontSize: '14px' }
const card: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', border: '1px solid rgb(var(--border))', borderRadius: '12px' }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }
const chip: React.CSSProperties = { fontFamily: 'monospace', fontSize: '12px', padding: '2px 6px', borderRadius: '6px', border: '1px solid rgb(var(--border))', background: 'transparent', cursor: 'pointer', color: 'rgb(var(--text))' }

export default function ContractTemplateEditor({ companyId, canManage, locale }: { companyId: string; canManage: boolean; locale: string }) {
  const t = useTranslations('staffContracts')
  const tHint = useTranslations('hints')
  const tl = useTranslations('staffTerms')
  const supabase = useMemo(() => createClient(), [])
  const area = useRef<HTMLTextAreaElement>(null)
  // "Open in editor" (on a published version below) scrolls up to the editor and highlights it.
  const editorBox = useRef<HTMLDivElement>(null)
  const [highlight, setHighlight] = useState(false)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current) }, [])

  const [rows, setRows] = useState<TemplateRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [variant, setVariant] = useState<Variant>('individual')
  const [docLocale, setDocLocale] = useState<TermsLocale>('sk')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState<'' | 'preview' | 'publish'>('')
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [problems, setProblems] = useState<TemplateProblem[]>([])
  const [defaults, setDefaults] = useState({ mode: 'tablet', modeCompany: 'tablet' })
  const [codes, setCodes] = useState<string[]>([])
  const [defaultsMsg, setDefaultsMsg] = useState('')

  const load = useCallback(async () => {
    const { data: ch } = await supabase
      .from('booking_charges').select('contract_code').eq('company_id', companyId).not('contract_code', 'is', null).order('contract_code')
    setCodes((ch ?? []).map((c) => c.contract_code as string))
    const { data: cs } = await supabase
      .from('company_settings')
      .select('contract_signing_mode, contract_signing_mode_company')
      .eq('id', companyId).maybeSingle()
    if (cs) setDefaults({
      mode: cs.contract_signing_mode === 'paper' ? 'paper' : 'tablet',
      modeCompany: cs.contract_signing_mode_company === 'paper' ? 'paper' : 'tablet',
    })
    const { data, error: e } = await supabase
      .from('legal_documents')
      .select('id, variant, locale, version, title, template_body, published_at, retired_at')
      .eq('company_id', companyId).eq('kind', 'contract')
      .order('variant').order('locale').order('version', { ascending: false })
    if (e) setError(e.message)
    setRows((data ?? []) as TemplateRow[])
    setLoaded(true)
    return (data ?? []) as TemplateRow[]
  }, [supabase, companyId])

  // Open the current version of the chosen type and language in the editor.
  const openCurrent = useCallback((all: TemplateRow[], v: Variant, l: TermsLocale) => {
    const cur = all.find((r) => r.variant === v && r.locale === l && !r.retired_at)
    setTitle(cur?.title ?? '')
    setBody(cur?.template_body ?? '')
    setProblems([])
    setMsg('')
  }, [])

  // "Make my contract template from this" (Your documents): open the draft made from the company's
  // own contract. Nothing is published until the manager previews it and clicks Publish.
  const draftApplied = useRef(false)
  const applyDraft = useCallback((): boolean => {
    let draft: { body?: unknown; locale?: unknown; title?: unknown } | null = null
    try { draft = JSON.parse(sessionStorage.getItem('cf:contract-draft') ?? 'null'); sessionStorage.removeItem('cf:contract-draft') } catch { draft = null }
    if (!draft || typeof draft.body !== 'string' || !draft.body) return false
    const l = isTermsLocale(draft.locale) ? draft.locale : 'sk'
    setVariant('individual'); setDocLocale(l)
    setTitle(typeof draft.title === 'string' ? draft.title.slice(0, 200) : '')
    setBody(draft.body); setProblems([]); setError(''); setMsg(t('draftLoaded'))
    draftApplied.current = true
    requestAnimationFrame(() => document.getElementById('contracts')?.scrollIntoView({ block: 'start' }))
    return true
  }, [t])

  useEffect(() => {
    Promise.resolve().then(load).then((all) => {
      // A draft that arrived while this first load ran (same page) must not be wiped by it.
      if (!applyDraft() && !draftApplied.current) openCurrent(all, 'individual', 'sk')
    })
  }, [load, openCurrent, applyDraft])

  // Your documents sits on the same page (Terms & contracts), so the editor is already open when a
  // draft is made: it says so with an event instead of a fresh page load.
  useEffect(() => {
    const onDraft = () => { applyDraft() }
    window.addEventListener('cf:contract-draft', onDraft)
    return () => window.removeEventListener('cf:contract-draft', onDraft)
  }, [applyDraft])

  function choose(v: Variant, l: TermsLocale) {
    setVariant(v)
    setDocLocale(l)
    openCurrent(rows, v, l)
  }

  function openVersion(d: TemplateRow) {
    setVariant(d.variant); setDocLocale(d.locale); setTitle(d.title); setBody(d.template_body); setProblems([]); setError('')
    setMsg(t('opened', { version: d.version }))
    setHighlight(true)
    if (highlightTimer.current) clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlight(false), 3000)
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    requestAnimationFrame(() => {
      editorBox.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
      area.current?.focus({ preventScroll: true })
    })
  }

  function insert(text: string) {
    const el = area.current
    if (!el) { setBody((b) => b + text); return }
    const start = el.selectionStart ?? body.length
    const end = el.selectionEnd ?? body.length
    const next = body.slice(0, start) + text + body.slice(end)
    setBody(next)
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = start + text.length })
  }

  async function preview() {
    setError('')
    setBusy('preview')
    // Open the tab now (popup blockers allow it only straight from the click).
    const tab = window.open('', '_blank')
    try {
      const res = await fetch('/api/staff/legal/contracts/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locale: docLocale, body, variant }),
      })
      if (!res.ok) { tab?.close(); setError(t('errors.preview')); return }
      const url = URL.createObjectURL(await res.blob())
      if (tab) tab.location.href = url
      else window.location.href = url
    } catch {
      tab?.close()
      setError(t('errors.preview'))
    } finally {
      setBusy('')
    }
  }

  async function publish() {
    setError('')
    setMsg('')
    const found = checkTemplate(body, { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES, codes })
    setProblems(found)
    if (!title.trim()) { setError(t('errors.title')); return }
    if (found.length) return
    setBusy('publish')
    try {
      const res = await fetch('/api/staff/legal/contracts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variant, locale: docLocale, title: title.trim(), body }),
      })
      const out = (await res.json().catch(() => ({}))) as { version?: number; unchanged?: boolean; problems?: TemplateProblem[] }
      if (!res.ok) {
        if (out.problems) setProblems(out.problems)
        else setError(t('errors.generic'))
        return
      }
      setMsg(out.unchanged ? t('unchanged', { version: out.version ?? 1 }) : t('published', { version: out.version ?? 1 }))
      await load()
    } catch {
      setError(t('errors.generic'))
    } finally {
      setBusy('')
    }
  }

  async function saveDefaults() {
    setError('')
    setDefaultsMsg('')
    const { data, error: e } = await supabase
      .from('company_settings')
      .update({
        contract_signing_mode: defaults.mode,
        contract_signing_mode_company: defaults.modeCompany,
      })
      .eq('id', companyId)
      .select('id')
    if (e || !data?.length) { setError(t('errors.generic')); return }
    setDefaultsMsg(t('defaults.saved'))
  }

  const problemText = (p: TemplateProblem) =>
    p.code === 'length' ? t('problems.length')
      : p.code === 'missing_signature' ? t('problems.missing_signature', { key: `{{signature:${p.key}}}` })
        : p.code === 'unknown_field' ? t('problems.unknown_field', { key: `{{${p.key}}}` })
          : p.code === 'unknown_extra' ? t('problems.unknown_extra', { key: p.key })
            : p.code === 'unbalanced_if' ? t('problems.unbalanced_if')
              : t('problems.unknown_box', { key: `{{box:${p.key}}}` })

  const fmt = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const groups = (['individual', 'company'] as Variant[]).flatMap((v) => TERMS_LOCALES.map((l) => ({
    variant: v, locale: l, versions: rows.filter((r) => r.variant === v && r.locale === l),
  }))).filter((g) => g.versions.length > 0)

  return (
    <section id="contracts" style={card} data-testid="contracts-section" data-loaded={loaded ? 'true' : 'false'}>
      <div>
        <h2 style={{ margin: 0, fontSize: '18px' }}>{t('title')}</h2>
        <p style={helper}>{t('subtitle')}</p>
      </div>
      {error && <p role="alert" data-testid="contract-error" style={{ margin: 0, color: 'rgb(var(--danger))' }}>{error}</p>}

      {loaded && canManage && (
        <div ref={editorBox} data-testid="contract-editor" data-highlight={highlight ? 'true' : 'false'}
          style={{
            display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', scrollMarginTop: 80,
            borderRadius: 'var(--radius)',
            outline: highlight ? '3px solid rgb(var(--brand))' : '3px solid transparent', outlineOffset: 6,
            background: highlight ? 'rgb(var(--brand) / 0.08)' : 'transparent',
            transition: 'outline-color .4s, background-color .4s',
          }}>
          <div style={row}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {t('variant')}
              <select className="input" data-testid="contract-variant" value={variant} onChange={(e) => choose(e.target.value as Variant, docLocale)}>
                <option value="individual">{t('variants.individual')}</option>
                <option value="company">{t('variants.company')}</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {tl('upload.language')}
              <select className="input" data-testid="contract-locale" value={docLocale} onChange={(e) => choose(variant, e.target.value as TermsLocale)}>
                {TERMS_LOCALES.map((l) => <option key={l} value={l}>{tl(`languages.${l}`)}</option>)}
              </select>
            </label>
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {t('docTitle')}
            <input className="input" data-testid="contract-title" value={title} maxLength={200}
              placeholder={t('docTitlePlaceholder')} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {t('body')}
            <textarea ref={area} className="input" data-testid="contract-body" value={body} rows={18}
              style={{ fontFamily: 'monospace', fontSize: '13px', lineHeight: 1.45, resize: 'vertical' }}
              onChange={(e) => setBody(e.target.value)} />
          </label>
          <details>
            <summary style={{ cursor: 'pointer' }}>{t('help.title')}</summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
              <p style={helper}>{t('help.format')}</p>
              <p style={helper}>{t('help.insert')}</p>
              {FIELD_GROUPS.map((g) => {
                const fields = CONTRACT_FIELDS.filter((f) => f.startsWith(`${g}.`))
                const boxes = CONTRACT_BOXES.filter((b) => b.startsWith(`${g}.`))
                if (!fields.length && !boxes.length) return null
                return (
                  <div key={g} style={row}>
                    {fields.map((f) => <button key={f} type="button" style={chip} onClick={() => insert(`{{${f}}}`)}>{`{{${f}}}`}</button>)}
                    {boxes.map((b) => <button key={b} type="button" style={chip} onClick={() => insert(`{{box:${b}}}`)}>{`{{box:${b}}}`}</button>)}
                  </div>
                )
              })}
              <p style={helper}>{t('help.extras')}</p>
              <div style={row} data-testid="contract-codes">
                {codes.length === 0 && <span style={helper}>{t('help.noCodes')}</span>}
                {codes.map((c) => (
                  <span key={c} style={row}>
                    <button type="button" style={chip} onClick={() => insert(`{{box:extra.${c}}}`)}>{`{{box:extra.${c}}}`}</button>
                    <button type="button" style={chip} onClick={() => insert(`{{extra.${c}.price}}`)}>{`{{extra.${c}.price}}`}</button>
                  </span>
                ))}
                <button type="button" style={chip} onClick={() => insert(`{{${EXTRAS_TABLE}}}`)}>{`{{${EXTRAS_TABLE}}}`}</button>
                <button type="button" style={chip} onClick={() => insert(`{{${EQUIPMENT_TABLE}}}`)}>{`{{${EQUIPMENT_TABLE}}}`}</button>
              </div>
              <p style={helper}>{t('help.ask')}</p>
              <p style={helper}>{t('help.conditions')}</p>
              <div style={row}>
                <button type="button" style={chip} onClick={() => insert('{{ask.name}}')}>{'{{ask.name}}'}</button>
                <button type="button" style={chip} onClick={() => insert('{{box:ask.name}}')}>{'{{box:ask.name}}'}</button>
              </div>
              <div style={row}>
                <button type="button" style={chip} onClick={() => insert('{{signature:staff}}')}>{'{{signature:staff}}'}</button>
                <button type="button" style={chip} onClick={() => insert('{{signature:renter}}')}>{'{{signature:renter}}'}</button>
              </div>
            </div>
          </details>
          {problems.length > 0 && (
            <ul data-testid="contract-problems" style={{ margin: 0, paddingLeft: '20px', color: 'rgb(var(--danger))' }}>
              {problems.map((p, i) => <li key={i} data-code={p.code}>{problemText(p)}</li>)}
            </ul>
          )}
          <p style={helper}>{t('warning')}</p>
          <div style={row}>
            <button type="button" className="btn btn-secondary" data-testid="contract-preview" {...hint(tHint('contractPreview'))} disabled={busy !== '' || !body.trim()} onClick={preview}>
              {busy === 'preview' ? '…' : t('preview')}
            </button>
            <button type="button" className="btn btn-primary" data-testid="contract-publish" {...hint(tHint('contractPublish'))} disabled={busy !== ''} onClick={publish}>
              {busy === 'publish' ? t('publishing') : t('publish')}
            </button>
            {msg && <span role="status" data-testid="contract-msg" style={{ color: 'rgb(var(--success))' }}>{msg}</span>}
          </div>
        </div>
      )}

      {loaded && canManage && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} data-testid="contract-defaults">
          <strong>{t('defaults.title')}</strong>
          <p style={helper}>{t('defaults.help')}</p>
          <p style={helper} data-testid="contract-defaults-from-company">
            {t('defaults.fromCompany')}{' '}
            <a href={`/${locale}/staff/company#pickup-return`} data-testid="contract-defaults-company-link">{t('defaults.fromCompanyLink')}</a>
          </p>
          <p style={helper}>{t('defaults.signingHelp')}</p>
          <div style={row}>
            {([['mode', 'individual'], ['modeCompany', 'company']] as const).map(([key, variant]) => (
              <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px' }}>
                {t(`defaults.signing.${variant}`)}
                <select className="input" data-testid={`contract-signing-mode-${variant}`} value={defaults[key]}
                  onChange={(e) => setDefaults({ ...defaults, [key]: e.target.value })}>
                  <option value="tablet">{t('defaults.signing.tablet')}</option>
                  <option value="paper">{t('defaults.signing.paper')}</option>
                </select>
              </label>
            ))}
          </div>
          <div style={row}>
            <button type="button" className="btn btn-secondary" data-testid="contract-defaults-save" onClick={saveDefaults}>{t('defaults.save')}</button>
            {defaultsMsg && <span role="status" data-testid="contract-defaults-msg" style={{ color: 'rgb(var(--success))' }}>{defaultsMsg}</span>}
          </div>
        </div>
      )}

      <div data-testid="contract-versions" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        <strong>{t('versions')}</strong>
        {!loaded ? <p style={helper}>…</p> : groups.length === 0 ? (
          <p style={helper} data-testid="contract-none">{t('none')}</p>
        ) : groups.map((g) => (
          <div key={`${g.variant}-${g.locale}`} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
            <span>{t(`variants.${g.variant}`)} · {tl(`languages.${g.locale}`)}</span>
            {g.versions.map((d) => (
              <div key={d.id} style={{ ...row, justifyContent: 'space-between' }} data-testid={`contract-row-${d.variant}-${d.locale}-${d.version}`}>
                <span>
                  {tl('versions.version', { version: d.version })} · {d.title}
                  <span style={{ ...helper, display: 'block' }}>
                    {d.retired_at
                      ? tl('versions.retired', { from: fmt(d.published_at), to: fmt(d.retired_at) })
                      : tl('versions.current', { from: fmt(d.published_at) })}
                  </span>
                </span>
                {canManage && (
                  <span style={row}>
                    <button type="button" className="btn btn-secondary" data-testid={`contract-open-${d.variant}-${d.locale}-${d.version}`} {...hint(tHint('bkTemplateOpen'))}
                      onClick={() => openVersion(d)}>{t('open')}</button>
                    <LegalVersionActions id={d.id} current={!d.retired_at} onDone={load} />
                  </span>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  )
}
