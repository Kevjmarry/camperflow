import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Every page, every screen size (read-only). One page of each kind on the staff side (the menu
// pages plus the first booking, checklist, vehicle, client, template… they link to) and every guest
// page of one demo booking, each at this project's size and, on the phone projects, also at a
// tablet size (iPad Air, 820 x 1180, used at handover). On each page:
//   - nothing sticks out past the right edge (no sideways scrolling);
//   - no broken image;
//   - no missing translation (a message key shown instead of text, or next-intl's MISSING_MESSAGE);
//   - no uncaught JavaScript error;
//   - on touch screens: no button, link or tick box smaller than 24 x 24 px (the WCAG 2.2 minimum).
//     Controls under 44 px are listed in the attached report, not failed.
// Nothing is clicked or saved; all problems are collected and listed together.

const LOCALE = 'en';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TABLET = { width: 820, height: 1180 };
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled/i;

const STAFF_START = [
  '', 'operations', 'bookings', 'bookings/new', 'bookings/import', 'requests', 'vehicles', 'vehicles/new',
  'customers', 'pricing', 'company', 'guest-content', 'team', 'team/new', 'checklists',
  'checklists/templates', 'checklists/templates/new', 'settings/terms', 'settings/notifications',
  'settings/billing', 'addons', 'availability', 'reports', 'setup', 'help',
].map((p) => `/${LOCALE}/staff${p ? `/${p}` : ''}`);
const STAFF_SKIP = /^\/[a-z]{2}\/staff\/(login|reset|signup|invite)/;
const GUEST_PATHS = ['', 'addons', 'arrival', 'emergency', 'faq', 'feedback', 'help', 'pack', 'packing', 'photos', 'pickup', 'report', 'return', 'slots'];

// A message key shown as text: "namespace.key…" for one of the app's namespaces (not a web address).
const NAMESPACES = Object.keys(JSON.parse(readFileSync(join(process.cwd(), 'messages', 'en.json'), 'utf-8')) as Record<string, unknown>);
const KEY_TEXT = new RegExp(`\\b(?:${NAMESPACES.join('|')})\\.[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)*\\b`, 'g');
// Web addresses and file names (widget.js) are not message keys.
const WEB_ADDRESS = /\.(com|io|sk|cz|pl|de|eu|net|org|at|hu|js|css|png|jpe?g|pdf|svg|html|json|zip|ics|csv|xml|txt)$/i;

type Problem = { page: string; size: string; kind: string; detail: string };
type Small = { page: string; size: string; control: string; w: number; h: number };

class Check {
  problems: Problem[] = [];
  small: Small[] = [];
  page = '';
  size = '';
  private consoleMissing: string[] = [];

  watch(p: Page) {
    p.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) this.add('js-error', e.message); });
    p.on('console', (m) => { if (/MISSING_MESSAGE/.test(m.text())) this.consoleMissing.push(m.text()); });
  }

  add(kind: string, detail: string) {
    const d = detail.replace(/token=[0-9a-f-]+/gi, 'token=…').slice(0, 300);
    if (!this.problems.some((x) => x.page === this.page && x.size === this.size && x.kind === kind && x.detail === d)) {
      this.problems.push({ page: this.page, size: this.size, kind, detail: d });
    }
  }

  /** Opens the page at the current size and runs every check. Returns the page's links. */
  async run(p: Page, url: string, size: string, touch: boolean): Promise<string[]> {
    this.page = url.replace(/token=[0-9a-f-]+/gi, 'token=…');
    this.size = size;
    this.consoleMissing = [];
    try {
      await p.goto(url, { waitUntil: 'load', timeout: 60_000 });
    } catch (e) {
      this.add('load-failed', String(e));
      return [];
    }
    await p.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
    await p.waitForTimeout(300);

    const r = await p.evaluate((touchScreen) => {
      const vw = document.documentElement.clientWidth;
      const label = (el: Element) => {
        const h = el as HTMLElement;
        const name = (h.getAttribute('aria-label') || h.innerText || h.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 30);
        return `${el.tagName.toLowerCase()}${h.dataset?.testid ? `[${h.dataset.testid}]` : ''}${name ? ` "${name}"` : ''}`;
      };
      const inScrollOrFixed = (el: Element) => {
        let q = el.parentElement;
        while (q && q !== document.body) {
          const cs = getComputedStyle(q);
          if (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden' || cs.position === 'fixed') return true;
          q = q.parentElement;
        }
        return false;
      };
      const visible = (el: Element) => {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
      };

      // 1. Sideways overflow: the outermost elements past the right edge.
      const wide: string[] = [];
      for (const el of Array.from(document.body.querySelectorAll('*'))) {
        if (wide.length >= 5) break;
        if (!visible(el)) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed') continue;
        const b = el.getBoundingClientRect();
        if (b.right > vw + 1 && !inScrollOrFixed(el)) {
          const parent = el.parentElement;
          const parentWide = parent && parent !== document.body && parent.getBoundingClientRect().right > vw + 1;
          if (!parentWide) wide.push(`${label(el)} right=${Math.round(b.right)} vw=${vw}`);
        }
      }
      const pageWider = document.documentElement.scrollWidth > vw + 1;

      // 2. Broken images (loaded but empty).
      const broken = Array.from(document.images)
        .filter((img) => img.complete && img.naturalWidth === 0 && (img.currentSrc || img.src) && visible(img))
        .map((img) => (img.currentSrc || img.src).replace(/token=[0-9a-f-]+/gi, 'token=…').slice(0, 160));

      // 3. Visible text (for message keys shown instead of text).
      const text = document.body.innerText;

      // 4. Tap sizes on touch screens: buttons, links that are not inside running text, tick boxes.
      const small: { control: string; w: number; h: number }[] = [];
      if (touchScreen) {
        const controls = document.querySelectorAll('button, a[href], [role="button"], input[type="checkbox"], input[type="radio"], select, summary');
        for (const el of Array.from(controls)) {
          if (!visible(el)) continue;
          const h = el as HTMLElement;
          if (h.closest('[aria-hidden="true"]')) continue;
          const cs = getComputedStyle(el);
          if (el.tagName === 'A' && cs.display === 'inline') continue; // a link inside a sentence (WCAG exception)
          // A hidden native input with a styled label: the label is the tap area.
          let b = el.getBoundingClientRect();
          if (el.tagName === 'INPUT') {
            const lab = (el as HTMLInputElement).labels?.[0];
            if (lab) b = lab.getBoundingClientRect();
          }
          // The .tap-area class (app/globals.css) enlarges the tap area to 44 px on touch screens.
          const w = h.classList.contains('tap-area') ? Math.max(b.width, 44) : b.width;
          const hh = h.classList.contains('tap-area') ? Math.max(b.height, 44) : b.height;
          if (w < 44 || hh < 44) small.push({ control: label(el), w: Math.round(w), h: Math.round(hh) });
        }
      }
      return { wide, pageWider, scrollWidth: document.documentElement.scrollWidth, vw, broken, text, small };
    }, touch);

    if (r.wide.length || r.pageWider) this.add('sideways-overflow', r.wide.length ? r.wide.join('; ') : `page is ${r.scrollWidth}px wide, screen ${r.vw}px`);
    for (const src of r.broken) this.add('broken-image', src);
    const keys = [...new Set((r.text.match(KEY_TEXT) ?? []).filter((k) => !WEB_ADDRESS.test(k)))];
    if (keys.length) this.add('missing-translation', keys.slice(0, 5).join(', '));
    for (const m of this.consoleMissing.slice(0, 3)) this.add('missing-translation', m);
    for (const s of r.small) {
      if (s.w < 24 && s.h < 24) this.add('tap-too-small', `${s.control} ${s.w}x${s.h}`);
      if (!this.small.some((x) => x.page === this.page && x.control === s.control)) this.small.push({ page: this.page, size, ...s });
    }
    return p.$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
  }
}

