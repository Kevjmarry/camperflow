import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Visual review (read-only): a screenshot of every main staff page and every guest page, attached to
// the test report so a person can look through them, plus how much of each page's text is small
// (under 13 px and under 12 px). On desktop the staff pages are also taken at 1366 x 768, the most
// common small-laptop screen. Nothing is clicked or saved; it fails only if pages don't open at all.

const LOCALE = 'en';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LAPTOP = { width: 1366, height: 768 };
const STAFF = [
  'operations', 'bookings', 'bookings/new', 'requests', 'vehicles', 'customers', 'availability', 'reports',
  'checklists', 'setup', 'guest-content', 'pricing', 'settings/terms', 'company', 'team',
  'settings/notifications', 'addons', 'settings/billing', 'help/analytics',
].map((p) => `/${LOCALE}/staff/${p}`);
// List pages whose first detail page (booking, vehicle, client, checklist) is added too.
const DETAIL_FROM: Record<string, RegExp> = {
  [`/${LOCALE}/staff/bookings`]: /\/staff\/bookings\/[0-9a-f-]{36}$/,
  [`/${LOCALE}/staff/vehicles`]: /\/staff\/vehicles\/[0-9a-f-]{36}$/,
  [`/${LOCALE}/staff/customers`]: /\/staff\/customers\/[0-9a-f-]{36}$/,
  [`/${LOCALE}/staff/checklists`]: /\/staff\/checklists\/[0-9a-f-]{36}$/,
};
const GUEST_PATHS = ['', 'arrival', 'pickup', 'return', 'faq', 'help', 'photos', 'emergency'];

type TextStats = { page: string; size: string; chars: number; under13: number; under12: number; smallest: number; examples: string[] };

async function textStats(page: Page): Promise<Omit<TextStats, 'page' | 'size'>> {
  return page.evaluate(() => {
    const zoom = Number(getComputedStyle(document.body).zoom || 1);
    let chars = 0, under13 = 0, under12 = 0, smallest = 99;
    const examples = new Map<string, number>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const el = n.parentElement;
      if (!text || !el) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      const px = parseFloat(cs.fontSize) * zoom; // the size on screen
      chars += text.length;
      if (px < 13) under13 += text.length;
      if (px < 12) { under12 += text.length; if (examples.size < 8 && !examples.has(text.slice(0, 40))) examples.set(text.slice(0, 40), px); }
      smallest = Math.min(smallest, px);
    }
    return { chars, under13, under12, smallest: Math.round(smallest * 10) / 10, examples: [...examples].map(([t, px]) => `${px}px: ${t}`) };
  });
}

async function shoot(page: Page, url: string, size: string, stats: TextStats[], failed: string[]) {
  const res = await page.goto(url, { waitUntil: 'load', timeout: 60_000 }).catch(() => null);
  if (!res || res.status() >= 400) { failed.push(`${url} (${res?.status() ?? 'no answer'})`); return; }
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
  await page.waitForTimeout(500);
  const name = url.replace(/token=[0-9a-f-]+/gi, 't').replace(UUID, 'id').replace(/^\/[a-z]{2}\//, '').replace(/[^a-z0-9]+/gi, '_');
  const shot = await page.screenshot({ fullPage: true, type: 'jpeg', quality: 55 }).catch(() => null);
  if (shot) await test.info().attach(`${size}__${name}.jpg`, { body: shot, contentType: 'image/jpeg' });
  stats.push({ page: url.replace(/token=[0-9a-f-]+/gi, 'token=…'), size, ...(await textStats(page)) });
}

function sizesFor(page: Page): { name: string; viewport: { width: number; height: number } }[] {
  const own = page.viewportSize() ?? { width: 1280, height: 720 };
  const sizes = [{ name: `${own.width}x${own.height}`, viewport: own }];
  if (own.width >= 1024) sizes.push({ name: 'laptop-1366x768', viewport: LAPTOP });
  return sizes;
}

// The phone is covered by the iPhone run; skipped on the Pixel to keep the chromium CI job inside its time limit.
test.skip(({ browserName, isMobile }) => browserName === 'chromium' && !!isMobile, 'phones are reviewed on the iPhone (webkit) run');

let db: SupabaseClient;
test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test('staff pages: screenshots and small-text report', async ({ page }) => {
  test.setTimeout(20 * 60_000);
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const urls = [...STAFF];
  for (const [list, re] of Object.entries(DETAIL_FROM)) {
    await page.goto(list, { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
    const hrefs = await page.$$eval('a[href]', (as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname)).catch(() => [] as string[]);
    const hit = hrefs.find((h) => re.test(h) && !h.includes(E2E_BOOKING_PREFIX));
    if (hit) urls.push(hit);
  }
  const stats: TextStats[] = [];
  const failed: string[] = [];
  for (const s of sizesFor(page)) {
    await page.setViewportSize(s.viewport);
    for (const u of urls) await shoot(page, u, s.name, stats, failed);
  }
  // Text size "Extra large" (A+ twice): the busiest pages, on the small laptop or this device.
  const own = page.viewportSize()!;
  const xl = own.width >= 1024 ? LAPTOP : own;
  await page.setViewportSize(xl);
  await page.evaluate(() => localStorage.setItem('cf-text-size', '2'));
  const overflow: string[] = [];
  for (const u of urls.filter((x) => /operations|bookings|company|pricing|customers\/|vehicles\//.test(x))) {
    await shoot(page, u, `xl-text-${xl.width}x${xl.height}`, stats, failed);
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (extra > 1) overflow.push(`${u}: ${extra}px sideways`);
  }
  await page.evaluate(() => localStorage.removeItem('cf-text-size'));
  await test.info().attach('staff-xl-overflow.json', { body: JSON.stringify(overflow, null, 2), contentType: 'application/json' });
  await test.info().attach('staff-text-size.json', { body: JSON.stringify(stats, null, 2), contentType: 'application/json' });
  expect(failed, failed.join('\n')).toEqual([]);
});

test('guest pages: screenshots and small-text report', async ({ browser, baseURL }) => {
  test.setTimeout(10 * 60_000);
  const { data: all, error } = await db.from('bookings')
    .select('id, booking_number, guest_access_token')
    .eq('company_id', DEMO_COMPANY_ID)
    .order('pickup_at');
  expect(error).toBeNull();
  const b = (all ?? []).find((x) => !String(x.booking_number).startsWith(E2E_BOOKING_PREFIX));
  test.skip(!b, 'the demo company has no bookings');

  const use = test.info().project.use;
  const ctx: BrowserContext = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  await ctx.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const page = await ctx.newPage();
  const q = `code=${encodeURIComponent(b!.booking_number as string)}&token=${b!.guest_access_token}`;
  const urls = [
    ...GUEST_PATHS.map((p) => `/${LOCALE}/guest${p ? `/${p}` : ''}?${q}`),
    `/${LOCALE}/guest/bookings/${b!.id}/checkin?token=${b!.guest_access_token}`,
  ];
  const stats: TextStats[] = [];
  const failed: string[] = [];
  const own = page.viewportSize() ?? { width: 1280, height: 720 };
  for (const u of urls) await shoot(page, u, `${own.width}x${own.height}`, stats, failed);
  await test.info().attach('guest-text-size.json', { body: JSON.stringify(stats, null, 2), contentType: 'application/json' });
  await ctx.close();
  expect(failed, failed.join('\n')).toEqual([]);
});
