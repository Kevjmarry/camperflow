// First name + surname (migration 216). The database keeps the one-field name in step; this file is
// the app side of the same split rule (supabase/migrations/216: split_person_name).

/** Split a one-field name: last word = surname, the rest = first name. A leading "[?]"/"?" marker
 *  (unknown guest from an import) is ignored. One word = first name only. */
export function splitName(full: string | null | undefined): { first: string; last: string } {
  const clean = (full ?? '').replace(/^\s*(\[\?\]|\?)\s*/, '').trim().replace(/\s+/g, ' ')
  if (!clean) return { first: '', last: '' }
  const words = clean.split(' ')
  if (words.length === 1) return { first: words[0], last: '' }
  return { first: words.slice(0, -1).join(' '), last: words[words.length - 1] }
}

export const joinName = (first: string, last: string) => [first.trim(), last.trim()].filter(Boolean).join(' ')

/** A name the split rule may have got wrong: no surname, or more than three words. */
export function nameNeedsCheck(full: string | null | undefined, last?: string | null): boolean {
  const clean = (full ?? '').replace(/^\s*(\[\?\]|\?)\s*/, '').trim()
  if (!clean) return false
  return !(last ?? splitName(clean).last) || clean.split(/\s+/).length > 3
}

/** The name in a guest e-mail greeting (Kevin 2026-12-23):
 *  SK / CS "p. {surname}" (p. = pán / pani), other languages the full name, no title.
 *  Empty when there is no surname in SK / CS (the greeting then has no name). */
export function greetingName(locale: string | null | undefined, full: string | null | undefined, parts?: { first?: string | null; last?: string | null }): string {
  const split = splitName(full)
  const first = (parts?.first ?? '').trim() || split.first
  const last = (parts?.last ?? '').trim() || (parts?.first ? '' : split.last)
  const lang = (locale ?? '').slice(0, 2).toLowerCase()
  if (lang === 'sk' || lang === 'cs') return last ? `p. ${last}` : ''
  return joinName(first, last)
}
