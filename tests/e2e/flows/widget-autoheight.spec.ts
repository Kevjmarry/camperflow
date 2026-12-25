import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { widgetEmbedSnippet } from '../../../lib/widget/embedSnippet';
import type { SupabaseClient } from '@supabase/supabase-js';

// Booking system PR 7: the widget sizes its iframe on the company's website.
// A stand-in "company website" page embeds the demo widget with the exact code from the
// Add-ons page; the iframe must follow the widget's height. The widget switch is put back.

const LOCALE = 'en';

let db: SupabaseClient;
let original: { widget_public_enabled: boolean } | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('widget_public_enabled').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: data!.widget_public_enabled };
  const on = await db.from('company_settings').update({ widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('the embedded widget grows and shrinks its iframe', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  // The stand-in website is served at a made-up path on the preview origin: Vercel preview
  // protection only lets the iframe in with the CI login cookie, which a different site would not
  // send. Live company websites embed the public site, where this does not apply.
  const hostUrl = `${origin}/__e2e-widget-host`;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body style="margin:0">${widgetEmbedSnippet(origin, LOCALE, DEMO_COMPANY_ID)}</body></html>`,
  }));
  await page.goto(hostUrl);

  const iframe = page.locator('iframe[data-camperflow-widget]');
  const height = async () => iframe.evaluate((f: HTMLIFrameElement) => parseInt(f.style.height || '0', 10));

  // The widget reports its height: the iframe gets a pixel height from the script.
  await expect.poll(height, { timeout: 30_000 }).toBeGreaterThan(100);
  const closed = await height();

  // Opening the form makes the widget taller, and the iframe follows.
  const widget = page.frameLocator('iframe[data-camperflow-widget]');
  await widget.getByRole('button', { name: /Request availability \/ Enquire|Request booking/ }).first().click();
  await expect.poll(height, { timeout: 15_000 }).toBeGreaterThan(closed + 100);

  // EpicVans 2026-12-25: the frame is tall enough for the whole page, so no inner scrollbar.
  const frame = page.frames().find((f) => f.url().includes('/widget/'))!;
  await expect.poll(() => frame.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), { timeout: 15_000 }).toBeLessThanOrEqual(1);
});
