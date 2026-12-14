import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';

// Settings → Terms → Contracts: "Open in editor" on a published version scrolls up to the editor,
// highlights it for a few seconds, puts the cursor in the text and says which version is open.
// Read only on Alpine (uses its sample contract). On Demo B, where the sample may be missing, it
// publishes the same fixed E2E text as contract-templates.spec.ts ("unchanged" after the first run).

const LOCALE = 'en';
const BODY = [
  '# E2E SMLOUVA',
  '## Článek 1 | Strany',
  '| PRONAJÍMATEL | NÁJEMCE |',
  '| Alpine demo | {{renter.company_name}} |',
  'Rezervace {{booking.number}}, vozidlo {{vehicle.make_model}} ({{vehicle.plate}}).',
  'GPS: {{box:vehicle.gps}} Ano {{box:!vehicle.gps}} Ne',
  'Stav km: {{ask.km_start|0}}, zaplaceno: {{box:ask.paid}}',
  '{{extras.table}}',
  '| Podpis: {{signature:staff}} | Podpis: {{signature:renter}} |',
].join('\n');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('"Open in editor" scrolls up to the editor, highlights it and loads that version', async ({ page }) => {
  const { client: db } = await demoStaffClient(); // aborts unless the user is in a demo company
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const { count } = await db.from('legal_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract');
  if (!count) {
    expect(DEMO_COMPANY_ID, 'the Alpine demo should have its sample contract').toBe(ALPINE_B_DEMO_ID);
    const res = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'company', locale: 'cs', title: 'E2E smlouva', body: BODY } });
    expect(res.status()).toBe(200);
    await page.reload();
  }

  const section = page.getByTestId('contracts-section');
  await expect(section).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const editor = section.getByTestId('contract-editor');
  await expect(editor).toHaveAttribute('data-highlight', 'false');

  // The newest version listed: its text is what the editor should show after the click.
  const open = section.locator('[data-testid^="contract-open-"]').first();
  const [, variant, locale, version] = (await open.getAttribute('data-testid'))!.match(/^contract-open-(\w+)-(\w+)-(\d+)$/)!;
  const { data: doc } = await db.from('legal_documents').select('template_body')
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract').eq('variant', variant).eq('locale', locale).eq('version', Number(version)).single();

  // Start with something else in the editor, scrolled down to the list.
  await section.getByTestId('contract-body').fill('# Scratch\nnot saved');
  await open.scrollIntoViewIfNeeded();
  await open.click();

  await expect(editor).toHaveAttribute('data-highlight', 'true');
  await expect(editor).toBeInViewport({ timeout: 5_000 });
  await expect(section.getByTestId('contract-body')).toBeFocused();
  await expect(section.getByTestId('contract-body')).toHaveValue(doc!.template_body as string);
  await expect(section.getByTestId('contract-variant')).toHaveValue(variant);
  await expect(section.getByTestId('contract-locale')).toHaveValue(locale);
  await expect(section.getByTestId('contract-msg')).toContainText(`Version ${version} opened in the editor`);

  // The highlight fades after a few seconds; the text stays.
  await expect(editor).toHaveAttribute('data-highlight', 'false', { timeout: 10_000 });
  await expect(section.getByTestId('contract-body')).toHaveValue(doc!.template_body as string);
});
