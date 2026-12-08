import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Phase 0 (migration 104): evidence storage.
//   - Staff may write only into their own company's folder (already true live; kept as a guard).
//   - ID document photos live in the private bucket: not readable by link or by anon, only
//     by staff of the company (directly or through /api/staff/evidence-file).
// Uses small test files under the demo company's folder and removes them afterwards.

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const OTHER_COMPANY = '00000000-0000-4000-8000-000000000000';
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
const folder = (company: string, group: string) => `${company}/e2e-${RUN}_E2E/handover/${group}`;
const vehiclePath = `${folder(DEMO_COMPANY_ID, 'general')}/${RUN}_vehicle.jpg`;
const idPath = `${folder(DEMO_COMPANY_ID, 'id')}/${RUN}_id.jpg`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test.afterAll(async () => {
  if (!db) return;
  await db.storage.from('checklist-evidence').remove([vehiclePath]);
  await db.storage.from('checklist-id-documents').remove([idPath]);
});

test('staff can upload vehicle photos only into their own company folder', async () => {
  const own = await db.storage.from('checklist-evidence').upload(vehiclePath, JPEG, { contentType: 'image/jpeg' });
  expect(own.error).toBeNull();

  const other = await db.storage.from('checklist-evidence')
    .upload(`${folder(OTHER_COMPANY, 'general')}/${RUN}.jpg`, JPEG, { contentType: 'image/jpeg' });
  expect(other.error).not.toBeNull();

  const anonUpload = await anon.storage.from('checklist-evidence')
    .upload(`${folder(DEMO_COMPANY_ID, 'general')}/${RUN}_anon.jpg`, JPEG, { contentType: 'image/jpeg' });
  expect(anonUpload.error).not.toBeNull();
});

test('ID photos are private: staff can read them, a public link and anonymous visitors cannot', async ({ request }) => {
  const up = await db.storage.from('checklist-id-documents').upload(idPath, JPEG, { contentType: 'image/jpeg' });
  expect(up.error).toBeNull();

  const otherCompany = await db.storage.from('checklist-id-documents')
    .upload(`${folder(OTHER_COMPANY, 'id')}/${RUN}.jpg`, JPEG, { contentType: 'image/jpeg' });
  expect(otherCompany.error).not.toBeNull();

  const staffRead = await db.storage.from('checklist-id-documents').download(idPath);
  expect(staffRead.error).toBeNull();

  const anonRead = await anon.storage.from('checklist-id-documents').download(idPath);
  expect(anonRead.error).not.toBeNull();

  const publicUrl = anon.storage.from('checklist-id-documents').getPublicUrl(idPath).data.publicUrl;
  expect((await request.get(publicUrl)).status()).not.toBe(200);
});

test('the staff photo route shows own-company ID photos and nothing else', async ({ page }) => {
  // page.request carries the signed-in staff session cookies.
  const ok = await page.request.get(`/api/staff/evidence-file?path=${encodeURIComponent(idPath)}`);
  expect(ok.status()).toBe(200);
  expect(ok.headers()['content-type']).toContain('image/jpeg');

  const foreign = await page.request.get(`/api/staff/evidence-file?path=${encodeURIComponent(`${folder(OTHER_COMPANY, 'id')}/${RUN}.jpg`)}`);
  expect(foreign.status()).toBe(404);

  const notId = await page.request.get(`/api/staff/evidence-file?path=${encodeURIComponent(vehiclePath)}`);
  expect(notId.status()).toBe(404);
});

test('the photo route and the move need a signed-in staff member', async ({ playwright, baseURL }) => {
  // No staff session; only the Vercel preview bypass header, so the app itself answers.
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get(`/api/staff/evidence-file?path=${encodeURIComponent(idPath)}`)).status()).toBe(401);
  expect((await ctx.post('/api/staff/storage/secure-id-photos')).status()).toBe(401);
  await ctx.dispose();
});

test('moving old ID photos runs for the demo admin and reports its progress', async ({ page }) => {
  const startedAt = Date.now();
  const res = await page.request.post('/api/staff/storage/secure-id-photos', { timeout: 60_000 });
  // Small batches with a time budget: one call finishes well inside the 60 s function limit.
  expect(Date.now() - startedAt).toBeLessThan(50_000);
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(typeof body.done).toBe('boolean');
  expect(typeof body.moved).toBe('number');
  expect(body.moved).toBeLessThanOrEqual(25);
  expect(typeof body.remaining).toBe('number');
});