/** Runs the URLs at this project's size and, on phone projects, at tablet size too. */
async function sweep(p: Page, urls: string[], check: Check) {
  const use = test.info().project.use;
  const touch = Boolean(use.hasTouch);
  const own = use.viewport ?? { width: 1280, height: 800 };
  const sizes: [string, { width: number; height: number }][] = [[`${own.width}x${own.height}`, own]];
  if (use.isMobile) sizes.push([`tablet ${TABLET.width}x${TABLET.height}`, TABLET]);
  for (const [name, vp] of sizes) {
    await p.setViewportSize(vp);
    for (const url of urls) await check.run(p, url, name, touch);
  }
}

function report(check: Check, name: string) {
  const smallList = check.small.map((s) => `${s.size} ${s.page}: ${s.control} ${s.w}x${s.h}`);
  console.log(`[layout] ${name}: ${check.problems.length} problems, ${check.small.length} controls under 44 px`);
  for (const line of smallList.slice(0, 200)) console.log(`[layout] small: ${line}`);
  return test.info().attach(`${name}-layout.json`, { body: JSON.stringify({ problems: check.problems, under44: check.small }, null, 2), contentType: 'application/json' });
}

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test('staff pages: no sideways scrolling, broken images, missing texts or tiny buttons on phone, tablet and desktop', async ({ page, baseURL }) => {
  test.setTimeout(25 * 60_000);
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const check = new Check();
  check.watch(page);

  // The menu pages, then the first page of each kind they link to (one booking, checklist, …).
  const origin = new URL(baseURL!).origin;
  const urls = [...STAFF_START];
  const kinds = new Set(urls.map((u) => u.replace(UUID, ':id')));
  await page.setViewportSize(test.info().project.use.viewport ?? { width: 1280, height: 800 });
  for (const start of STAFF_START) {
    await page.goto(start, { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
    const links = await page.$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
    for (const href of links) {
      let u: URL;
      try { u = new URL(href); } catch { continue; }
      if (u.origin !== origin || !u.pathname.startsWith(`/${LOCALE}/staff`) || STAFF_SKIP.test(u.pathname)) continue;
      if (u.search.includes(E2E_BOOKING_PREFIX)) continue;
      const kind = u.pathname.replace(UUID, ':id');
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      urls.push(u.pathname + u.search);
    }
  }

  await sweep(page, urls, check);
  await report(check, 'staff');
  expect(urls.length, 'the sweep reached the staff pages').toBeGreaterThan(25);
  expect(check.problems, check.problems.map((x) => `${x.kind} on ${x.page} (${x.size}): ${x.detail}`).join('\n')).toEqual([]);
});

test('guest pages: no sideways scrolling, broken images, missing texts or tiny buttons on phone, tablet and desktop', async ({ browser, baseURL }) => {
  test.setTimeout(20 * 60_000);
  const { data: all, error } = await db.from('bookings')
    .select('id, booking_number, guest_access_token')
    .eq('company_id', DEMO_COMPANY_ID)
    .order('pickup_at');
  expect(error).toBeNull();
  const story = (all ?? []).filter((b) => !String(b.booking_number).startsWith(E2E_BOOKING_PREFIX));
  const b = story[0] ?? (all ?? [])[0];
  test.skip(!b, 'the demo company has no bookings');

  // Signed out (a real guest), past Vercel's preview protection, on this project's device.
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
  const check = new Check();
  check.watch(page);

  const token = b!.guest_access_token as string;
  const q = `code=${encodeURIComponent(b!.booking_number as string)}&token=${token}`;
  const urls = [
    ...GUEST_PATHS.map((p) => `/${LOCALE}/guest${p ? `/${p}` : ''}?${q}`),
    `/${LOCALE}/guest/bookings/${b!.id}?token=${token}`,
    `/${LOCALE}/guest/bookings/${b!.id}/checkin?token=${token}`,
  ];
  await sweep(page, urls, check);
  await report(check, 'guest');
  await ctx.close();
  expect(check.problems, check.problems.map((x) => `${x.kind} on ${x.page} (${x.size}): ${x.detail}`).join('\n')).toEqual([]);
});
