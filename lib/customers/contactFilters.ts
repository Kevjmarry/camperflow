import { isPlaceholderPhone } from './placeholders'
import { nameNeedsCheck } from './names'

// Contacts list filters (Kevin 2026-12-14): find clients to clean up. "Shared phone" = a filler
// number (+421 000 000 000) or a number two or more clients have (same last 9 digits, as
// flagMatch compares phones), so duplicates sit next to each other.

export const CONTACT_FILTERS = ['all', 'noEmail', 'noPhone', 'sharedPhone', 'checkNames', 'blocked', 'family'] as const
export type ContactFilter = (typeof CONTACT_FILTERS)[number]

export interface FilterableContact {
  id: string
  full_name: string | null
  email: string | null
  phone: string | null
  do_not_contact_at?: string | null
  friends_family_at?: string | null
  last_name?: string | null // 216
}

/** Last 9 digits of a phone with at least 8 digits; '' otherwise. */
export function phoneKey(phone: string | null | undefined): string {
  const d = (phone ?? '').replace(/\D/g, '')
  return d.length >= 8 ? d.slice(-9) : ''
}

const hasPhone = (p: string | null | undefined) => (p ?? '').trim() !== ''

/** Clients that match a filter, in the order the filter shows them. */
export function filterContacts<T extends FilterableContact>(list: T[], filter: ContactFilter, nameOf: (c: T) => string): T[] {
  const byName = (a: T, b: T) => nameOf(a).localeCompare(nameOf(b))
  if (filter === 'noEmail') return list.filter((c) => !(c.email ?? '').trim()).sort(byName)
  if (filter === 'noPhone') return list.filter((c) => !hasPhone(c.phone)).sort(byName)
  // 216: names the automatic first name / surname split may have got wrong (no surname, 4+ words).
  if (filter === 'checkNames') return list.filter((c) => nameNeedsCheck(c.full_name, c.last_name)).sort(byName)
  if (filter === 'blocked') return list.filter((c) => !!c.do_not_contact_at).sort(byName)
  if (filter === 'family') return list.filter((c) => !!c.friends_family_at).sort(byName)
  if (filter === 'sharedPhone') {
    const count = new Map<string, number>()
    for (const c of list) { const k = phoneKey(c.phone); if (k) count.set(k, (count.get(k) ?? 0) + 1) }
    const keyOf = (c: T) => (isPlaceholderPhone(c.phone) ? '0' : phoneKey(c.phone))
    return list
      .filter((c) => hasPhone(c.phone) && (isPlaceholderPhone(c.phone) || (count.get(phoneKey(c.phone)) ?? 0) >= 2))
      .sort((a, b) => keyOf(a).localeCompare(keyOf(b)) || byName(a, b))
  }
  return list
}
