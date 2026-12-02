import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import path from 'path';

/** Saved staff browser session (gitignored: /tests/e2e/.auth). */
export const STAFF_SESSION_FILE = path.join(__dirname, '..', '.auth', 'staff.json');

// Safety rails for e2e tests that write data.
//
// These tests run against the hosted Supabase project from .env.local, so they must
// never touch a real company. Every write goes through the TEST USER's own session
// (anon key + password sign-in, so RLS scopes it to their company), and setup aborts
// unless that user belongs to the Alpine Campers demo company.
// No service-role key is used anywhere in the e2e suite.

/** Alpine Campers demo company — same constant as lib/demo/alpine-snapshot.ts. */
export const DEMO_COMPANY_ID = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';

/** Prefix for every booking the suite creates, so leftovers are easy to recognise. */
export const E2E_BOOKING_PREFIX = 'E2E-';

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing ${name}. Put E2E_STAFF_EMAIL / E2E_STAFF_PASSWORD (a demo-company staff login) in .env.e2e.local — see tests/e2e/README.md.`,
    );
  }
  return v;
}

/**
 * Signs in as the e2e staff user and verifies they belong to the demo company.
 * Throws (aborting the run) for any other company.
 */
export async function demoStaffClient(): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: requireEnv('E2E_STAFF_EMAIL'),
    password: requireEnv('E2E_STAFF_PASSWORD'),
  });
  if (error || !data.user) throw new Error(`E2E staff sign-in failed: ${error?.message ?? 'no user'}`);

  const { data: profile, error: profileError } = await client
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', data.user.id)
    .single();
  if (profileError || !profile) throw new Error(`E2E staff profile not found: ${profileError?.message ?? ''}`);
  if (profile.company_id !== DEMO_COMPANY_ID) {
    throw new Error(
      `REFUSING TO RUN: E2E_STAFF_EMAIL belongs to company ${profile.company_id}, not the demo company ${DEMO_COMPANY_ID}. ` +
        'These tests create and complete checklists and must only ever run against demo data.',
    );
  }
  return { client, userId: data.user.id };
}
