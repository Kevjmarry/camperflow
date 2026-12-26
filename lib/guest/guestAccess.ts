// Guest access: a booking opens only with its booking number AND its secret
// guest_access_token, both carried by the link / QR code staff send to the guest
// (?code=…&token=…). The number alone is guessable (BK-YYYYMMDD-XXXX), so it is
// never enough on its own. Every guest page passes the token on in its links.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** Normalises the token from the query string (null when missing or malformed). */
export function readGuestToken(raw: string | string[] | undefined): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  let t: string;
  try { t = decodeURIComponent(v ?? '').trim(); } catch { return null; } // malformed % → no booking
  return UUID_RE.test(t) ? t : null;
}

/** RPC arguments for get_guest_booking. A missing token matches no booking. */
export function guestBookingArgs(code: string, token: string | null) {
  return { p_code: code, p_token: token ?? NIL_UUID };
}

/** "code=…&token=…" for links between guest pages. */
export function guestQuery(code: string, token: string | null): string {
  const q = `code=${encodeURIComponent(code)}`;
  return token ? `${q}&token=${encodeURIComponent(token)}` : q;
}

/** "?token=…" (or "") for path-based guest links such as /guest/bookings/{code}. */
export function guestTokenQuery(token: string | null): string {
  return token ? `?token=${encodeURIComponent(token)}` : '';
}
