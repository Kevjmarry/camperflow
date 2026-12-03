import type { SupabaseClient } from '@supabase/supabase-js';

// Missed handover: the pickup day has ended in the company's time zone and the
// handover-stage checklist is still not completed. "Now" comes from the DB's
// get_company_now(), which honours the demo company's frozen date (migration 063),
// so the Operations list and the checklist screen always agree.

/** YYYY-MM-DD of an instant in the given IANA time zone. */
export function companyDateStr(iso: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    typeof iso === 'string' ? new Date(iso) : iso,
  );
}

/** True when the pickup's calendar day (company time zone) is before today's. */
export function isPickupDayOver(pickupAt: string, companyNow: string, timeZone: string): boolean {
  return companyDateStr(pickupAt, timeZone) < companyDateStr(companyNow, timeZone);
}

/** The company's "now" (DB clock, demo-aware) and time zone. Scoped by company_id. */
export async function getCompanyClock(
  supabase: SupabaseClient,
  companyId: string,
): Promise<{ now: string; timeZone: string }> {
  const [{ data: now }, { data: settings }] = await Promise.all([
    supabase.rpc('get_company_now', { p_company_id: companyId }),
    supabase.from('company_settings').select('company_timezone').eq('id', companyId).maybeSingle(),
  ]);
  return {
    now: typeof now === 'string' ? now : new Date().toISOString(),
    timeZone: (settings as { company_timezone?: string } | null)?.company_timezone ?? 'UTC',
  };
}

/** Stored in bookings.staff_metadata.handover_express when a handover is completed as express. */
export type HandoverExpress = {
  reason: string;
  recorded_at: string;
  recorded_by: string | null;
};

/** Stored in bookings.staff_metadata.handover_catch_up when a missed handover is completed late. */
export type HandoverCatchUp = {
  reason: string;
  recorded_at: string;
  recorded_by: string | null;
  pickup_at: string | null;
};
