'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import { createClient } from '@/lib/supabase/client'
import { isValidIban } from '@/lib/payments/qr'
import type { CallChecklist, CallLine } from '@/lib/staff/callChecklist'

// Onboarding call checklist (support access PR 2). One line per thing the company needs; one-tap
// answers save straight to company_settings (scoped by the company's id, RLS on top); "Asked,
// waiting for the customer" and a note per line go into company_settings.onboarding_call (233).

type Notes = Record<string, { asked?: boolean; note?: string }>

export default function CallChecklistClient({ data }: { data: CallChecklist }) {
  const t = useTranslations('callChecklist')
  const th = useTranslations('hints')
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [iban, setIban] = useState('')
  const [notes, setNotes] = useState<Notes>(() => Object.fromEntries(data.lines.map((l) => [l.key, { asked: l.asked, note: l.note }])))
  const [drafts, setDrafts] = useState<Record<string, string>>(() => Object.fromEntries(data.lines.map((l) => [l.key, l.note])))

  const doneCount = data.lines.filter((l) => l.done).length

  const save = async (key: string, patch: Record<string, unknown>) => {
    setBusy(key); setError(null)
    const { error: e } = await supabase.from('company_settings').update(patch).eq('id', data.companyId)
    setBusy(null)
    if (e) { setError(t('saveFailed')); return false }
    router.refresh()
    return true
  }

  // Ticks and notes show at once and are saved one after another, each with everything known so
  // far (a note typed while the tick is still saving is not lost); put back if a save fails.
  const notesRef = useRef(notes)
  const savedRef = useRef(notes)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const saveNotes = (key: string, next: { asked?: boolean; note?: string }) => {
    const all: Notes = { ...notesRef.current, [key]: { ...notesRef.current[key], ...next } }
    notesRef.current = all
    setNotes(all)
    queue.current = queue.current.then(async () => {
      const latest = notesRef.current
      const clean: Notes = Object.fromEntries(Object.entries(latest)
        .filter(([, v]) => v.asked || (v.note ?? '').trim())
        .map(([k, v]) => [k, { asked: v.asked === true, note: (v.note ?? '').trim().slice(0, 500) }]))
      if (await save(`${key}:note`, { onboarding_call: clean })) savedRef.current = latest
      else { notesRef.current = savedRef.current; setNotes(savedRef.current) }
    })
    return queue.current
  }

  const answer = (l: CallLine) => {
    const a = l.answer
    if (!a) return null
    const btn = (label: string, k: string, patch: Record<string, unknown>, selected: boolean) => (
      <button key={k} type="button" className={selected ? 'btn btn-primary' : 'btn btn-secondary'} disabled={!!busy}
        onClick={() => save(l.key, patch)} data-testid={`call-answer-${l.key}`} {...hint(th('stCallAnswer'))} data-value={k} aria-pressed={selected}
        style={{ fontSize: 13, padding: '6px 12px' }}>
        {label}
      </button>
    )
    if (a.kind === 'pickupTime' || a.kind === 'returnTime') {
      const col = a.kind === 'pickupTime' ? 'pickup_time' : 'dropoff_time'
      return a.options.map((o) => btn(o, o, { [col]: o }, l.value === o))
    }
    if (a.kind === 'deposit') {
      return a.options.map((o) => o === 'none'
        ? btn(t('answers.noDeposit'), 'none', { deposit_method: 'none' }, l.value === '0')
        : btn(new Intl.NumberFormat(undefined, { style: 'currency', currency: data.currency, maximumFractionDigits: 0 }).format(o), String(o),
            { deposit_amount: o, ...(l.value === '0' || !l.done ? { deposit_method: 'handover' } : {}) }, false))
    }
    if (a.kind === 'paymentSplit') {
      return a.options.map((o) => o === 'full'
        ? btn(t('answers.fullUpfront'), 'full', { payments_enabled: true, payment_first_kind: 'full' }, l.value === '100%')
        : btn(t('answers.percentFirst', { n: o }), o, { payments_enabled: true, payment_first_kind: 'percent', payment_first_value: Number(o) }, l.value === `${o}%`))
    }
    // bank
    const normal = iban.replace(/\s+/g, '').toUpperCase()
    return (
      <form key="bank" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', flex: '1 1 260px' }}
        onSubmit={async (e) => {
          e.preventDefault()
          if (!isValidIban(normal)) { setError(t('answers.ibanInvalid')); return }
          if (await save(l.key, { payment_iban: normal })) setIban('')
        }}>
        <input className="input" value={iban} onChange={(e) => setIban(e.target.value)} placeholder="SK00 0000 0000 0000 0000 0000"
          aria-label={t('lines.bank.label')} data-testid="call-iban" style={{ flex: '1 1 200px', minWidth: 0 }} />
        <button type="submit" className="btn btn-primary" disabled={!!busy || !normal} data-testid="call-iban-save" style={{ fontSize: 13, padding: '6px 12px' }}>
          {t('answers.save')}
        </button>
      </form>
    )
  }

  return (
    <div className="surface page-surface" data-testid="call-checklist">
      <h1 style={{ fontSize: 24, marginBottom: 'var(--space-2)' }}>{t('title')}</h1>
      <p className="helper-text" style={{ marginBottom: 'var(--space-2)' }}>{t('intro')}</p>
      <p data-testid="call-progress" style={{ fontWeight: 600, marginBottom: 'var(--space-4)' }}>
        {t('progress', { done: doneCount, total: data.lines.length })}
      </p>
      {error && <p role="alert" style={{ color: 'rgb(var(--error))', marginBottom: 'var(--space-3)' }}>{error}</p>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 'var(--space-2)' }}>
        {data.lines.map((l) => {
          const n = notes[l.key] ?? {}
          const state = l.done ? 'done' : n.asked ? 'asked' : 'missing'
          const color = state === 'done' ? 'var(--success)' : state === 'asked' ? 'var(--warning)' : 'var(--error)'
          return (
            <li key={l.key} data-testid="call-line" data-key={l.key} data-state={state}
              style={{ padding: 'var(--space-3)', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', display: 'grid', gap: 'var(--space-2)' }}>
              <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 9999, background: `rgb(${color} / 0.12)`, color: `rgb(${color})`, whiteSpace: 'nowrap' }}>
                  {t(`state.${state}`)}
                </span>
                <span style={{ fontWeight: 600, flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>{t(`lines.${l.key}.label`)}</span>
                {l.value && <span data-testid="call-value" style={{ fontSize: 13, color: 'rgb(var(--text-secondary))' }}>{l.value}</span>}
                <Link href={l.href} {...hint(th('stCallOpenPage'))} style={{ fontSize: 13 }}>{t('openPage')}</Link>
              </div>
              <p className="helper-text" style={{ margin: 0, fontSize: 13 }}>{t(`lines.${l.key}.ask`)}</p>
              {l.answer && <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>{answer(l)}</div>}
              {!l.done && (
                <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                    <input type="checkbox" checked={n.asked === true} disabled={!!busy} data-testid="call-asked"
                      onChange={(e) => saveNotes(l.key, { asked: e.target.checked })} />
                    {t('asked')}
                  </label>
                  <input className="input" value={drafts[l.key] ?? ''} maxLength={500} placeholder={t('notePlaceholder')} data-testid="call-note"
                    onChange={(e) => setDrafts((d) => ({ ...d, [l.key]: e.target.value }))}
                    onBlur={() => { if ((drafts[l.key] ?? '') !== (n.note ?? '')) void saveNotes(l.key, { note: drafts[l.key] ?? '' }) }}
                    style={{ flex: '1 1 220px', minWidth: 0, fontSize: 13 }} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
