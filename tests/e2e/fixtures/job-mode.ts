import type { SupabaseClient } from '@supabase/supabase-js';
import { DEMO_COMPANY_ID } from './demo-guard';

export type JobMode = 'assign' | 'first_come' | 'earliest';

/**
 * 244: puts the demo company on a job mode for a spec and returns a function that puts the old mode
 * back. The demo companies start on 'assign' (a manager gives out the jobs), so specs that claim jobs
 * switch to 'earliest' or 'first_come' first. Tests run one at a time (workers: 1), so the switch
 * doesn't reach another spec.
 */
export async function setJobMode(db: SupabaseClient, mode: JobMode): Promise<() => Promise<void>> {
  const { data, error } = await db.from('company_settings').select('job_mode').eq('id', DEMO_COMPANY_ID).single();
  if (error) throw new Error(`read job_mode: ${error.message}`);
  const before = (data as { job_mode: JobMode }).job_mode;
  const set = await db.from('company_settings').update({ job_mode: mode }).eq('id', DEMO_COMPANY_ID).select('id');
  if (set.error || !set.data?.length) throw new Error(`set job_mode: ${set.error?.message ?? 'no row'}`);
  return async () => {
    await db.from('company_settings').update({ job_mode: before }).eq('id', DEMO_COMPANY_ID);
  };
}
