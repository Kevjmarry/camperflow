// ID document photo retention (migration 129). Pure rules, shared by the nightly job and tests.

export const ID_PHOTO_RETENTION = { min: 1, max: 365, default: 30 } as const

export interface RetentionBooking {
  status: string
  return_at: string | null
  pickup_at: string | null
  id_photos_deleted_at: string | null
}

/** When the booking's ID photos are due for deletion, or null if never (trip not finished). */
export function idPhotosDueAt(b: RetentionBooking, retentionDays: number): Date | null {
  if (b.id_photos_deleted_at) return null
  if (b.status !== 'completed' && b.status !== 'cancelled') return null
  const end = b.return_at ?? b.pickup_at
  if (!end) return null
  const days = Number.isInteger(retentionDays) && retentionDays >= ID_PHOTO_RETENTION.min && retentionDays <= ID_PHOTO_RETENTION.max
    ? retentionDays : ID_PHOTO_RETENTION.default
  const t = new Date(end).getTime()
  if (!Number.isFinite(t)) return null
  return new Date(t + days * 86_400_000)
}

export function isIdPhotosDue(b: RetentionBooking, retentionDays: number, now: Date = new Date()): boolean {
  const due = idPhotosDueAt(b, retentionDays)
  return !!due && due.getTime() <= now.getTime()
}

/** The company's "now": its frozen demo date when one is set (migration 063), else the real time. */
export function companyNow(demoFrozenDate: string | null | undefined, now: Date = new Date()): Date {
  const t = demoFrozenDate ? new Date(demoFrozenDate).getTime() : NaN
  return Number.isFinite(t) ? new Date(t) : now
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** True for a booking folder name ("{booking_id}_{surname}") that belongs to this booking. */
export function isBookingFolder(folder: string, bookingId: string): boolean {
  return UUID_RE.test(bookingId) && (folder === bookingId || folder.startsWith(`${bookingId}_`))
}
