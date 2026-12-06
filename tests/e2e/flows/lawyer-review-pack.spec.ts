import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { unzipSync, strFromU8 } from 'fflate';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_DEMO_ID, requireEnv } from '../fixtures/demo-guard';

// "Get your documents checked by a lawyer" on Terms & contracts: a manager downloads one ZIP with
// the company's own published documents, samples, settings and texts for the lawyer, and copies
// an email in the chosen language. Read-only: nothing is changed. Alpine demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let companyName = '';
let ownTerms = 0;
let ownContracts = 0;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  companyName = ((await db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single()).data!.name as string);
  const { data } = await db.from('legal_documents').select('kind, storage_path, template_body')
    .eq('company_id', DEMO_COMPANY_ID).is('retired_at', null);
  ownTerms = (data ?? []).filter((d) => d.kind === 'terms' && d.storage_path).length;
  ownContracts = (data ?? []).filter((d) => d.kind === 'contract' && d.template_body).length;
});

test('the card shows the email in the chosen language with the company name, and the download works', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const card = page.getByTestId('lawyer-pack');
  await expect(card).toBeVisible({ timeout: 60_000 });

  await card.getByTestId('lawyer-pack-lang').selectOption('en');
  await expect(card.getByTestId('lawyer-pack-subject')).toContainText(`Review of our rental terms and contract – ${companyName}`, { timeout: 30_000 });
  await expect(card.getByTestId('lawyer-pack-body')).toHaveValue(new RegExp(`Kind regards,\\s+${companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  await card.getByTestId('lawyer-pack-lang').selectOption('de');
  await expect(card.getByTestId('lawyer-pack-subject')).toContainText('Prüfung unserer Mietbedingungen', { timeout: 30_000 });

  await card.getByTestId('lawyer-pack-download').click();
  await expect(card.getByTestId('lawyer-pack-msg')).toHaveAttribute('data-ok', 'true', { timeout: 60_000 });
});

test('the ZIP holds only the company’s own documents, samples, settings and the texts for the lawyer', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  await page.goto(`/${LOCALE}/staff/settings/terms`); // same session cookies for page.request
  const res = await page.request.get('/api/staff/legal/review-pack?locale=en', { timeout: 60_000 });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/zip');
  const files = unzipSync(new Uint8Array(await res.body()));
  const names = Object.keys(files);

  for (const f of ['README.txt', '3-settings.txt', '4-how-signing-works.txt', '5-questions.txt']) expect(names).toContain(f);
  // Exactly the company's own current documents: one PDF per T&Cs, a template and a sample per contract.
  expect(names.filter((n) => n.startsWith('1-terms/') && n.endsWith('.pdf'))).toHaveLength(ownTerms);
  expect(names.filter((n) => n.startsWith('2-contracts/') && n.endsWith('-template.txt'))).toHaveLength(ownContracts);
  const samples = names.filter((n) => n.startsWith('2-contracts/') && n.endsWith('-sample.pdf'));
  expect(samples).toHaveLength(ownContracts);
  for (const n of samples) expect(strFromU8(files[n].slice(0, 5))).toBe('%PDF-');

  expect(strFromU8(files['README.txt'])).toContain(`Review pack for ${companyName}`);
  const settings = strFromU8(files['3-settings.txt']);
  const s = (await db.from('company_settings').select('driver_min_age').eq('id', DEMO_COMPANY_ID).single()).data!;
  expect(settings).toContain(`Minimum driver age: ${s.driver_min_age ?? 'not set'}`);
  expect(strFromU8(files['4-how-signing-works.txt'])).toContain('SHA-256');
});

test('signed-out callers are refused, and a bad language is rejected', async ({ playwright, baseURL, page }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get('/api/staff/legal/review-pack?locale=en')).status()).toBe(401);
  await ctx.dispose();
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  expect((await page.request.get('/api/staff/legal/review-pack?locale=xx')).status()).toBe(400);
});

// Needs the non-manager demo login (Alpine Demo B only). Signs in like the app does (cookie
// session) and calls the route with those cookies.
test('staff who are not managers cannot download the pack', async ({ playwright, baseURL }) => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) { if (value) jar.set(name, value); else jar.delete(name); } },
    },
  });
  const { data: auth, error } = await supabase.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  const { data: p } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
  expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      ...(bypass ? { 'x-vercel-protection-bypass': bypass } : {}),
      cookie: [...jar].map(([n, v]) => `${n}=${v}`).join('; '),
    },
  });
  try {
    expect((await ctx.get('/api/staff/legal/review-pack?locale=en')).status()).toBe(403);
    expect((await ctx.get('/api/staff/legal/review-pack?locale=en&format=email')).status()).toBe(403);
  } finally {
    await ctx.dispose();
    await supabase.auth.signOut({ scope: 'local' });
  }
});
