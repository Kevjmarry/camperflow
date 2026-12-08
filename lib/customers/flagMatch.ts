/**
 * Match a typed e-mail / phone against clients flagged "don't rent / don't contact" (migration 145).
 * Phones compare on their last 9 digits, so "0905 000 444" matches "+421 905 000 444".
 */

export interface FlaggedClient {
  email: string | null;
  phone: string | null;
  do_not_contact_reason: string | null;
}

const PHONE_TAIL = 9;

function phoneTail(raw: string | null | undefined): string {
  const d = (raw ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-PHONE_TAIL) : '';
}

function normEmail(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

export function findFlaggedClient<T extends FlaggedClient>(
  flagged: T[],
  email: string | null | undefined,
  phone: string | null | undefined,
): T | null {
  const e = normEmail(email);
  const p = phoneTail(phone);
  if (!e && !p) return null;
  return flagged.find((c) => (e !== '' && normEmail(c.email) === e) || (p !== '' && phoneTail(c.phone) === p)) ?? null;
}
