'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { IMPORT_FIELDS, cleanValue, sameValue, type ImportField, type Suggestion } from '@/lib/onboarding/extractSettings'
import {
  DOCS_BUCKET, WEBSITE_SUFFIX, DOC_ACCEPT, DOC_KINDS, DOC_LOCALES, DOC_MAX_BYTES, DOC_MAX_READ,
  docMime, docPath, guessKind, guessLocale, isDocLocale, sha256Hex,
  type CompanyDocument, type DocKind, type DocLocale,
} from '@/lib/onboarding/documents'
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// "Your documents" (migration 168), setup step 1 (Epic setup items 6–9, 13, 19–23): the manager
// uploads their T&Cs and/or contract (one or more files, per language), CamperFlow keeps them
// privately (own company folder, managers only), reads them and suggests settings. Every value is
// checked: ✓ keep it, or ✗ wrong → it clears and the right value is typed in. Only kept and
// corrected values are saved, with the manager's own session, scoped to the company. A stored
// T&C PDF can be shown to guests (published as the guest T&Cs) and a stored contract can become
// the contract template draft. Remove + upload again any time; reading again shows only what differs.

const COMPANY_FIELDS: Partial<Record<ImportField, string>> = {
  company_name: 'name', address: 'address', email: 'email', registration_id: 'registration_id', vat_id: 'vat_id',
}
const SETTINGS_FIELDS: Partial<Record<ImportField, string>> = {
  pickup_time: 'pickup_time', dropoff_time: 'dropoff_time', final_payment_due_days: 'final_payment_due_days',
  driver_min_age: 'driver_min_age', driver_max_age: 'driver_max_age', driver_min_licence_years: 'driver_min_licence_years',
  price_unit: 'booking_price_unit',
  mileage_km_per_day: 'mileage_km_per_day', mileage_extra_km_price: 'mileage_extra_km_price',
}
// Settings audit fix 9: where each value is changed afterwards (its one editor).
const EDITED_IN: Partial<Record<ImportField, { place: 'company' | 'rules' | 'payments' | 'pricing'; href: string }>> = {
  company_name: { place: 'company', href: '/company#company-info' }, address: { place: 'company', href: '/company#company-info' },
  email: { place: 'company', href: '/company#company-info' }, registration_id: { place: 'company', href: '/company#company-info' },
  vat_id: { place: 'company', href: '/company#company-info' },
  pickup_time: { place: 'rules', href: '/company#pickup-return' }, dropoff_time: { place: 'rules', href: '/company#pickup-return' },
  driver_min_age: { place: 'rules', href: '/company#driver-requirements' }, driver_max_age: { place: 'rules', href: '/company#driver-requirements' },
  driver_min_licence_years: { place: 'rules', href: '/company#driver-requirements' },
  final_payment_due_days: { place: 'payments', href: '/company#reminders' },
  price_unit: { place: 'pricing', href: '/pricing#price-unit-title' },
  mileage_km_per_day: { place: 'pricing', href: '/pricing#deposit-km' }, mileage_extra_km_price: { place: 'pricing', href: '/pricing#deposit-km' },
}
const isNote = (f: ImportField) => f.startsWith('note_')
const column = (f: ImportField) => COMPANY_FIELDS[f] ?? SETTINGS_FIELDS[f]!

type Pending = { key: string; file: File; kind: DocKind; locale: DocLocale }
type FileStatus = { id: string; name: string; ok: boolean; error?: string }
type Decision = 'open' | 'keep' | 'fix'

const same = sameValue

/** "15:00" → "3 pm", so nobody has to guess 24-hour time. */
function twelveHour(v: string, locale: string): string {
  const m = v.match(/^(\d{2}):(\d{2})/)
  if (!m) return ''
  const d = new Date(Date.UTC(2024, 0, 1, Number(m[1]), Number(m[2])))
  return d.toLocaleTimeString(locale === 'en' ? 'en-GB' : locale, { hour: 'numeric', minute: m[2] === '00' ? undefined : '2-digit', hour12: true, timeZone: 'UTC' })
}

