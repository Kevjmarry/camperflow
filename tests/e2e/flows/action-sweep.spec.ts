import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { deliverableRecipients } from '../../../lib/email/send';

// "Press every button" on one throwaway E2E booking: its staff booking page, all its checklists
// and every guest page of it. Empty text fields are filled first so forms can save; then every
// visible button, checkbox and radio is clicked once (modals that open are clicked through too),
// except ones that delete, cancel, reset, archive or sign out; browser confirm() boxes are
// dismissed; file pickers get no file. The app must never crash: no uncaught JavaScript error,
// no server error (5xx), no error screen. Refused saves are fine (forms may be incomplete).
// Afterwards the booking is deleted (its checklists, contract, extras and guest reports go with
// it) and the issues, feedback and client record the clicks created are removed.
// Previews never send real e-mail (EMAIL_DRY_RUN), and the test booking has no e-mail address.

const LOCALE = 'en';
const ERROR_SCREEN = /Application error|Unhandled Runtime Error|This page could not be found|Something went wrong|Internal Server Error/i;
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled|aborted/i;
const NEVER = /delete|remove|sign out|log ?out|reset|restore|archive|cancel booking|cancel the booking|unsubscribe|leave|disconnect/i;
const GUEST_PATHS = ['', 'addons', 'arrival', 'emergency', 'faq', 'feedback', 'help', 'pack', 'packing', 'photos', 'pickup', 'report', 'return', 'slots'];
const MAX_CLICKS_PER_PAGE = 70;

type Problem = { page: string; kind: string; detail: string };

let db: SupabaseClient;
let tb: TestBooking | null = null;
let token = '';
let checklistIds: string[] = [];
const startedAt = new Date().toISOString();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  const t = new Date(now as string).getTime();
  // Pickup in an hour: the handover checklist and the guest's "before pickup" pages are live.
  tb = await createTestBooking(db, { pickupAt: new Date(t + 3_600_000), returnAt: new Date(t + 4 * 86_400_000) });
  const b = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(b.error).toBeNull();
  token = b.data!.guest_access_token as string;
  const c = await db.from('checklist_instances').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(c.error).toBeNull();
  checklistIds = (c.data ?? []).map((r) => r.id as string);
});

test.afterAll(async () => {
  if (!tb) return;
  const ids = checklistIds.length ? checklistIds : ['00000000-0000-0000-0000-000000000000'];
  // Things the clicks may have created that are not deleted with the booking.
  await db.from('vehicle_issues').delete().eq('company_id', DEMO_COMPANY_ID)
    .or(`booking_id.eq.${tb.bookingId},source_booking_id.eq.${tb.bookingId},checklist_instance_id.in.(${ids.join(',')}),source_checklist_instance_id.in.(${ids.join(',')})`);
  await db.from('guest_feedback').delete().eq('company_id', DEMO_COMPANY_ID).eq('booking_code', tb.bookingNumber);
  await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  const cust = await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID)
    .in('full_name', ['E2E Test Customer', 'E2E action test']).gte('created_at', startedAt);
  if (cust.error) console.log('[action-sweep] client cleanup:', cust.error.message);
  const left = await db.from('vehicle_issues').select('id').eq('company_id', DEMO_COMPANY_ID).eq('booking_id', tb.bookingId);
  expect(left.data ?? [], 'no vehicle issues left behind').toEqual([]);
});

class Clicker {
  problems: Problem[] = [];
  current = '';
  clicks = 0;

