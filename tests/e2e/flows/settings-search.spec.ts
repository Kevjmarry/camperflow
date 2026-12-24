import { test, expect, type Page } from '@playwright/test';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { SEARCH_ENTRIES, normalize, searchEntries } from '../../../lib/settingsSearch/registry';

// Settings search (settings audit, 2026-12-23): every entry has text in all five languages and
// points at a section that exists; typing finds it; choosing it opens the page and tab, scrolls to
// the section and flashes it, also for a section on the page you are already on.

test.describe.configure({ mode: 'serial' });

const LANGS = ['en', 'sk', 'cs', 'pl', 'de'];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (p.endsWith('.tsx')) out.push(readFileSync(p, 'utf8'));
  }
  return out;
}

test('every entry has a title in all five languages and its section exists', () => {
  const ids = SEARCH_ENTRIES.map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const lang of LANGS) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${lang}.json`), 'utf8'));
    for (const e of SEARCH_ENTRIES) {
      expect(m.settingsSearch.items[e.id]?.title, `${lang}.${e.id}`).toBeTruthy();
      expect(typeof m.settingsSearch.items[e.id]?.words, `${lang}.${e.id}.words`).toBe('string');
      for (const key of e.where) {
        const v = key.split('.').reduce((o: Record<string, unknown> | undefined, k) => o?.[k] as Record<string, unknown> | undefined, m);
        expect(typeof v, `${lang}: ${key}`).toBe('string');
      }
    }
  }
  const src = [...sourceFiles(join(process.cwd(), 'app')), ...sourceFiles(join(process.cwd(), 'components'))].join('\n');
  for (const e of SEARCH_ENTRIES.filter((x) => x.hash)) {
    const h = e.hash!;
    const literal = new RegExp(`[^a-zA-Z-]id=["'{\`]${h}["'\`]`).test(src);
    const templated = /^messages-/.test(h) ? src.includes('id={`messages-${ch}`}')
      : /^msg-/.test(h) ? src.includes('id={`msg-${m.key}`}')
      : h === 'fees' || h === 'packages' ? src.includes('id={kind === "fee" ? "fees" : "packages"}') : false;
    expect(literal || templated, `#${h} (${e.id}) exists`).toBe(true);
  }
});

test('the search matches without accents, English words in every language, best match first', () => {
  expect(normalize('Zľavy Łódź Straße')).toBe('zlavy lodz strasse');
  const sk = JSON.parse(readFileSync(join(process.cwd(), 'messages', 'sk.json'), 'utf8')).settingsSearch.items;
  const items = SEARCH_ENTRIES.map((entry) => ({ entry, text: { title: sk[entry.id].title, words: sk[entry.id].words, where: '', en: entry.en } }));
  expect(searchEntries(items, 'zlavy')[0].entry.id).toBe('discounts');
  expect(searchEntries(items, 'discount').map((x) => x.entry.id)).toContain('discounts');
  expect(searchEntries(items, 'iban')[0].entry.id).toBe('payments');
  expect(searchEntries(items, 'logo')[0].entry.id).toBe('logo');
  expect(searchEntries(items, '   ')).toEqual([]);
  expect(searchEntries(items, 'qqqxyz')).toEqual([]);
});

async function openSearch(page: Page) {
  // Manager-only entries appear once the role is known.
  await expect(page.locator('.staff-top-nav')).toHaveAttribute('data-manager', 'true', { timeout: 60_000 });
  await page.locator('[data-testid^="settings-search-open-"]:visible').first().click();
  await expect(page.getByTestId('settings-search-dialog')).toBeVisible();
}

test('typing "discount" opens Pricing → Discounts and flashes the section', async ({ page }) => {
  await page.goto('/en/staff/operations');
  await openSearch(page);
  await page.getByTestId('settings-search-input').fill('discount');
  const hit = page.getByTestId('settings-search-result-discounts');
  await expect(hit).toBeVisible();
  await expect(hit).toContainText('Pricing');
  await hit.click();
  await expect(page).toHaveURL(/\/en\/staff\/pricing#discounts-section$/, { timeout: 30_000 });
  await expect(page.getByTestId('settings-search-dialog')).toHaveCount(0);
  const section = page.locator('#discounts-section');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await expect(section).toHaveAttribute('data-search-flash', 'true');
  await expect(section).not.toHaveAttribute('data-search-flash', 'true', { timeout: 5_000 });
});

test('a section on another tab of the page you are on: the tab opens and the section flashes', async ({ page }) => {
  await page.goto('/en/staff/company');
  await expect(page.locator('#company-info')).toBeVisible({ timeout: 60_000 });
  await openSearch(page);
  await page.getByTestId('settings-search-input').fill('iban');
  await page.getByTestId('settings-search-input').press('Enter'); // first result: Payments and deposit
  await expect(page).toHaveURL(/\/en\/staff\/company#payments$/);
  const payments = page.locator('#payments');
  await expect(payments).toBeVisible({ timeout: 30_000 });
  await expect(payments).toHaveAttribute('data-search-flash', 'true');
  await expect(page.locator('#company-info')).toBeHidden(); // the Company tab closed

  // The logo is back on the first tab.
  await openSearch(page);
  await page.getByTestId('settings-search-input').fill('logo');
  await page.getByTestId('settings-search-result-logo').click();
  await expect(page.locator('#company-logo')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#company-logo')).toHaveAttribute('data-search-flash', 'true');
});

test('Slovak words without accents, nothing found, Escape closes', async ({ page }) => {
  await page.goto('/sk/staff/operations');
  await openSearch(page);
  const input = page.getByTestId('settings-search-input');
  await input.fill('zlavy');
  await expect(page.getByTestId('settings-search-result-discounts')).toContainText('Zľavy');
  await input.fill('qqqxyz');
  await expect(page.getByTestId('settings-search-none')).toBeVisible();
  await input.press('Escape');
  await expect(page.getByTestId('settings-search-dialog')).toHaveCount(0);
});

test('the open search fits the screen and needs no sideways scrolling', async ({ page }) => {
  await page.goto('/en/staff/operations');
  await openSearch(page);
  await page.getByTestId('settings-search-input').fill('e');
  await expect(page.getByTestId('settings-search-results')).toBeVisible();
  const box = await page.getByTestId('settings-search-input').boundingBox();
  const vw = page.viewportSize()!.width;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vw);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
