// To do count lines (staff step plans, 2027-01-01): one line with a number, not one per booking.
// They are not counted as "office jobs" on Today, whose own lines cover them. Kept apart from
// getOpsTodo.ts so client components can import it (that file uses the server Supabase client).
export const OPS_TODO_COUNT_KINDS: string[] = ['requests', 'guest_reports', 'time_off', 'problems']
