'use client'

import { locales, type Locale } from '@/i18n'

// Automatic translation for staff screens: fills the other languages of name/description
// fields from one source language through /api/staff/translate (OpenAI, managers only).
// Only empty languages are filled unless `overwrite` is set; staff can edit every result.

export type I18nText = Partial<Record<Locale, string>>

export interface FillResult { fields: I18nText[]; filled: Locale[]; error: string | null }

/** The language to translate from: the staff member's working language if it has text,
 *  else the company's default guest language, else the first language with text. */
export function pickSource(main: Locale, fallback: Locale, field: I18nText): Locale {
  if (field[main]?.trim()) return main
  if (field[fallback]?.trim()) return fallback
  return locales.find((l) => field[l]?.trim()) ?? main
}

/** True when any language other than `source` already has text in one of the fields. */
export function hasOtherLanguages(fields: I18nText[], source: Locale): boolean {
  return fields.some((f) => locales.some((l) => l !== source && !!f[l]?.trim()))
}

export async function fillTranslations(fields: I18nText[], source: Locale, overwrite = false): Promise<FillResult> {
  const idx = fields.map((f, i) => (f[source]?.trim() ? i : -1)).filter((i) => i >= 0)
  const targets = locales.filter((l) => l !== source && idx.some((i) => overwrite || !fields[i][l]?.trim()))
  if (idx.length === 0 || targets.length === 0) return { fields, filled: [], error: null }

  const res = await fetch('/api/staff/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, targets, texts: idx.map((i) => fields[i][source]!.trim()) }),
  }).catch(() => null)
  const json = (res ? await res.json().catch(() => ({})) : {}) as { translations?: Record<string, unknown>; error?: string }
  if (!res?.ok || !json.translations) return { fields, filled: [], error: json.error ?? 'failed' }

  const out = fields.map((f) => ({ ...f }))
  const filled = new Set<Locale>()
  for (const l of targets) {
    const arr = json.translations[l]
    if (!Array.isArray(arr)) continue
    idx.forEach((fi, k) => {
      const v = arr[k]
      if ((overwrite || !out[fi][l]?.trim()) && typeof v === 'string' && v.trim()) {
        out[fi][l] = v
        filled.add(l)
      }
    })
  }
  return { fields: out, filled: locales.filter((l) => filled.has(l)), error: null }
}