export default function YourDocuments({ companyId, onSaved, onTermsChanged }: { companyId: string; onSaved?: () => void; onTermsChanged?: () => void }) {
  const t = useTranslations('yourDocuments')
  const tHint = useTranslations('hints')
  const tf = useTranslations('documentImport.fields')
  const [confirmDialog, askConfirm] = useConfirm()
  const uiLocale = useLocale()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const fileInput = useRef<HTMLInputElement>(null)
  const fallbackLocale: DocLocale = isDocLocale(uiLocale) ? uiLocale : 'en'

  const [docs, setDocs] = useState<CompanyDocument[]>([])
  const [loaded, setLoaded] = useState(false)
  const [pending, setPending] = useState<Pending[]>([])
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<'' | 'upload' | 'read' | 'save' | 'doc'>('')
  const [found, setFound] = useState<Suggestion[] | null>(null)
  const [status, setStatus] = useState<FileStatus[]>([])
  const [values, setValues] = useState<Record<string, string>>({})
  const [decision, setDecision] = useState<Record<string, Decision>>({})
  const [current, setCurrent] = useState<Record<string, unknown>>({})
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [docMsg, setDocMsg] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  // Kevin 2026-12-14 (one place for documents): what the documents have filled in so far.
  const [filled, setFilled] = useState<{ terms: boolean; contract: boolean } | null>(null)
  // "Set up from your website": the site is read once and kept as documents.
  const [site, setSite] = useState('')
  const [siteMsg, setSiteMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [siteWidgets, setSiteWidgets] = useState<string[]>([])

  const loadFilled = useCallback(async () => {
    const count = (kind: 'terms' | 'contract') => supabase.from('legal_documents').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('kind', kind).is('retired_at', null)
    const [terms, contract] = await Promise.all([count('terms'), count('contract')])
    setFilled({ terms: (terms.count ?? 0) > 0, contract: (contract.count ?? 0) > 0 })
  }, [supabase, companyId])
  useEffect(() => { Promise.resolve().then(loadFilled) }, [loadFilled])

  const loadDocs = useCallback(async () => {
    const { data } = await supabase.from('company_documents')
      .select('id, kind, locale, file_name, storage_path, mime_type, size_bytes, sha256, uploaded_at, read_at')
      .eq('company_id', companyId).order('uploaded_at', { ascending: false })
    const list = (data ?? []) as CompanyDocument[]
    setDocs(list)
    // Older copies of the same file (the website read again) start unticked; the list is newest first.
    const names = new Set<string>()
    const firstOfName = new Set(list.filter((d) => { const fresh = !names.has(d.file_name); names.add(d.file_name); return fresh }).map((d) => d.id))
    setChosen((c) => Object.fromEntries(list.map((d) => [d.id, c[d.id] ?? firstOfName.has(d.id)])))
    setLoaded(true)
  }, [supabase, companyId])
  useEffect(() => { Promise.resolve().then(loadDocs) }, [loadDocs])

  const loadCurrent = useCallback(async () => {
    const [c, s] = await Promise.all([
      supabase.from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle(),
      supabase.from('company_settings')
        .select('pickup_time, dropoff_time, final_payment_due_days, driver_min_age, driver_max_age, driver_min_licence_years, booking_price_unit, mileage_km_per_day, mileage_extra_km_price')
        .eq('id', companyId).maybeSingle(),
    ])
    setCurrent({ ...(c.data ?? {}), ...(s.data ?? {}) })
  }, [supabase, companyId])

  // ── Choose and upload ──────────────────────────────────────────────────────
  const addFiles = (list: FileList | null) => {
    setMsg(null)
    const add: Pending[] = []
    const problems: string[] = []
    for (const file of Array.from(list ?? [])) {
      if (!docMime(file.name)) { problems.push(t('fileError.unsupported', { name: file.name })); continue }
      if (file.size > DOC_MAX_BYTES) { problems.push(t('fileError.tooLarge', { name: file.name })); continue }
      add.push({ key: `${file.name}:${file.size}:${file.lastModified}`, file, kind: guessKind(file.name), locale: guessLocale(file.name, fallbackLocale) })
    }
    setPending((p) => [...p, ...add.filter((a) => !p.some((x) => x.key === a.key))])
    if (problems.length) setMsg({ ok: false, text: problems.join(' ') })
    if (fileInput.current) fileInput.current.value = ''
  }

  const upload = async () => {
    if (!pending.length) return
    setBusy('upload'); setMsg(null)
    const { data: { user } } = await supabase.auth.getUser()
    const { data: me } = user
      ? await supabase.from('staff_profiles').select('profile_id').eq('auth_user_id', user.id).maybeSingle()
      : { data: null }
    let failed = 0
    for (const p of pending) {
      const id = crypto.randomUUID()
      const path = docPath(companyId, id, p.file.name)
      const mime = docMime(p.file.name)!
      const bytes = await p.file.arrayBuffer()
      const { error: upErr } = await supabase.storage.from(DOCS_BUCKET).upload(path, p.file, { contentType: mime, upsert: false })
      if (upErr) { failed++; continue }
      const { error: rowErr } = await supabase.from('company_documents').insert({
        id, company_id: companyId, kind: p.kind, locale: p.locale, file_name: p.file.name.slice(0, 200), storage_path: path,
        mime_type: mime, size_bytes: p.file.size, sha256: await sha256Hex(bytes), uploaded_by: me?.profile_id ?? null,
      })
      if (rowErr) { failed++; await supabase.storage.from(DOCS_BUCKET).remove([path]) }
    }
    setPending([])
    await loadDocs()
    setBusy('')
    setMsg(failed ? { ok: false, text: t('errors.upload', { count: failed }) } : { ok: true, text: t('uploaded') })
  }

  // ── Stored documents ───────────────────────────────────────────────────────
  const removeDoc = async (d: CompanyDocument) => {
    if (!(await askConfirm(t('confirmRemove', { name: d.file_name }), { danger: true }))) return
    setBusy('doc'); setDocMsg(null)
    await supabase.storage.from(DOCS_BUCKET).remove([d.storage_path])
    const { error } = await supabase.from('company_documents').delete().eq('id', d.id).eq('company_id', companyId)
    setBusy('')
    if (error) { setDocMsg({ id: d.id, ok: false, text: t('errors.remove') }); return }
    await loadDocs()
  }

  const changeDoc = async (d: CompanyDocument, patch: { kind?: DocKind; locale?: DocLocale }) => {
    setDocs((list) => list.map((x) => (x.id === d.id ? { ...x, ...patch } : x)))
    await supabase.from('company_documents').update(patch).eq('id', d.id).eq('company_id', companyId)
  }

  const showToGuests = async (d: CompanyDocument) => {
    setBusy('doc'); setDocMsg(null)
    try {
      const { data: blob } = await supabase.storage.from(DOCS_BUCKET).download(d.storage_path)
      if (!blob) throw new Error('download')
      const body = new FormData()
      body.set('locale', d.locale ?? fallbackLocale)
      body.set('title', d.file_name.replace(/\.[a-z0-9]+$/i, '').slice(0, 200) || t('termsTitle'))
      body.set('file', new File([blob], d.file_name, { type: 'application/pdf' }))
      const res = await fetch('/api/staff/legal/terms', { method: 'POST', body })
      const out = (await res.json().catch(() => ({}))) as { version?: number; unchanged?: boolean; error?: string }
      if (!res.ok) throw new Error(out.error ?? 'publish')
      setDocMsg({ id: d.id, ok: true, text: out.unchanged ? t('termsUnchanged') : t('termsPublished', { version: out.version ?? 1 }) })
      void loadFilled()
      onTermsChanged?.()
    } catch (e) {
      setDocMsg({ id: d.id, ok: false, text: (e as Error).message === 'too_large' ? t('errors.termsTooLarge') : t('errors.terms') })
    } finally {
      setBusy('')
    }
  }

  const makeContract = async (d: CompanyDocument) => {
    setBusy('doc'); setDocMsg(null)
    try {
      const res = await fetch('/api/staff/documents/contract-draft', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id }),
      })
      const out = (await res.json().catch(() => ({}))) as { body?: string; locale?: string | null; title?: string; error?: string }
      if (!res.ok || !out.body) throw new Error(out.error ?? 'failed')
      sessionStorage.setItem('cf:contract-draft', JSON.stringify({ body: out.body, locale: out.locale ?? d.locale, title: out.title ?? '' }))
      router.push(`/${uiLocale}/staff/settings/terms?draft=1#contracts`)
      // Already on Terms & contracts: the open editor picks the draft up now (no fresh page load).
      window.dispatchEvent(new Event('cf:contract-draft'))
    } catch (e) {
      setBusy('')
      setDocMsg({ id: d.id, ok: false, text: (e as Error).message === 'not_configured' ? t('errors.notConfigured') : t('errors.contract') })
    }
  }

  // ── Read and check ─────────────────────────────────────────────────────────
  const readIds = docs.filter((d) => chosen[d.id]).map((d) => d.id)
  const readWebsite = async () => {
    setBusy('doc'); setSiteMsg(null); setSiteWidgets([])
    try {
      const res = await fetch('/api/staff/documents/website', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: site.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const known = ['bad_url', 'blocked_url', 'robots_blocked', 'unreachable', 'too_large', 'not_html', 'limit']
        setSiteMsg({ ok: false, text: t(`website.errors.${known.includes(data?.error) ? data.error : 'failed'}`, { max: Number(data?.max ?? 3) }) })
        return
      }
      await loadDocs()
      setSiteWidgets(Array.isArray(data.widgets) ? (data.widgets as string[]).slice(0, 5) : [])
      setSiteMsg({ ok: true, text: t('website.saved', { pages: Number(data.pages ?? 0), pdfs: (data.pdfs ?? []).length, photos: Number(data.photos ?? 0) }) })
    } catch {
      setSiteMsg({ ok: false, text: t('website.errors.failed', { max: 3 }) })
    } finally {
      setBusy('')
    }
  }

  const read = async () => {
    setBusy('read'); setMsg(null); setFound(null)
    try {
      const res = await fetch('/api/staff/documents/read', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: readIds }),
      })
      const data = await res.json().catch(() => ({}))
      setStatus(data.files ?? [])
      if (!res.ok) {
        setMsg({ ok: false, text: t(res.status === 400 ? 'errors.tooMany' : res.status === 503 ? 'errors.notConfigured' : 'errors.read', { max: DOC_MAX_READ }) })
        return
      }
      await loadCurrent()
      const list = (data.suggestions ?? []) as Suggestion[]
      setFound(list)
      setValues(Object.fromEntries(list.map((s) => [s.field, String(s.value)])))
      setDecision(Object.fromEntries(list.map((s) => [s.field, 'open' as Decision])))
      void loadDocs()
    } catch {
      setMsg({ ok: false, text: t('errors.read', { max: DOC_MAX_READ }) })
    } finally {
      setBusy('')
    }
  }

  const settingsFound = (found ?? []).filter((s) => !isNote(s.field))
  const notes = (found ?? []).filter((s) => isNote(s.field))
  // Values that already match the settings need no decision.
  const matching = settingsFound.filter((s) => same(s.field, s.value, current[column(s.field)]))
  const toCheck = settingsFound.filter((s) => !matching.includes(s))
  const checkedCount = toCheck.filter((s) => decision[s.field] !== 'open').length

  const keep = (f: ImportField) => setDecision((d) => ({ ...d, [f]: 'keep' }))
  const wrong = (f: ImportField) => {
    setDecision((d) => ({ ...d, [f]: 'fix' }))
    setValues((v) => ({ ...v, [f]: '' }))
    window.setTimeout(() => document.getElementById(`ydoc-value-${f}`)?.focus(), 30)
  }
  const acceptAll = () => setDecision((d) => ({ ...d, ...Object.fromEntries(toCheck.filter((s) => d[s.field] === 'open').map((s) => [s.field, 'keep'])) }))

  const save = async () => {
    setMsg(null)
    const company: Record<string, unknown> = {}
    const settings: Record<string, unknown> = {}
    const savedFields: ImportField[] = []
    for (const s of toCheck) {
      const d = decision[s.field]
      if (d === 'open') continue
      const raw = values[s.field] ?? ''
      if (d === 'fix' && raw.trim() === '') continue // marked wrong, nothing typed: leave the setting as it is
      const value = cleanValue(s.field, raw)
      if (value === null) { setMsg({ ok: false, text: t('errors.value', { field: tf(s.field) }) }); return }
      if (COMPANY_FIELDS[s.field]) company[COMPANY_FIELDS[s.field]!] = value
      else settings[SETTINGS_FIELDS[s.field]!] = value
      savedFields.push(s.field)
    }
    if (!savedFields.length) { setMsg({ ok: false, text: t('errors.nothing') }); return }
    setBusy('save')
    try {
      if (Object.keys(company).length) {
        const { data, error } = await supabase.from('companies').update(company).eq('id', companyId).select('id')
        if (error || !data?.length) throw error ?? new Error('not saved')
      }
      if (Object.keys(settings).length) {
        const { data, error } = await supabase.from('company_settings').update(settings).eq('id', companyId).select('id')
        if (error || !data?.length) throw error ?? new Error('not saved')
      }
      await loadCurrent()
      const left = toCheck.filter((s) => decision[s.field] === 'open').map((s) => tf(s.field))
      setMsg({ ok: true, text: [t('saved', { list: savedFields.map((f) => tf(f)).join(', ') }), left.length ? t('stillToCheck', { list: left.join(', ') }) : ''].filter(Boolean).join(' ') })
      setDecision((d) => ({ ...d, ...Object.fromEntries(savedFields.map((f) => [f, 'open' as Decision])) }))
      onSaved?.()
    } catch {
      setMsg({ ok: false, text: t('errors.save') })
    } finally {
      setBusy('')
    }
  }

  const shown = (v: unknown) => (v === null || v === undefined || v === '' ? t('notSet') : String(v).replace(/^(\d{2}:\d{2}):\d{2}$/, '$1'))
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(uiLocale, { dateStyle: 'medium' })
  const box: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 6 }
  const small: React.CSSProperties = { margin: 0, fontSize: '13px', color: 'rgb(var(--muted))' }
  const tick = (on: boolean, color: string): React.CSSProperties => ({
    minWidth: 44, minHeight: 36, borderRadius: 'var(--radius)', fontSize: 16, fontWeight: 700, cursor: 'pointer',
    border: `2px solid rgb(var(--${color}))`, background: on ? `rgb(var(--${color}))` : 'transparent', color: on ? 'white' : `rgb(var(--${color}))`,
  })

  return (
    <section id="import" className="surface" data-testid="your-docs" data-loaded={loaded ? 'true' : 'false'}
      style={{ padding: 'var(--space-6)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {confirmDialog}
      <div>
        <h2 style={{ margin: 0, fontSize: '20px', color: 'rgb(var(--text))' }}>{t('title')}</h2>
        <p style={{ margin: 'var(--space-2) 0 0', fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('help')}</p>
      </div>

      {/* Or: use my website (read once, kept as documents) */}
      <div style={box} data-testid="your-docs-website">
        <strong>{t('website.title')}</strong>
        <p style={small}>{t('website.help')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
          <input type="url" inputMode="url" className="input" placeholder="https://" value={site} disabled={!!busy}
            data-testid="your-docs-website-url" aria-label={t('website.title')}
            onChange={(e) => setSite(e.target.value)} style={{ flex: '1 1 220px', minWidth: 0 }} />
          <button type="button" className="btn btn-secondary" disabled={!!busy || site.trim().length < 4} onClick={() => void readWebsite()}
            data-testid="your-docs-website-read" {...hint(tHint('docsReadWebsite'))}>
            {busy === 'doc' && !docMsg ? t('website.reading') : t('website.read')}
          </button>
        </div>
        {siteMsg && (
          <p role="status" data-testid="your-docs-website-msg" data-ok={siteMsg.ok ? 'true' : 'false'}
            style={{ margin: 0, fontSize: 13, color: siteMsg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{siteMsg.text}</p>
        )}
        {siteWidgets.length > 0 && (
          <p role="note" data-testid="your-docs-website-widget" data-widgets={siteWidgets.join(',')}
            style={{ margin: 0, fontSize: 13, padding: '8px 10px', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--warning) / 0.5)', background: 'rgb(var(--warning) / 0.1)', color: 'rgb(var(--text))' }}>
            {t('website.widget', { tools: siteWidgets.join(', ') })}{' '}
            <a href={`/${uiLocale}/staff/pricing#found-prices`} style={{ color: 'rgb(var(--brand))' }}>{t('website.widgetLink')}</a>
          </p>
        )}
        {loaded && (
          <ul data-testid="your-docs-have" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontSize: 13 }}>
            {([
              ['website', docs.some((d) => d.file_name.endsWith(WEBSITE_SUFFIX))],
              ['terms', docs.some((d) => d.kind === 'terms')],
              ['contract', docs.some((d) => d.kind === 'contract')],
            ] as [string, boolean][]).map(([k, ok]) => (
              <li key={k} data-testid={`your-docs-have-${k}`} data-ok={ok ? 'true' : 'false'} style={{ color: ok ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>
                {ok ? '✓' : '○'} {t(`website.have.${k}`)}
              </li>
            ))}
          </ul>
        )}
        <p style={small}>{t('website.alsoUpload')}</p>
      </div>

      {/* 1. Choose files */}
      <div style={box}>
        <strong>{t('step1')}</strong>
        <p style={small}>{t('chooseHelp')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
          <input ref={fileInput} type="file" multiple accept={DOC_ACCEPT} data-testid="your-docs-files" disabled={!!busy}
            style={{ maxWidth: '100%', minWidth: 0, fontSize: 14 }}
            onChange={(e) => addFiles(e.target.files)} />
        </div>
        {pending.length > 0 && (
          <ul data-testid="your-docs-pending" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {pending.map((p) => (
              <li key={p.key} data-testid="your-docs-pending-file" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', fontSize: 14 }}>
                <span style={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>{p.file.name}</span>
                <select className="input" value={p.kind} aria-label={t('kindLabel')} data-testid="your-docs-pending-kind" style={{ width: 'auto' }}
                  onChange={(e) => setPending((list) => list.map((x) => (x.key === p.key ? { ...x, kind: e.target.value as DocKind } : x)))}>
                  {DOC_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
                </select>
                <select className="input" value={p.locale} aria-label={t('languageLabel')} data-testid="your-docs-pending-locale" style={{ width: 'auto' }}
                  onChange={(e) => setPending((list) => list.map((x) => (x.key === p.key ? { ...x, locale: e.target.value as DocLocale } : x)))}>
                  {DOC_LOCALES.map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
                </select>
                <button type="button" aria-label={t('removeFile', { name: p.file.name })} data-testid="your-docs-pending-remove" {...hint(tHint('stDocsPendingRemove'))}
                  onClick={() => setPending((list) => list.filter((x) => x.key !== p.key))}
                  style={{ background: 'none', border: 0, fontSize: 20, lineHeight: 1, cursor: 'pointer', color: 'rgb(var(--danger))', padding: '0 6px' }}>×</button>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={upload} disabled={!!busy} data-testid="your-docs-upload" {...hint(tHint('docsUpload'))}>
              {busy === 'upload' ? t('uploading') : t('upload', { count: pending.length })}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setPending([])} disabled={!!busy} data-testid="your-docs-clear" {...hint(tHint('stDocsStartAgain'))}>{t('startAgain')}</button>
          </div>
        )}
        <p style={small}>{t('privacy')}</p>
      </div>

      {/* 2. Stored documents */}
      {docs.length > 0 && (
        <div style={box} data-testid="your-docs-stored">
          <strong>{t('step2')}</strong>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            {docs.map((d) => (
              <li key={d.id} data-testid="your-docs-doc" data-kind={d.kind} style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-2)' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', fontSize: 14 }}>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                    <input type="checkbox" checked={!!chosen[d.id]} data-testid="your-docs-choose"
                      onChange={(e) => setChosen((c) => ({ ...c, [d.id]: e.target.checked }))} />
                    <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{d.file_name}</span>
                  </label>
                  <select className="input" value={d.kind} aria-label={t('kindLabel')} style={{ width: 'auto' }}
                    onChange={(e) => void changeDoc(d, { kind: e.target.value as DocKind })}>
                    {DOC_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
                  </select>
                  <select className="input" value={d.locale ?? fallbackLocale} aria-label={t('languageLabel')} style={{ width: 'auto' }}
                    onChange={(e) => void changeDoc(d, { locale: e.target.value as DocLocale })}>
                    {DOC_LOCALES.map((l) => <option key={l} value={l}>{t(`languages.${l}`)}</option>)}
                  </select>
                  <span style={small}>{t('uploadedOn', { date: fmtDate(d.uploaded_at) })}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                  {d.kind === 'terms' && d.mime_type === 'application/pdf' && (
                    <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void showToGuests(d)} data-testid="your-docs-terms" {...hint(tHint('docsUseAsTerms'))} style={{ fontSize: 13 }}>
                      {t('useAsTerms')}
                    </button>
                  )}
                  {d.kind === 'contract' && (
                    <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void makeContract(d)} data-testid="your-docs-contract" {...hint(tHint('docsMakeContract'))} style={{ fontSize: 13 }}>
                      {t('makeContract')}
                    </button>
                  )}
                  <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void removeDoc(d)} data-testid="your-docs-remove" {...hint(tHint('docsRemove'))} style={{ fontSize: 13, color: 'rgb(var(--danger))' }}>
                    {t('remove')}
                  </button>
                </div>
                {docMsg?.id === d.id && (
                  <p role="status" data-testid="your-docs-doc-msg" data-ok={docMsg.ok ? 'true' : 'false'}
                    style={{ margin: 0, fontSize: 13, color: docMsg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{docMsg.text}</p>
                )}
              </li>
            ))}
          </ul>
          <div>
            <button type="button" className="btn btn-primary" onClick={read} disabled={!!busy || readIds.length === 0 || readIds.length > DOC_MAX_READ} data-testid="your-docs-read" {...hint(tHint('docsRead'))}>
              {busy === 'read' ? t('reading') : found ? t('readAgain') : t('read')}
            </button>
            {readIds.length > DOC_MAX_READ && <p style={{ ...small, color: 'rgb(var(--danger))' }}>{t('errors.tooMany', { max: DOC_MAX_READ })}</p>}
          </div>
        </div>
      )}

      {docs.length > 0 && filled && (
        <div style={box} data-testid="your-docs-next">
          <strong>{t('next.title')}</strong>
          <p style={small}>{t('next.help')}</p>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
            {([
              ['terms', filled.terms, null],
              ['contract', filled.contract, `/${uiLocale}/staff/settings/terms#contracts`],
              ['settings', !!found && toCheck.length === 0, null],
              ['prices', null, `/${uiLocale}/staff/pricing#found-prices`],
              ['extras', null, `/${uiLocale}/staff/pricing#found-extras`],
              ['faq', null, `/${uiLocale}/staff/guest-content#found-faq`],
            ] as [string, boolean | null, string | null][]).map(([key, done, href]) => (
              <li key={key} data-testid={`your-docs-next-${key}`} data-done={done === null ? 'link' : done ? 'true' : 'false'}
                style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                <span aria-hidden style={{ minWidth: 18, fontWeight: 700, color: done ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>{done ? '✓' : done === false ? '○' : '→'}</span>
                <span style={{ minWidth: 0 }}>
                  {t(`next.${key}.${done ? 'done' : 'todo'}`)}
                  {href && <>{' '}<a href={href} data-testid={`your-docs-next-${key}-link`} {...hint(tHint('stDocsNextLink'))} style={{ color: 'rgb(var(--brand))' }}>{t(`next.${key}.link`)}</a></>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {status.some((f) => !f.ok) && (
        <ul data-testid="your-docs-file-errors" style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--danger))' }}>
          {status.filter((f) => !f.ok).map((f) => <li key={f.id}>{t(`fileError.${f.error === 'unsupported' ? 'unsupported' : 'unreadable'}`, { name: f.name })}</li>)}
        </ul>
      )}

      {/* 3. Check what was found */}
      {found && (
        <div data-testid="your-docs-results" data-count={found.length} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <strong>{t('step3')}</strong>
          {found.length === 0 && <p style={{ margin: 0, fontSize: '14px' }}>{t('noneFound')}</p>}
          {toCheck.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
              <p style={{ margin: 0, fontSize: 14 }}>{t('checkHelp')}</p>
              <span data-testid="your-docs-count" style={{ fontSize: 14, fontWeight: 600 }}>{t('checkedCount', { done: checkedCount, total: toCheck.length })}</span>
              <button type="button" className="btn btn-secondary" onClick={acceptAll} disabled={!!busy || checkedCount === toCheck.length} data-testid="your-docs-accept-all" {...hint(tHint('docsAcceptAll'))} style={{ fontSize: 13 }}>{t('acceptAll')}</button>
            </div>
          )}
          {toCheck.map((s) => {
            const f = IMPORT_FIELDS[s.field]
            const d = decision[s.field] ?? 'open'
            const v = values[s.field] ?? ''
            const now = current[column(s.field)]
            return (
              <div key={s.field} data-testid={`your-docs-row-${s.field}`} data-decision={d}
                style={{ ...box, borderColor: d === 'keep' ? 'rgb(var(--success))' : d === 'fix' ? 'rgb(var(--danger))' : 'rgb(var(--border))' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label htmlFor={`ydoc-value-${s.field}`} style={{ fontWeight: 600 }}>{tf(s.field)}</label>
                  <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                    <button type="button" aria-pressed={d === 'keep'} aria-label={t('keepLabel', { field: tf(s.field) })}
                      data-testid={`your-docs-keep-${s.field}`} {...hint(tHint('stDocsKeep'))} onClick={() => keep(s.field)} style={tick(d === 'keep', 'success')}>✓</button>
                    <button type="button" aria-pressed={d === 'fix'} aria-label={t('wrongLabel', { field: tf(s.field) })}
                      data-testid={`your-docs-wrong-${s.field}`} {...hint(tHint('stDocsWrong'))} onClick={() => wrong(s.field)} style={tick(d === 'fix', 'danger')}>✗</button>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center', fontSize: '14px' }}>
                  {f.kind === 'choice' ? (
                    <select id={`ydoc-value-${s.field}`} className="input" value={v} data-testid={`your-docs-value-${s.field}`} style={{ width: 'auto' }}
                      onChange={(e) => { setValues((x) => ({ ...x, [s.field]: e.target.value })); if (d === 'open') keep(s.field) }}>
                      {d === 'fix' && !v && <option value="">—</option>}
                      {(f.choices ?? []).map((c) => <option key={c} value={c}>{t(`choices.${s.field}.${c}`)}</option>)}
                    </select>
                  ) : (
                    <input id={`ydoc-value-${s.field}`} className="input" value={v} data-testid={`your-docs-value-${s.field}`}
                      type={f.kind === 'time' ? 'time' : 'text'} inputMode={f.kind === 'int' ? 'numeric' : f.kind === 'decimal' ? 'decimal' : undefined}
                      placeholder={d === 'fix' ? t('typeRight') : undefined}
                      onChange={(e) => setValues((x) => ({ ...x, [s.field]: e.target.value }))} style={{ maxWidth: f.kind === 'time' ? 160 : 320 }} />
                  )}
                  {f.kind === 'time' && v && <span data-testid={`your-docs-12h-${s.field}`} style={{ color: 'rgb(var(--muted))' }}>({twelveHour(v, uiLocale)})</span>}
                  <span style={{ color: 'rgb(var(--muted))' }}>{t('now', { value: f.kind === 'choice' && now ? t(`choices.${s.field}.${String(now)}`) : shown(now) })}</span>
                </div>
                <blockquote style={{ margin: 0, fontSize: '12px', color: 'rgb(var(--muted))', borderLeft: '3px solid rgb(var(--border))', paddingLeft: 8, overflowWrap: 'anywhere' }}>
                  “{s.quote}” <span>({s.file})</span>
                </blockquote>
                {EDITED_IN[s.field] && (
                  <a href={`/${uiLocale}/staff${EDITED_IN[s.field]!.href}`} data-testid={`your-docs-edited-in-${s.field}`}
                    style={{ fontSize: '12px', color: 'rgb(var(--brand))' }}>
                    {t('changeLater', { place: t(`changeLaterPlace.${EDITED_IN[s.field]!.place}`) })}
                  </a>
                )}
                {s.alt && (
                  <div data-testid={`your-docs-alt-${s.field}`} role="note"
                    style={{ fontSize: 13, padding: '6px 8px', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--warning) / 0.5)', background: 'rgb(var(--warning) / 0.08)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span>
                      <strong>{t('website.clash', { value: f.kind === 'choice' ? t(`choices.${s.field}.${String(s.alt.value)}`) : String(s.alt.value) })}</strong>{' '}
                      <span style={{ color: 'rgb(var(--muted))', overflowWrap: 'anywhere' }}>“{s.alt.quote}”</span>
                    </span>
                    <span style={{ color: 'rgb(var(--muted))' }}>{t('website.clashHelp')}</span>
                    <div>
                      <button type="button" className="btn btn-secondary" data-testid={`your-docs-use-alt-${s.field}`} {...hint(tHint('stDocsUseSite'))} style={{ fontSize: 13, minHeight: 32 }}
                        onClick={() => { setValues((x) => ({ ...x, [s.field]: String(s.alt!.value) })); keep(s.field) }}>
                        {t('website.useSite')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {matching.length > 0 && (
            <p data-testid="your-docs-matching" style={{ margin: 0, fontSize: 14, color: 'rgb(var(--success))' }}>
              ✓ {t('matching', { list: matching.map((s) => tf(s.field)).join(', ') })}
            </p>
          )}

          {notes.length > 0 && (
            <div data-testid="your-docs-notes">
              <p style={{ margin: '0 0 6px', fontSize: '14px', fontWeight: 600 }}>{t('notesTitle')}</p>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: '14px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {notes.map((s) => (
                  <li key={s.field} data-testid={`your-docs-note-${s.field}`}><strong>{tf(s.field)}:</strong> {String(s.value)}</li>
                ))}
              </ul>
            </div>
          )}

          {toCheck.length > 0 && (
            <div>
              <button type="button" className="btn btn-primary" onClick={save} disabled={!!busy || checkedCount === 0} data-testid="your-docs-save" {...hint(tHint('docsSave'))}>
                {busy === 'save' ? t('saving') : t('save')}
              </button>
            </div>
          )}
        </div>
      )}
      {msg && <p role="status" data-testid="your-docs-msg" data-ok={msg.ok ? 'true' : 'false'}
        style={{ margin: 0, fontSize: '14px', color: msg.ok ? 'rgb(var(--success))' : 'rgb(var(--danger))' }}>{msg.text}</p>}
    </section>
  )
}
