// Guest portal PR 1: the packing list. "Already in the van" = the company's included items (Guest
// content page); "bring yourself" = guest_content_i18n.<LANG>.bring_items. One item per line.
// Read with the guest's anon session (both are in the columns anon may read, migration 091).

const lines = (v: unknown) => (typeof v === 'string' ? v.split('\n').map((l) => l.replace(/^[-•*]\s*/, '').trim()).filter(Boolean) : [])

export function packingLists(
  raw: { included_items?: string | null; guest_content_i18n?: Record<string, Record<string, unknown> | undefined> | null } | null,
  locale: string,
): { inVan: string[]; bring: string[] } {
  const lang = locale.toUpperCase()
  const i18n = raw?.guest_content_i18n?.[lang] ?? {}
  // Slovak may still use the old single-language column (as on the booking page).
  const included = (i18n.included_items as string | undefined) || (lang === 'SK' ? raw?.included_items : null)
  return { inVan: lines(included), bring: lines(i18n.bring_items) }
}
