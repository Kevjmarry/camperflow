import { packingLists } from '@/lib/guest/packing'

// Guest portal PR 6a: the trip pack (one printable page, "Save as PDF" for no-signal moments).
// Only what the company wrote, in the guest's language (Slovak may still use the old single-language
// columns, as on the other guest pages). All columns are ones anon may read (migration 091).

export const PACK_TEXT_FIELDS = ['before_arrival_info', 'important_before_pickup', 'pickup_info', 'rules_and_tips', 'before_return_info', 'return_info'] as const
export type PackTextField = (typeof PACK_TEXT_FIELDS)[number]
export const PACK_SELECT = `${PACK_TEXT_FIELDS.join(', ')}, included_items, faq_items, contact_phone, contact_whatsapp, guest_content_i18n`

type Raw = Record<string, unknown> & { guest_content_i18n?: Record<string, Record<string, unknown> | undefined> | null }

export interface TripPack {
  texts: { field: PackTextField; text: string }[]
  inVan: string[]
  bring: string[]
  faq: { question: string; answer: string }[]
  phone: string | null
  whatsapp: string | null
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

export function tripPack(raw: Raw | null, locale: string): TripPack {
  const lang = locale.toUpperCase()
  const i18n = raw?.guest_content_i18n?.[lang] ?? {}
  const isSk = lang === 'SK'
  const texts = PACK_TEXT_FIELDS
    .map((field) => ({ field, text: str(i18n[field]) ?? (isSk ? str(raw?.[field]) : null) }))
    .filter((x): x is { field: PackTextField; text: string } => !!x.text)
  const faqRaw = Array.isArray(i18n.faq_items) ? i18n.faq_items : isSk && Array.isArray(raw?.faq_items) ? raw!.faq_items as unknown[] : []
  const faq = (faqRaw as { question?: unknown; answer?: unknown }[])
    .map((f) => ({ question: str(f?.question) ?? '', answer: str(f?.answer) ?? '' }))
    .filter((f) => f.question && f.answer)
  const { inVan, bring } = packingLists(raw as Parameters<typeof packingLists>[0], locale)
  return { texts, inVan, bring, faq, phone: str(raw?.contact_phone), whatsapp: str(raw?.contact_whatsapp) }
}

/** True when the company wrote anything for the pack (contact numbers alone don't count). */
export function hasPackContent(p: TripPack): boolean {
  return p.texts.length > 0 || p.inVan.length > 0 || p.bring.length > 0 || p.faq.length > 0
}
