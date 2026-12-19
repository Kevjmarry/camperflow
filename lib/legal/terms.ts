// Digital booking flow, Phase 1 (migration 105): versioned T&C per company and language.
// Files live in the public legal-documents bucket at {company_id}/terms/{locale}/{sha256}.pdf;
// the name is the file's fingerprint, so a published file can never be swapped.

export const LEGAL_BUCKET = 'legal-documents'
export const TERMS_LOCALES = ['sk', 'en', 'de', 'pl', 'cs'] as const
export type TermsLocale = (typeof TERMS_LOCALES)[number]
export const MAX_TERMS_PDF_BYTES = 4 * 1024 * 1024 // Vercel caps request bodies at 4.5 MB

export interface LegalDocument {
  id: string
  locale: TermsLocale
  version: number
  title: string
  storage_path: string
  sha256: string
  published_at: string
  retired_at: string | null
}

export const isTermsLocale = (v: unknown): v is TermsLocale =>
  typeof v === 'string' && (TERMS_LOCALES as readonly string[]).includes(v)

export const termsPath = (companyId: string, locale: TermsLocale, sha256: string) =>
  `${companyId}/terms/${locale}/${sha256}.pdf`

/** Public link to a published T&C PDF (the bucket is public: T&C are public documents). */
export const termsPublicUrl = (storagePath: string) =>
  `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${LEGAL_BUCKET}/${storagePath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`

// "Publish a new version" form (Setup → Terms & contracts): the browser uploads the PDF straight
// to storage (Vercel caps request bodies at 4.5 MB; the bucket allows 10 MB), then
// /api/staff/legal/terms/publish re-reads it, checks it and publishes it.
export const MAX_TERMS_UPLOAD_BYTES = 10 * 1024 * 1024
export const MAX_TERMS_TITLE = 100

/** The first bytes of every PDF. */
export const isPdfBytes = (bytes: Uint8Array) =>
  bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d

/** A version's effective date: its publish moment as a calendar day in the COMPANY'S time zone
 *  (00:30 in Bratislava is that day, though it is still the day before in UTC). Contracts print
 *  the same day as {{terms.effective_date}}, in their own date format (lib/contracts/fields.ts). */
export function termsEffectiveDate(iso: string, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(new Date(iso))
}
