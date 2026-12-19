import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'crypto';
import { extractText, getDocumentProxy } from 'unpdf';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { buildContractValues, sampleContractSource } from '../../../lib/contracts/fields';

// Setup → Terms & contracts → "Preview PDF" prints the company's CURRENT T&C version and its
// publish day ({{terms.version}}, {{terms.effective_date}}) instead of made-up sample values, in
// the template's language, else in the default guest language with a footer note. Real contracts
// are unchanged (accepted version, else current). English contract dates print day first.

const stamp = Date.now();
const BODY = 'T&C {{terms.version}} effective {{terms.effective_date}}';
const pdfBytes = Buffer.from(`%PDF-1.4\n% CamperFlow e2e preview terms ${stamp}\n%%EOF\n`, 'latin1');

const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Bratislava',
});
const pdfText = async (body: Buffer) => {
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(body)), { mergePages: true });
  return (Array.isArray(text) ? text.join('\n') : text).replace(/\s+/g, ' ');
};

test('English contract dates print day first (19/12/2026), Slovak as before', () => {
  const at = (locale: string) => {
    const src = sampleContractSource(locale, 'Europe/Bratislava');
    src.terms = { title: 'x', publishedAt: '2026-12-18T23:30:00Z' }; // 00:30 on 19 Dec in Bratislava
    return buildContractValues(src)['terms.effective_date'];
  };
  expect(at('en')).toBe('19/12/2026');
  expect(at('sk')).toBe('19. 12. 2026');
});

test.describe('Preview PDF uses the real T&C version', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test terms: Demo B only, so the Alpine demo keeps its sample terms');

  let db: SupabaseClient;
  let created: string | null = null;

  test.beforeAll(async () => {
    ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  });
  test.afterAll(async () => {
    if (db && created) await db.rpc('delete_legal_version', { p_id: created });
  });

  const current = async (locale: string) => (await db.from('legal_documents').select('id, title, published_at')
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', locale).is('retired_at', null).maybeSingle()).data;

  const preview = async (page: import('@playwright/test').Page, locale: string) => {
    await page.goto('/en/staff/settings/terms'); // staff session cookies for page.request
    const res = await page.request.post('/api/staff/legal/contracts/preview', { data: { locale, body: BODY } });
    expect(res.status()).toBe(200);
    return pdfText(Buffer.from(await res.body()));
  };

  test('the template language has a current version: its title and publish day', async ({ page }) => {
    const LANG = 'pl'; // terms-publish.spec uses Czech, so the two can run side by side
    const sha = createHash('sha256').update(pdfBytes).digest('hex');
    const path = `${DEMO_COMPANY_ID}/terms/${LANG}/${sha}.pdf`;
    const up = await db.storage.from('legal-documents').upload(path, pdfBytes, { contentType: 'application/pdf' });
    if (up.error) expect(up.error.message).toMatch(/exists|duplicate/i);
    const title = `E2E-PV-${stamp}`;
    const { data, error } = await db.rpc('publish_terms_version', { p_locale: LANG, p_title: title, p_storage_path: path, p_sha256: sha });
    expect(error, error?.message).toBeNull();
    created = (data as { id: string }).id;
    const v = (await current(LANG))!;
    expect(v.title).toBe(title);

    const text = await preview(page, LANG);
    expect(text).toContain(`T&C ${title} effective ${day(v.published_at, LANG)}`);
    expect(text).not.toContain('2026-12-04.1');
    expect(text).not.toContain('version used');
  });

  test('no version in the template language: the default language one, with a footer note', async ({ page }) => {
    const LANG = 'de';
    test.skip(!!(await current(LANG)), 'Demo B has German terms: nothing to fall back from');
    const { data: s } = await db.from('company_settings').select('default_guest_language').eq('id', DEMO_COMPANY_ID).maybeSingle();
    const fallbackLang = s?.default_guest_language as string | undefined;
    const fallback = fallbackLang && fallbackLang !== LANG ? await current(fallbackLang) : null;

    const text = await preview(page, LANG);
    if (fallback) {
      expect(text).toContain(`T&C ${fallback.title} effective ${day(fallback.published_at, LANG)}`);
      expect(text).toContain(`T&C: ${fallbackLang!.toUpperCase()} version used (no DE version published)`);
    } else {
      expect(text).toContain('T&C 2026-12-04.1'); // sample values stay
      expect(text).toContain('T&C: sample values (no version published)');
    }
  });
});
