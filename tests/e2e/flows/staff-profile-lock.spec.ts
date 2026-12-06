import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';

// Migration 115: staff profile lock. Signed-in users can never change a profile's company or
// login; only a manager of the same company can change roles, permissions or active status.
// Staff can still edit their own contact details.
// Demo companies only; every value changed is put back.

test.describe.configure({ mode: 'serial' });

const OTHER_DEMO_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const RANDOM_UUID = '00000000-0000-4000-8000-0000000000aa';

let db: SupabaseClient;
let me: { profile_id: string; company_id: string; phone: string | null; role: string; can_manage: boolean };

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  const { data } = await db.from('staff_profiles').select('profile_id, company_id, phone, role, can_manage').eq('auth_user_id', staff.userId).single();
  me = data!;
});

test('nobody can move their profile to another company or relink its login', async () => {
  const move = await db.from('staff_profiles').update({ company_id: OTHER_DEMO_ID }).eq('profile_id', me.profile_id).select('profile_id');
  expect(move.error?.code ?? 'no error', 'moving to another company').toBe('42501');
  const relink = await db.from('staff_profiles').update({ auth_user_id: RANDOM_UUID }).eq('profile_id', me.profile_id).select('profile_id');
  expect(relink.error, 'relinking the login').not.toBeNull();
  const { data } = await db.from('staff_profiles').select('company_id').eq('profile_id', me.profile_id).single();
  expect(data!.company_id).toBe(DEMO_COMPANY_ID);
});

test('staff can still edit their own contact details', async () => {
  const res = await db.from('staff_profiles').update({ phone: me.phone }).eq('profile_id', me.profile_id).select('profile_id');
  expect(res.error).toBeNull();
  expect(res.data?.length).toBe(1);
});

test('a manager can change a colleague\'s permissions in their own company', async () => {
  expect(me.role === 'admin' || me.can_manage, 'the e2e user is a manager').toBe(true);
  const { data: others } = await db.from('staff_profiles').select('profile_id, can_mechanical')
    .eq('company_id', DEMO_COMPANY_ID).neq('profile_id', me.profile_id).limit(1);
  test.skip(!others?.length, 'the demo company has no other staff member');
  const other = others![0];
  const flip = await db.from('staff_profiles').update({ can_mechanical: !other.can_mechanical })
    .eq('profile_id', other.profile_id).eq('company_id', DEMO_COMPANY_ID).select('can_mechanical');
  expect(flip.error).toBeNull();
  expect(flip.data?.[0]?.can_mechanical).toBe(!other.can_mechanical);
  const back = await db.from('staff_profiles').update({ can_mechanical: other.can_mechanical })
    .eq('profile_id', other.profile_id).eq('company_id', DEMO_COMPANY_ID);
  expect(back.error).toBeNull();
});

// Needs a non-manager demo staff login (E2E_NONMANAGER_EMAIL / E2E_NONMANAGER_PASSWORD, Alpine Demo B only).
test('a non-manager cannot promote themselves or change their own permissions', async () => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  const client = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error } = await client.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  try {
    const { data: p } = await client.from('staff_profiles').select('profile_id, company_id, role, can_manage, can_clean, phone').eq('auth_user_id', auth.user!.id).single();
    expect(p!.company_id, 'the non-manager login must belong to the demo company').toBe(DEMO_COMPANY_ID);
    expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);

    for (const patch of [{ role: 'admin' }, { can_manage: true }, { can_clean: !p!.can_clean }, { active: false }, { can_override_prices: true }]) {
      const res = await client.from('staff_profiles').update(patch).eq('profile_id', p!.profile_id).select('profile_id');
      expect(res.error?.code ?? 'no error', JSON.stringify(patch)).toBe('42501');
    }
    const move = await client.from('staff_profiles').update({ company_id: OTHER_DEMO_ID }).eq('profile_id', p!.profile_id).select('profile_id');
    expect(move.error?.code ?? 'no error').toBe('42501');
    const own = await client.from('staff_profiles').update({ phone: p!.phone }).eq('profile_id', p!.profile_id).select('profile_id');
    expect(own.error).toBeNull();

    const { data: after } = await client.from('staff_profiles').select('role, can_manage, company_id').eq('profile_id', p!.profile_id).single();
    expect(after).toEqual({ role: p!.role, can_manage: p!.can_manage, company_id: DEMO_COMPANY_ID });
  } finally {
    await client.auth.signOut({ scope: 'local' }); // keep other tests' sessions of this login
  }
});
