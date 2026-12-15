// "Your documents" (migration 168): the company's own T&Cs, contract and price list, stored
// privately in the company-documents bucket under {company_id}/{uuid}/{file name}. Managers only.
// Used by the setup step 1 reader, the T&C publishing shortcut and the contract template draft.

export const DOCS_BUCKET = 'company-documents'
export const DOC_KINDS = ['terms', 'contract', 'price_list', 'other'] as const
export type DocKind = (typeof DOC_KINDS)[number]
export const DOC_LOCALES = ['sk', 'en', 'de', 'pl', 'cs'] as const
export type DocLocale = (typeof DOC_LOCALES)[number]
export const DOC_MAX_BYTES = 10 * 1024 * 1024
/** How many stored documents one "read" may take (cost stays at a few cents). */
export const DOC_MAX_READ = 5
/** "Set up from your website": the stored text of the company's site is named "<site> website.txt". */
export const WEBSITE_SUFFIX = ' website.txt'

export const DOC_ACCEPT = '.pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain'
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
}

export interface CompanyDocument {
  id: string
  kind: DocKind
  locale: DocLocale | null
  file_name: string
  storage_path: string
  mime_type: string
  size_bytes: number
  sha256: string
  uploaded_at: string
  read_at: string | null
}

export const isDocKind = (v: unknown): v is DocKind => typeof v === 'string' && (DOC_KINDS as readonly string[]).includes(v)
export const isDocLocale = (v: unknown): v is DocLocale => typeof v === 'string' && (DOC_LOCALES as readonly string[]).includes(v)

/** The file's type from its name; null when the reader can't open it. */
export function docMime(fileName: string): string | null {
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  return MIME_BY_EXT[ext] ?? null
}

/** A safe file name for the storage path (letters, digits, dot, dash, underscore). */
export function safeFileName(name: string): string {
  const base = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_')
  return (base.replace(/^[._]+/, '') || 'document').slice(-120)
}

export const docPath = (companyId: string, id: string, fileName: string) => `${companyId}/${id}/${safeFileName(fileName)}`

/** A first guess of what a file is, from its name (the manager can change it). */
export function guessKind(fileName: string): DocKind {
  const n = fileName.toLowerCase()
  if (/(zmluv|smlouv|vertrag|umow|umów|contract|agreement)/.test(n)) return 'contract'
  if (/(cen|price|preis|tarif|cennik)/.test(n)) return 'price_list'
  if (/(podmienk|podmínk|bedingung|regulamin|terms|vop|agb|t&c|tandc)/.test(n)) return 'terms'
  return 'terms'
}

/** A first guess of the document's language, from its name. */
export function guessLocale(fileName: string, fallback: DocLocale): DocLocale {
  const m = fileName.toLowerCase().match(/(?:^|[^a-z])(sk|en|de|pl|cs|cz)(?:[^a-z]|$)/)
  if (!m) return fallback
  return (m[1] === 'cz' ? 'cs' : m[1]) as DocLocale
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
