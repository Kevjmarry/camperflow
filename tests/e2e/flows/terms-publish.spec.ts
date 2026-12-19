import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { termsEffectiveDate } from '../../../lib/legal/terms';

// "Publish a new version" on Setup → Terms & contracts: language, title (= {{terms.version}}),
// PDF up to 10 MB, a confirm step; publishing retires the previous current version of that
// language without changing it. Publishes in Czech, in Demo B only (like terms-acceptance.spec),
// so the Alpine demo keeps its sample terms; any current version satisfies booking requests, so
// the other specs' English terms are unaffected. The versions made here are deleted afterwards
// (allowed while no guest has accepted them).

const LANG = 'cs';
const stamp = Date.now();
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% CamperFlow e2e publish ${stamp} ${tag}\n%%EOF\n`, 'latin1');

let db: SupabaseClient;
let anon: SupabaseClient;
const created: string[] = [];

test('the effective date is the publish day in the company time zone, not UTC', () => {
  // 00:30 in Bratislava on 19 Dec = 23:30 UTC on 18 Dec.
  expect(termsEffectiveDate('2026-12-18T23:30:00Z', 'Europe/Bratislava', 'en-GB')).toBe('19 Dec 2026');
  expect(termsEffectiveDate('2026-12-18T23:30:00Z', 'UTC', 'en-GB')).toBe('18 Dec 2026');
  // Summer time (UTC+2): 00:30 on 1 Jul = 22:30 UTC on 30 Jun.
  expect(termsEffectiveDate('2026-06-30T22:30:00Z', 'Europe/Bratislava', 'en-GB')).toBe('1 Jul 2026');
});

test.describe('publishing from the form', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test terms: Demo B only, so the Alpine demo keeps its sample terms');

  test.beforeAll(async () => {
    ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  test.afterAll(async () => {
    if (!db) return;
    // Newest first: deleting the current version makes the previous one current again.
    for (const id of [...created].reverse()) await db.rpc('delete_legal_version', { p_id: id });
  });

  const versionOf = async (title: string) => {
    const { data, error } = await db.from('legal_documents').select('id, version, storage_path, retired_at, published_at')
      .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', LANG).eq('title', title).maybeSingle();
    if (error) throw error;
    return data as { id: string; version: number; storage_path: string; retired_at: string | null; published_at: string } | null;
  };
  const countVersions = async () => (await db.from('legal_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', LANG)).count ?? 0;

  const fill = async (page: import('@playwright/test').Page, title: string, file: { name: string; mimeType: string; buffer: Buffer }) => {
    const form = page.getByTestId('terms-publish-form');
    await form.getByTestId('terms-publish-language').selectOption(LANG);
    await form.getByTestId('terms-publish-title').fill(title);
    await form.getByTestId('terms-publish-file').setInputFiles(file);
    await form.getByTestId('terms-publish-submit').click();
  };

  const open = async (page: import('@playwright/test').Page) => {
    await page.goto('/en/staff/settings/terms');
    await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
    await expect(page.getByTestId('terms-publish-form')).toBeVisible();
  };

  test('publish two versions: the new one is current, the old one is kept as used with its PDF', async ({ page, request }) => {
    await open(page);
    for (const n of [1, 2]) {
      const title = `E2E-${stamp}.${n}`;
      await fill(page, title, { name: `terms-${n}.pdf`, mimeType: 'application/pdf', buffer: pdf(String(n)) });
      const dialog = page.getByTestId('confirm-dialog');
      await expect(dialog).toContainText(title);
      await expect(dialog).toContainText(`terms-${n}.pdf`);
      await expect(dialog).toContainText('Czech');
      await page.getByTestId('confirm-ok').click();
      await expect(page.getByTestId('terms-publish-done')).toContainText(title, { timeout: 30_000 });
      const v = await versionOf(title);
      expect(v, title).not.toBeNull();
      created.push(v!.id);
      expect(v!.storage_path).toBe(`${DEMO_COMPANY_ID}/terms/${LANG}/${createHash('sha256').update(pdf(String(n))).digest('hex')}.pdf`);
    }
    const first = (await versionOf(`E2E-${stamp}.1`))!;
    const second = (await versionOf(`E2E-${stamp}.2`))!;
    expect(first.retired_at).not.toBeNull();
    expect(second.retired_at).toBeNull();

    const current = page.getByTestId(`terms-row-${LANG}-${second.version}`);
    await expect(current).toContainText(`E2E-${stamp}.2`);
    await expect(current).toContainText('Current, since');
    await page.getByTestId(`terms-older-${LANG}`).locator('summary').click();
    await expect(page.getByTestId(`terms-row-${LANG}-${first.version}`)).toContainText('Used');

    // The old PDF still opens and is unchanged.
    const old = await request.get(anon.storage.from('legal-documents').getPublicUrl(first.storage_path).data.publicUrl);
    expect(old.status()).toBe(200);
    expect(Buffer.from(await old.body()).equals(pdf('1'))).toBe(true);

    // The widget's T&C link for Czech guests is the new version.
    const { data: widget } = await anon.rpc('get_widget_terms', { p_company_id: DEMO_COMPANY_ID, p_locale: LANG });
    expect(JSON.stringify(widget)).toContain(second.id);
  });

  test('a title already used for the language, or a file that is not a PDF, changes nothing', async ({ page }) => {
    await open(page);
    const before = await countVersions();

    await fill(page, `E2E-${stamp}.2`, { name: 'again.pdf', mimeType: 'application/pdf', buffer: pdf('again') });
    await expect(page.getByTestId('terms-publish-error')).toContainText('already used');

    await fill(page, `E2E-${stamp}.3`, { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('just text, not a pdf') });
    await expect(page.getByTestId('terms-publish-error')).toContainText('not a PDF');
    await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
    expect(await countVersions()).toBe(before);
  });

  test('the server checks too: duplicate title, non-PDF, wrong fingerprint, missing file', async ({ page }) => {
    await open(page); // staff session cookies for page.request
    const post = (data: object) => page.request.post('/api/staff/legal/terms/publish', { data });
    const before = await countVersions();

    const dup = await post({ locale: LANG, title: `E2E-${stamp}.1`, sha256: 'a'.repeat(64) });
    expect(dup.status()).toBe(409);
    expect((await dup.json()).error).toBe('title_taken');

    // A non-PDF stored under its own fingerprint (the bucket only checks the declared type).
    const text = Buffer.from('CamperFlow e2e: not a pdf', 'latin1');
    const textSha = createHash('sha256').update(text).digest('hex');
    const up = await db.storage.from('legal-documents').upload(`${DEMO_COMPANY_ID}/terms/${LANG}/${textSha}.pdf`, text, { contentType: 'application/pdf' });
    if (up.error) expect(up.error.message).toMatch(/exists|duplicate/i);
    const notPdf = await post({ locale: LANG, title: `E2E-${stamp}.x`, sha256: textSha });
    expect((await notPdf.json()).error).toBe('not_pdf');

    // A PDF stored under a name that is not its fingerprint.
    const fake = 'b'.repeat(64);
    const up2 = await db.storage.from('legal-documents').upload(`${DEMO_COMPANY_ID}/terms/${LANG}/${fake}.pdf`, pdf('fake'), { contentType: 'application/pdf' });
    if (up2.error) expect(up2.error.message).toMatch(/exists|duplicate/i);
    const mismatch = await post({ locale: LANG, title: `E2E-${stamp}.z`, sha256: fake });
    expect((await mismatch.json()).error).toBe('hash_mismatch');

    const missing = await post({ locale: LANG, title: `E2E-${stamp}.y`, sha256: 'f'.repeat(64) });
    expect((await missing.json()).error).toBe('file_missing');

    const tooLong = await post({ locale: LANG, title: 'x'.repeat(101), sha256: textSha });
    expect((await tooLong.json()).error).toBe('invalid_input');

    expect(await countVersions()).toBe(before);
  });
});
