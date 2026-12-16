import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Whole-app sweep of the demo company, read-only. Staff side: starts from every menu page and
// follows every staff link it finds (every booking, checklist, client, vehicle, template, team
// member). Guest side: every guest page of every demo booking, signed out, with the booking's
// secret link. On each page: the page loads (< 400), no error screen, no uncaught JavaScript
// error, no server error (5xx) and no failed database/storage call (400/403/404), then every
// "open/expand" control (collapsed buttons, tabs, <details>) is clicked once, on the first two
// pages of each page type. Every other same-site link (API downloads, widget) must answer < 400.
// Nothing is saved, signed or deleted: flows that change data have their own specs. All
// problems are collected and listed together.

const LOCALE = 'en';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ERROR_SCREEN = /Application error|Unhandled Runtime Error|This page could not be found|Something went wrong|Internal Server Error/i;
// Controls never clicked by the sweep, even if they only look like a toggle.
// WebKit reports Next.js link prefetches cancelled by the next navigation as errors: not app bugs.
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled/i;
// Placeholder evidence paths written by other specs' E2E bookings (no real file behind them).
const E2E_FILE = /\/e2e\/|\/E2E-/;
const RISKY = /delete|remove|sign out|log ?out|restore|reset|cancel|reject|decline|archive|send|complete|confirm/i;

const STAFF_START = [
  '', 'operations', 'bookings', 'bookings/new', 'bookings/import', 'requests', 'vehicles', 'vehicles/new',
  'customers', 'pricing', 'company', 'guest-content', 'team', 'team/new', 'checklists',
  'checklists/templates', 'checklists/templates/new', 'settings/terms', 'settings/notifications',
  'settings/billing', 'addons',
].map((p) => `/${LOCALE}/staff${p ? `/${p}` : ''}`);
const STAFF_SKIP = /^\/[a-z]{2}\/staff\/(login|reset|signup|invite)/;
const GUEST_PATHS = ['', 'addons', 'arrival', 'emergency', 'faq', 'feedback', 'help', 'pack', 'packing', 'photos', 'pickup', 'report', 'return', 'slots'];

const MAX_STAFF_PAGES = 260;
const MAX_PER_PATTERN = 90; // e.g. every checklist of the demo (72)
const MAX_GUEST_PAGES_PER_BOOKING = 30;

type Problem = { page: string; kind: string; detail: string };

class Sweep {
  problems: Problem[] = [];
  current = '';
  visited = 0;
  otherLinks = new Set<string>();
  poked = new Map<string, number>(); // page type -> pages whose controls were clicked
  constructor(readonly origin: string) {}

