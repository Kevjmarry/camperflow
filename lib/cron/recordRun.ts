/**
 * Nightly job check (migration 214): each cron route records its run in cron_runs, so
 * cron_health() and the daily GitHub check (.github/workflows/cron-health-check.yml) can tell
 * when a job stopped running or keeps failing.
 *
 * withCronRun wraps a cron route's GET. Unauthorised calls (401, no CRON_SECRET) are not recorded.
 * A response with status 400+ or a thrown error counts as a failed run. Recording never changes the
 * job's own response. It uses the service-role client the cron routes already use (approved per job):
 * cron_runs has no company data and no policies.
 */

import type { NextRequest } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'

export type CronJob = 'sync-calendars' | 'payments' | 'pickup-reminders' | 'purge-id-photos' | 'account-cleanup'

export async function recordCronRun(job: CronJob, ok: boolean, error?: string | null) {
  try {
    const now = new Date().toISOString()
    const row: Record<string, unknown> = { job, last_run_at: now, ok, error: ok ? null : (error || 'failed').slice(0, 500) }
    if (ok) row.last_ok_at = now
    const { error: e } = await createServiceClient().from('cron_runs').upsert(row, { onConflict: 'job' })
    if (e) console.error(`[cron ${job}] could not record run:`, e.message)
  } catch (e) {
    console.error(`[cron ${job}] could not record run:`, e instanceof Error ? e.message : e)
  }
}

export function withCronRun(job: CronJob, handler: (request: NextRequest) => Promise<Response>) {
  return async (request: NextRequest): Promise<Response> => {
    let res: Response
    try {
      res = await handler(request)
    } catch (e) {
      await recordCronRun(job, false, e instanceof Error ? e.message : String(e))
      throw e
    }
    if (res.status === 401) return res
    if (res.status >= 400) {
      let msg = `HTTP ${res.status}`
      try {
        const body = await res.clone().json() as { error?: unknown }
        if (typeof body?.error === 'string') msg = `${msg}: ${body.error}`
      } catch { /* not JSON */ }
      await recordCronRun(job, false, msg)
    } else {
      await recordCronRun(job, true)
    }
    return res
  }
}
