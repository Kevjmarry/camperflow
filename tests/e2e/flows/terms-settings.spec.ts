import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Digital booking flow, Phase 1 PR 1 (migration 105): Terms & conditions settings.
// This spec does NOT publish terms for the demo company: once terms are published every widget
// request must accept them, which the widget only does from PR 2 on. Publishing is covered there.
// The one file uploaded here is a fixed tiny PDF, so every run reuses the same path.

const OTHER_COMPANY = '00000000-0000-4000-8000-000000000000';
const PDF = Buffer.from('%PDF-1.4\n% CamperFlow e2e terms fixture\n%%EOF\n', 'latin1');
const SHA = createHash('sha256').update(PDF).digest('hex');
const ownPath = `${DEMO_COMPANY_ID}/terms/en/${SHA}.pdf`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('the terms page loads for a manager with "Your documents" as the one upload place', async ({ page }) => {
  await page.goto('/en/staff/settings/terms');
  await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  // Kevin 2026-12-14: T&Cs and contracts are uploaded only in Your documents, at the top.
  await expect(page.getByTestId('terms-documents').getByTestId('your-docs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('terms-form')).toHaveCount(0);
  await expect(page.getByTestId('terms-file')).toHaveCount(0);
});

test('managers upload only into their own company folder; anonymous visitors cannot upload', async () => {
  const own = await db.storage.from('legal-documents').upload(ownPath, PDF, { contentType: 'application/pdf' });
  if (own.error) expect(own.error.message).toMatch(/exists|duplicate/i); // same file from an earlier run

  const other = await db.storage.from('legal-documents')
    .upload(`${OTHER_COMPANY}/terms/en/${SHA}.pdf`, PDF, { contentType: 'application/pdf' });
  expect(other.error).not.toBeNull();

  const anonUpload = await anon.storage.from('legal-documents')
    .upload(`${DEMO_COMPANY_ID}/terms/de/${SHA}.pdf`, PDF, { contentType: 'application/pdf' });
  expect(anonUpload.error).not.toBeNull();
});

test('a published file cannot be overwritten or deleted, and anyone can read it by link', async ({ request }) => {
  const overwrite = await db.storage.from('legal-documents')
    .upload(ownPath, Buffer.from('%PDF-1.4\n% changed\n%%EOF\n', 'latin1'), { contentType: 'application/pdf', upsert: true });
  expect(overwrite.error).not.toBeNull();

  await db.storage.from('legal-documents').remove([ownPath]);
  const url = anon.storage.from('legal-documents').getPublicUrl(ownPath).data.publicUrl;
  const res = await request.get(url);
  expect(res.status()).toBe(200);
  expect(createHash('sha256').update(await res.body()).digest('hex')).toBe(SHA);
});

test('publishing checks the path, the file and the caller', async () => {
  const wrongPath = await db.rpc('publish_terms_version', {
    p_locale: 'en', p_title: 'E2E', p_storage_path: `${OTHER_COMPANY}/terms/en/${SHA}.pdf`, p_sha256: SHA,
  });
  expect(wrongPath.error?.message).toContain('invalid_input');

  const missing = 'f'.repeat(64);
  const noFile = await db.rpc('publish_terms_version', {
    p_locale: 'en', p_title: 'E2E', p_storage_path: `${DEMO_COMPANY_ID}/terms/en/${missing}.pdf`, p_sha256: missing,
  });
  expect(noFile.error?.message).toContain('file_missing');

  const anonCall = await anon.rpc('publish_terms_version', {
    p_locale: 'en', p_title: 'E2E', p_storage_path: ownPath, p_sha256: SHA,
  });
  expect(anonCall.error).not.toBeNull();

  // Nobody writes the tables directly.
  const direct = await db.from('legal_documents').insert({
    company_id: DEMO_COMPANY_ID, kind: 'terms', locale: 'en', version: 999, title: 'E2E',
    storage_path: ownPath, sha256: SHA,
  });
  expect(direct.error).not.toBeNull();
  const acc = await anon.from('terms_acceptances').select('id').limit(1);
  expect(acc.data ?? []).toHaveLength(0);
});

test('the upload route refuses non-PDF files', async ({ page }) => {
  const res = await page.request.post('/api/staff/legal/terms', {
    multipart: { locale: 'en', title: 'E2E', file: { name: 'terms.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') } },
  });
  expect(res.status()).toBe(400);
  expect((await res.json()).error).toBe('not_pdf');
});

test('the upload route needs a signed-in staff member', async ({ playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  const res = await ctx.post('/api/staff/legal/terms', {
    multipart: { locale: 'en', title: 'E2E', file: { name: 'terms.pdf', mimeType: 'application/pdf', buffer: PDF } },
  });
  expect(res.status()).toBe(401);
  await ctx.dispose();
});