  watch(page: Page) {
    page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) this.add('js-error', e.message); });
    page.on('response', (r) => {
      const s = r.status();
      const u = r.url();
      // Server errors from our app or the database only: a third party's hiccup (e.g. a Google
      // embed answering 503) is not an app bug and made the sweep fail at random.
      if (s >= 500 && (u.startsWith(this.origin) || /supabase\.co\//.test(u))) this.add(`server-${s}`, u);
      else if (/supabase\.co\//.test(u) && (s === 400 || s === 403 || s === 404) && !E2E_FILE.test(u)) this.add(`db-${s}`, u);
    });
  }

  add(kind: string, detail: string, page = this.current) {
    const d = detail.replace(/token=[0-9a-f-]+/gi, 'token=…').slice(0, 300);
    if (!this.problems.some((p) => p.page === page && p.kind === kind && p.detail === d)) this.problems.push({ page, kind, detail: d });
  }

  /** Opens the page, checks it, clicks its open/expand controls; returns every link on it. */
  async visit(page: Page, url: string): Promise<string[]> {
    this.current = url.replace(/token=[0-9a-f-]+/gi, 'token=…');
    this.visited++;
    let status = 0;
    try {
      const resp = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
      status = resp?.status() ?? 0;
    } catch (e) {
      this.add('load-failed', String(e));
      return [];
    }
    if (status >= 400) this.add(`page-${status}`, url);
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
    const m = text.match(ERROR_SCREEN);
    if (m) this.add('error-screen', m[0]);
    const links = await page.$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
    // Open/expand controls: on the first 2 pages of each page type (same code for the rest).
    const type = new URL(url, this.origin).pathname.replace(UUID, ':id');
    const n = this.poked.get(type) ?? 0;
    if (n < 2) { this.poked.set(type, n + 1); await this.pokeToggles(page, url); }
    return links;
  }

  async pokeToggles(page: Page, url: string) {
    const sel = 'button[aria-expanded="false"], [role="tab"][aria-selected="false"], details:not([open]) > summary';
    const handles = await page.locator(sel).elementHandles().catch(() => []);
    const path = new URL(url, this.origin).pathname;
    for (const h of handles.slice(0, 15)) {
      if (!(await h.isVisible().catch(() => false))) continue;
      const label = (await h.innerText().catch(() => '')) + ' ' + ((await h.getAttribute('aria-label').catch(() => '')) ?? '');
      if (RISKY.test(label)) continue;
      await h.click({ timeout: 3_000 }).catch(() => {});
      await page.waitForTimeout(250);
      if (new URL(page.url()).pathname !== path) { // a toggle that navigates: back to the page, stop poking
        await page.goto(url, { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
        return;
      }
      await page.keyboard.press('Escape').catch(() => {});
    }
  }

  /** Same-site links that are not crawled (API downloads, widget, other locales) must answer < 400. */
  async checkOtherLinks(ctx: BrowserContext) {
    for (const href of this.otherLinks) {
      this.current = `link ${href.replace(/token=[0-9a-f-]+/gi, 'token=…')}`;
      const r = await ctx.request.get(href, { maxRedirects: 5, timeout: 60_000 }).catch((e) => e as Error);
      if (r instanceof Error) this.add('link-failed', r.message);
      else if (r.status() >= 400) this.add(`link-${r.status()}`, href);
    }
  }
}

/** Key for "already seen": path + query parameter names (values ignored), no #hash. */
function seenKey(u: URL) {
  return `${u.pathname}?${[...u.searchParams.keys()].sort().join('&')}`;
}

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test('staff side: every page and link of the demo company works', async ({ page, baseURL }) => {
  test.setTimeout(28 * 60_000);
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const sweep = new Sweep(baseURL!);
  sweep.watch(page);

  const queue = [...STAFF_START];
  const seen = new Set(queue.map((p) => seenKey(new URL(p, baseURL))));
  const perPattern = new Map<string, number>();
  while (queue.length && sweep.visited < MAX_STAFF_PAGES) {
    const url = queue.shift()!;
    for (const href of await sweep.visit(page, url)) {
      let u: URL;
      try { u = new URL(href); } catch { sweep.add('bad-link', href); continue; }
      if (u.origin !== new URL(baseURL!).origin) continue; // wa.me, maps, mailto/tel: not ours
      u.hash = '';
      if (u.pathname.startsWith(`/${LOCALE}/staff`) && !STAFF_SKIP.test(u.pathname)) {
        const key = seenKey(u);
        if (seen.has(key)) continue;
        seen.add(key);
        const pattern = u.pathname.replace(UUID, ':id');
        const n = (perPattern.get(pattern) ?? 0) + 1;
        perPattern.set(pattern, n);
        if (n <= MAX_PER_PATTERN) queue.push(u.pathname + u.search);
      } else if (!/\/(staff|auth)\/(login|logout|signout|reset|signup|invite)/.test(u.pathname) && !u.pathname.startsWith(`/${LOCALE}/guest`)) {
        sweep.otherLinks.add(u.toString());
      }
    }
  }
  await sweep.checkOtherLinks(page.context());

  console.log(`[sweep] staff: ${sweep.visited} pages, ${sweep.otherLinks.size} other links, ${perPattern.size} page types`);
  await test.info().attach('staff-sweep.json', { body: JSON.stringify({ visited: sweep.visited, perPattern: Object.fromEntries(perPattern), problems: sweep.problems }, null, 2), contentType: 'application/json' });
  expect(sweep.visited, 'the sweep reached the staff pages').toBeGreaterThan(40);
  expect(sweep.problems, sweep.problems.map((p) => `${p.kind} on ${p.page}: ${p.detail}`).join('\n')).toEqual([]);
});

test('guest side: every guest page of every demo booking works', async ({ browser, baseURL }) => {
  test.setTimeout(28 * 60_000);
  const { data: all, error } = await db.from('bookings')
    .select('id, booking_number, guest_access_token, status')
    .eq('company_id', DEMO_COMPANY_ID)
    .order('pickup_at');
  expect(error).toBeNull();
  // The story's bookings; a company with only E2E bookings (Demo B between runs) uses up to 8 of those.
  const story = (all ?? []).filter((b) => !String(b.booking_number).startsWith(E2E_BOOKING_PREFIX));
  const bookings = story.length ? story : (all ?? []).slice(0, 8);
  test.skip(bookings.length === 0, 'the demo company has no bookings');

  // Signed out (a real guest), past Vercel's preview protection, on this project's device.
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile, hasTouch: use.hasTouch,
  });
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (bypass) await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  await ctx.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const page = await ctx.newPage();
  const sweep = new Sweep(baseURL!);
  sweep.watch(page);

  for (const b of bookings) {
    const token = b.guest_access_token as string;
    const q = `code=${encodeURIComponent(b.booking_number as string)}&token=${token}`;
    const queue = [
      ...GUEST_PATHS.map((p) => `/${LOCALE}/guest${p ? `/${p}` : ''}?${q}`),
      `/${LOCALE}/guest/bookings/${b.id}?token=${token}`,
      `/${LOCALE}/guest/bookings/${b.id}/checkin?token=${token}`,
    ];
    const seen = new Set(queue.map((p) => seenKey(new URL(p, baseURL))));
    let pages = 0;
    while (queue.length && pages < MAX_GUEST_PAGES_PER_BOOKING) {
      const url = queue.shift()!;
      pages++;
      for (const href of await sweep.visit(page, url)) {
        let u: URL;
        try { u = new URL(href); } catch { sweep.add('bad-link', href); continue; }
        if (u.origin !== new URL(baseURL!).origin) continue;
        u.hash = '';
        if (u.pathname.startsWith(`/${LOCALE}/guest`)) {
          const key = seenKey(u);
          if (!seen.has(key)) { seen.add(key); queue.push(u.pathname + u.search); }
        } else if (!u.pathname.startsWith(`/${LOCALE}/staff`)) {
          sweep.otherLinks.add(u.toString());
        }
      }
    }
  }
  await sweep.checkOtherLinks(ctx);

  console.log(`[sweep] guest: ${sweep.visited} pages over ${bookings.length} bookings, ${sweep.otherLinks.size} other links`);
  await test.info().attach('guest-sweep.json', { body: JSON.stringify({ visited: sweep.visited, problems: sweep.problems }, null, 2), contentType: 'application/json' });
  await ctx.close();
  expect(sweep.problems, sweep.problems.map((p) => `${p.kind} on ${p.page}: ${p.detail}`).join('\n')).toEqual([]);
});
