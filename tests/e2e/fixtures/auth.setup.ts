import { test as setup, expect } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import { ALPINE_DEMO_ID, DEMO_COMPANY_ID, demoStaffClient, requireEnv, STAFF_SESSION_FILE } from './demo-guard';
import { resetDemoB } from './demo-b-reset';

// Staff session setup. Signs in from Node (never by typing into the browser, so the
// password can't end up in traces/reports uploaded as CI artifacts), then hands the
// browser only the resulting session cookies, in the exact format the app's
// @supabase/ssr client reads. Aborts unless the e2e user is in the demo company.
// Then resets the demo company to its snapshot (leftovers of cancelled runs).

setup('authenticate as demo-company staff', async ({ page, baseURL }) => {
  const { client, userId } = await demoStaffClient(); // throws unless the user is in the demo company

  // Vercel Deployment Protection on preview URLs: send the automation-bypass secret
  // once as a HEADER (never in a URL — URLs end up in traces/error files). Vercel
  // answers with a bypass cookie that is saved with the session below.
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) {
    const res = await page.context().request.get('/', {
      headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' },
      maxRedirects: 0,
    });
    expect(res.status(), 'Vercel protection bypass rejected — check VERCEL_AUTOMATION_BYPASS_SECRET').toBeLessThan(400);
  }

  // Sign in with the same cookie-based client the app uses, capturing the cookies it sets.
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value } of cookies) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
  const { error } = await supabase.auth.signInWithPassword({
    email: requireEnv('E2E_STAFF_EMAIL'),
    password: requireEnv('E2E_STAFF_PASSWORD'),
  });
  if (error) throw new Error(`E2E staff sign-in failed: ${error.message}`);
  expect(jar.size, 'sign-in produced no session cookies').toBeGreaterThan(0);

  const origin = new URL(baseURL!);
  await page.context().addCookies(
    [...jar].map(([name, value]) => ({
      name,
      value,
      domain: origin.hostname,
      path: '/',
      sameSite: 'Lax' as const,
      secure: origin.protocol === 'https:',
      httpOnly: false,
      expires: Math.floor(Date.now() / 1000) + 3600,
    })),
  );

  // Prove the session works in the app before saving it.
  await page.goto('/en/staff/checklists');
  await expect(page).not.toHaveURL(/\/staff\/login/, { timeout: 60_000 });

  // The install banner sits over bottom buttons on phones: dismissed for every test, as a user would.
  await page.evaluate(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  await page.context().storageState({ path: STAFF_SESSION_FILE });

  // Also reset the demo company BEFORE the run: a cancelled run never reaches the teardown, and its
  // E2E-… bookings would otherwise stay on the demo Operations screen. Same opt-out as the teardown.
  if (process.env.E2E_SKIP_DEMO_RESET !== '1' && DEMO_COMPANY_ID !== ALPINE_DEMO_ID) {
    console.log(`[e2e] Alpine B cleaned before the run: ${await resetDemoB(client, userId)}`);
  } else if (process.env.E2E_SKIP_DEMO_RESET !== '1') {
    const res = await page.context().request.post('/api/staff/demo/reset', { data: { confirmRestore: true }, timeout: 120_000 });
    expect(res.ok(), `demo reset before the run failed: ${res.status()}`).toBe(true);
    // Test baseline: the showcase story (lib/demo/story.ts part 3) adds pickup sites, active
    // discounts and a 4.25 t van (C1 licence). The suite expects none of these unless a test sets
    // them up itself, so they are off during the run; the teardown's reset brings them back.
    const steps = await Promise.all([
      client.from('company_locations').delete().eq('company_id', ALPINE_DEMO_ID),
      client.from('discounts').update({ active: false }).eq('company_id', ALPINE_DEMO_ID),
      client.from('vehicles').update({ max_weight_kg: null }).eq('company_id', ALPINE_DEMO_ID).gt('max_weight_kg', 3500),
    ]);
    for (const s of steps) expect(s.error, `test baseline: ${s.error?.message}`).toBeNull();
  }
});