  watch(page: Page) {
    page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) this.add('js-error', e.message); });
    page.on('response', (r) => { if (r.status() >= 500) this.add(`server-${r.status()}`, r.url()); });
    // Questions and notices use the app's own dialog; a browser alert/confirm/prompt is a leftover to fix.
    page.on('dialog', (d) => {
      if (d.type() !== 'beforeunload') this.add('browser-dialog', `${d.type()}: ${d.message()}`);
      d.dismiss().catch(() => {});
    });
    page.on('filechooser', (fc) => { fc.setFiles([]).catch(() => {}); });
  }

  add(kind: string, detail: string) {
    const d = detail.replace(/token=[0-9a-f-]+/gi, 'token=…').slice(0, 300);
    if (!this.problems.some((p) => p.page === this.current && p.kind === kind && p.detail === d)) this.problems.push({ page: this.current, kind, detail: d });
  }

  async open(page: Page, url: string) {
    const resp = await page.goto(url, { waitUntil: 'load', timeout: 60_000 }).catch((e) => { this.add('load-failed', String(e)); return null; });
    if (resp && resp.status() >= 400) this.add(`page-${resp.status()}`, url);
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    await this.fillEmpty(page);
  }

  async checkScreen(page: Page, after: string) {
    const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
    const m = text.match(ERROR_SCREEN);
    if (m) this.add('error-screen', `${m[0]} (after ${after})`);
  }

  /** Empty text fields get a value so forms can save. No e-mail, phone, date or password fields. */
  async fillEmpty(page: Page) {
    await page.evaluate(() => {
      const set = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((el) => {
        if (el.value || el.disabled || el.readOnly || el.offsetParent === null) return;
        const type = (el.getAttribute('type') ?? 'text').toLowerCase();
        if (el instanceof HTMLTextAreaElement || type === 'text' || type === 'search') set(el, 'E2E action test');
        else if (type === 'number') set(el, '1');
      });
    }).catch(() => {});
  }

  /** Clicks every visible button / checkbox / radio once (by label + position), re-reading the page after each click. */
  async clickAll(page: Page, url: string) {
    this.current = url.replace(/token=[0-9a-f-]+/gi, 'token=…');
    await this.open(page, url);
    await this.checkScreen(page, 'load');
    const path = new URL(page.url()).pathname;
    const done = new Set<string>();
    for (let i = 0; i < MAX_CLICKS_PER_PAGE; i++) {
      const next = await page.evaluate(({ never, done }) => {
        const re = new RegExp(never, 'i');
        const seen = new Map<string, number>();
        const els = Array.from(document.querySelectorAll<HTMLElement>(
          'button, [role="button"], [role="tab"], input[type="checkbox"], input[type="radio"], summary'));
        for (const el of els) {
          if (el.closest('nav, header')) continue;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || (el as HTMLButtonElement).disabled || getComputedStyle(el).visibility === 'hidden') continue;
          const label = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-testid') || ''}`.trim().replace(/\s+/g, ' ').slice(0, 80);
          if (re.test(label)) continue;
          const base = `${el.tagName}|${(el as HTMLInputElement).name || ''}|${label}`;
          const n = (seen.get(base) ?? 0) + 1;
          seen.set(base, n);
          const key = `${base}#${n}`;
          if (done.includes(key)) continue;
          document.querySelectorAll('[data-e2e-click]').forEach((x) => x.removeAttribute('data-e2e-click'));
          el.setAttribute('data-e2e-click', '1');
          return key;
        }
        return null;
      }, { never: NEVER.source, done: [...done] }).catch(() => null);
      if (!next) break;
      done.add(next);
      this.clicks++;
      await page.locator('[data-e2e-click="1"]').first().click({ timeout: 3_000, force: true }).catch(() => {});
      await page.waitForTimeout(400);
      // The app's own confirm dialog (useConfirm) is answered "Cancel", like the browser's confirm box above.
      await page.getByTestId('confirm-cancel').click({ timeout: 1_000 }).catch(() => {});
      await this.checkScreen(page, next.split('|')[2] || next);
      if (new URL(page.url()).pathname !== path) { // the click navigated: back to the page under test
        await this.open(page, url);
      }
    }
  }
}

test('reserved test e-mail domains (demo companies) are never e-mailed', () => {
  expect(deliverableRecipients('info@alpine-campers.example')).toEqual([]);
  expect(deliverableRecipients(['a@example.com', 'b@foo.test', ' guest@gmail.com '])).toEqual(['guest@gmail.com']);
  expect(deliverableRecipients('owner@examples.com')).toEqual(['owner@examples.com']);
  expect(deliverableRecipients(undefined)).toEqual([]);
});

test('staff: every button on a booking and its checklists works', async ({ page }) => {
  test.setTimeout(20 * 60_000);
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  const c = new Clicker();
  c.watch(page);
  await c.clickAll(page, `/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  for (const id of checklistIds) await c.clickAll(page, `/${LOCALE}/staff/checklists/${id}`);
  console.log(`[action-sweep] staff: ${1 + checklistIds.length} pages, ${c.clicks} clicks`);
  await test.info().attach('staff-actions.json', { body: JSON.stringify(c.problems, null, 2), contentType: 'application/json' });
  expect(c.clicks, 'the sweep found buttons to press').toBeGreaterThan(20);
  expect(c.problems, c.problems.map((p) => `${p.kind} on ${p.page}: ${p.detail}`).join('\n')).toEqual([]);
});

test('guest: every button on every guest page of the booking works', async ({ browser, baseURL }) => {
  test.setTimeout(20 * 60_000);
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
  const c = new Clicker();
  c.watch(page);
  const q = `code=${encodeURIComponent(tb!.bookingNumber)}&token=${token}`;
  for (const p of GUEST_PATHS) await c.clickAll(page, `/${LOCALE}/guest${p ? `/${p}` : ''}?${q}`);
  await c.clickAll(page, `/${LOCALE}/guest/bookings/${tb!.bookingId}?token=${token}`);
  await c.clickAll(page, `/${LOCALE}/guest/bookings/${tb!.bookingId}/checkin?token=${token}`);
  console.log(`[action-sweep] guest: ${GUEST_PATHS.length + 2} pages, ${c.clicks} clicks`);
  await test.info().attach('guest-actions.json', { body: JSON.stringify(c.problems, null, 2), contentType: 'application/json' });
  await ctx.close();
  expect(c.problems, c.problems.map((p) => `${p.kind} on ${p.page}: ${p.detail}`).join('\n')).toEqual([]);
});
