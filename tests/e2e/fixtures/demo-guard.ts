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
export const ALPINE_DEMO_ID = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
/** "Alpine Demo B (e2e)": a test-only copy of Alpine's setup (supabase/scripts/demo_b_setup.sql),
 *  so CI can run the WebKit tests at the same time as the Chromium ones. */
export const ALPINE_B_DEMO_ID = 'e2eb0000-0000-4000-8000-00000000000b';

/** The demo company this run uses: E2E_DEMO_COMPANY=b → Alpine B, otherwise Alpine. Never any other. */
export const DEMO_COMPANY_ID = process.env.E2E_DEMO_COMPANY === 'b' ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;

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

type DemoStaff = { client: SupabaseClient; userId: string };

// One sign-in per test worker, shared by every spec file (workers: 1, so usually one per
// run). Each password sign-in writes auth session rows in the hosted DB; re-signing in
// for every spec used up the project's disk IO budget.
let cached: { promise: Promise<DemoStaff>; expiresAt: number } | null = null;
const REFRESH_MARGIN_MS = 5 * 60_000; // sign in again when < 5 min of the token is left

/**
 * Signs in as the e2e staff user and verifies they belong to the demo company.
 * Throws (aborting the run) for any other company. The verified login is reused
 * until its access token is close to expiring.
 */
export async function demoStaffClient(): Promise<DemoStaff> {
  if (cached && cached.expiresAt - Date.now() > REFRESH_MARGIN_MS) return cached.promise;
  const entry = { promise: signInDemoStaff(), expiresAt: Infinity };
  cached = entry;
  try {
    const staff = await entry.promise;
    const { data } = await staff.client.auth.getSession();
    entry.expiresAt = (data.session?.expires_at ?? 0) * 1000;
    return staff;
  } catch (e) {
    if (cached === entry) cached = null; // don't keep a failed sign-in
    throw e;
  }
}

async function signInDemoStaff(): Promise<DemoStaff> {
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

/** The company's current year: demo companies are frozen on company_settings.demo_frozen_date and the
 *  app's year pickers follow it (tests broke on 2027-01-01 when the real year moved past it). */
export async function companyYear(client: SupabaseClient): Promise<number> {
  const { data } = await client.from('company_settings').select('demo_frozen_date').eq('id', DEMO_COMPANY_ID).maybeSingle();
  const frozen = (data as { demo_frozen_date: string | null } | null)?.demo_frozen_date;
  return frozen ? Number(frozen.slice(0, 4)) : new Date().getFullYear();
}
