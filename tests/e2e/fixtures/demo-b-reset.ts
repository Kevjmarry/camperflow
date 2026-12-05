import type { SupabaseClient } from '@supabase/supabase-js';
import { ALPINE_B_DEMO_ID } from './demo-guard';

// Clean-up for "Alpine Demo B (e2e)", the test-only company the WebKit run uses. It never has
// real bookings, so everything operational in it is test data: delete it. Runs with the test
// user's own session (RLS: own company only), no service-role key. Alpine keeps its snapshot
// reset (/api/staff/demo/reset), which only works for Alpine.

const TABLES = ['checklist_instances', 'vehicle_issues', 'vehicle_blocks', 'bookings', 'guest_feedback'] as const;

export async function resetDemoB(client: SupabaseClient, userId: string): Promise<string> {
  const { data: profile } = await client.from('staff_profiles').select('company_id').eq('auth_user_id', userId).single();
  if (profile?.company_id !== ALPINE_B_DEMO_ID) throw new Error('REFUSING TO RESET: the test user is not in Alpine Demo B');

  const done: string[] = [];
  for (const table of TABLES) {
    const { error, count } = await client.from(table).delete({ count: 'exact' }).eq('company_id', ALPINE_B_DEMO_ID);
    if (error && table === 'bookings') throw new Error(`Alpine B reset: ${table}: ${error.message}`);
    done.push(`${table}: ${error ? `skipped (${error.message})` : count ?? 0}`);
  }
  return done.join(', ');
}
