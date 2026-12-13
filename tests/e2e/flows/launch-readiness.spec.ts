import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { cleanupDecision, PAST_DUE_FROM, type CleanupCompany } from '../../../lib/accounts/lifecycle';

// Launch readiness (2026-12-12), read-only, demo companies only.
// 1. Billing and account clean-up agree: the nightly job never warns or deletes a company that
//    still has access in the app (every warn/delete is "limited" in billing_state_for, 160).
// 2. A late failed payment never turns a cancelled or never-paying company back into past_due.
// 3. Every staff and guest page in all 5 languages: no untranslated key on screen, and nothing
//    wider than the phone screen. Runs on the iPhone project only (the same pages for every phone;
//    the Pixel run is close to the 1-hour test login, the iPhone run finishes well before it).

const LOCALES = ['en', 'de', 'sk', 'cs', 'pl'] as const;
const DAY = 86_400_000;
const STAFF_PAGES = [
  '', 'operations', 'bookings', 'bookings/new', 'requests', 'vehicles', 'customers', 'pricing', 'company',
  'guest-content', 'team', 'checklists', 'checklists/templates', 'settings/terms', 'settings/notifications',
  'settings/billing', 'addons', 'reports', 'setup',
];
const GUEST_PAGES = ['', 'addons', 'arrival', 'emergency', 'faq', 'feedback', 'help', 'pack', 'photos', 'pickup', 'report', 'return', 'slots'];

// Top-level message namespaces: an untranslated key shows on screen as "namespace.key".
const NAMESPACES = Object.keys(JSON.parse(readFileSync('messages/en.json', 'utf8')) as Record<string, unknown>);
const RAW_KEY = new RegExp(`\\b(${NAMESPACES.join('|')})\\.[a-z][A-Za-z0-9]+(\\.[A-Za-z0-9]+)*\\b`, 'g');
// File names and addresses that look like keys (widget.js, staff.json) are not missing texts.
const NOT_A_KEY = /\.(js|json|html|css|ics|pdf|zip|png|jpg|com|io|sk|cz|pl|de|eu)$/i;

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test('billing and clean-up agree: only companies already limited in the app are ever warned or deleted', async () => {
  const now = new Date('2027-06-01T03:00:00Z');
  const at = (days: number | null) => (days === null ? null : new Date(now.getTime() + days * DAY).toISOString());
  const combos: CleanupCompany[] = [];
  for (const status of ['none', 'trialing', 'active', 'past_due', 'cancelled'])
    for (const trial of [null, 10, -3, -8, -340, -400])
      for (const cancelled of [null, -10, -100])
        for (const warned of [null, -40])
          combos.push({
            id: '11111111-1111-4111-8111-111111111111', billing_exempt: false, demo_frozen_date: null,
            subscription_status: status, trial_ends_at: at(trial), cancelled_at: at(cancelled), deletion_warning_sent_at: at(warned),
          });

  const acting = combos.filter((c) => ['warn', 'delete'].includes(cleanupDecision(c, now).action));
  expect(acting.length, 'the grid reaches warn and delete cases').toBeGreaterThan(5);
  const seen = new Map<string, string>();
  for (const c of acting) {
    const key = `${c.subscription_status}|${c.trial_ends_at}`;
    if (!seen.has(key)) {
      const { data, error } = await db.rpc('billing_state_for', { p_status: c.subscription_status, p_trial_ends_at: c.trial_ends_at, p_exempt: false, p_now: now.toISOString() });
      expect(error).toBeNull();
      seen.set(key, data as string);
    }
    expect(seen.get(key), `${JSON.stringify(c)} → ${cleanupDecision(c, now).action}`).toBe('limited');
  }
  // Paying or trialing companies are never acted on, whatever their dates.
  expect(acting.filter((c) => ['trialing', 'active', 'past_due'].includes(c.subscription_status))).toEqual([]);
});

test('a failed payment only marks a running subscription as past due', () => {
  expect([...PAST_DUE_FROM].sort()).toEqual(['active', 'trialing']);
  for (const s of ['cancelled', 'none', 'past_due']) expect(PAST_DUE_FROM as readonly string[]).not.toContain(s);
});

test('every page in all 5 languages: no untranslated key, nothing wider than the phone', async ({ browser, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'checklist-mobile-webkit', 'same pages on every phone: iPhone only');
  test.setTimeout(20 * 60_000);
  const { data: bookings } = await db.from('bookings').select('id, booking_number, guest_access_token')
    .eq('company_id', DEMO_COMPANY_ID).order('pickup_at');
  const b = (bookings ?? []).find((x) => !String(x.booking_number).startsWith(E2E_BOOKING_PREFIX)) ?? bookings?.[0];

  const use = testInfo.project.use;
  const device = { viewport: use.viewport ?? undefined, userAgent: use.userAgent, deviceScaleFactor: use.deviceScaleFactor, isMobile: use.isMobile, hasTouch: use.hasTouch };
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const staffCtx = await browser.newContext({ baseURL, storageState: use.storageState as string, ...device });
  const guestCtx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, ...device });
  if (bypass) await guestCtx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  for (const ctx of [staffCtx, guestCtx]) await ctx.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });

  const problems: string[] = [];
  const check = async (ctx: typeof staffCtx, url: string) => {
    const page = await ctx.newPage();
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
      await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
      const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
      const raw = (text.match(RAW_KEY) ?? []).filter((k) => !NOT_A_KEY.test(k));
      if (raw.length) problems.push(`untranslated "${raw[0]}" on ${url}`);
      const wide = await page.evaluate(() => {
        const px = document.documentElement.scrollWidth - window.innerWidth;
        if (px <= 1) return null;
        // Name the element that first sticks out (its parent still fits), so the report says what to fix.
        const W = window.innerWidth + 1;
        const clipped = (el: Element) => {
          for (let a = el.parentElement; a; a = a.parentElement) {
            if (a === document.body || a === document.documentElement) break;
            if (getComputedStyle(a).overflowX !== 'visible') return true;
          }
          return false;
        };
        const culprits: string[] = [];
        for (const el of Array.from(document.body.querySelectorAll('*'))) {
          const r = el.getBoundingClientRect();
          const pr = el.parentElement?.getBoundingClientRect();
          if (r.width === 0 || r.right <= W || (pr && pr.right > W) || clipped(el)) continue;
          const id = el.getAttribute('data-testid') ? `[data-testid=${el.getAttribute('data-testid')}]` : '';
          const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
          culprits.push(`<${el.tagName.toLowerCase()}${id}${cls}> ${Math.round(r.width)}px "${(el.textContent ?? '').trim().slice(0, 40)}"`);
          if (culprits.length >= 3) break;
        }
        if (!culprits.length) {
          // Text running past its box (a long word) is not an element: check text too.
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n && culprits.length < 3; n = walker.nextNode()) {
            const parent = n.parentElement;
            if (!parent || !(n.textContent ?? '').trim() || clipped(n as unknown as Element)) continue;
            const range = document.createRange();
            range.selectNodeContents(n);
            if (range.getBoundingClientRect().right <= W) continue;
            culprits.push(`text in <${parent.tagName.toLowerCase()}> "${(n.textContent ?? '').trim().slice(0, 50)}"`);
          }
        }
        return `${px}px (${culprits.join(' | ') || 'element not found'})`;
      });
      if (wide) problems.push(`${wide} wider than the screen on ${url}`);
    } catch (e) {
      problems.push(`did not load: ${url} (${String(e).slice(0, 120)})`);
    } finally {
      await page.close();
    }
  };

  for (const locale of LOCALES) {
    for (const p of STAFF_PAGES) await check(staffCtx, `/${locale}/staff${p ? `/${p}` : ''}`);
    if (b) {
      await check(staffCtx, `/${locale}/staff/bookings/${b.id}`);
      const q = `code=${encodeURIComponent(b.booking_number as string)}&token=${b.guest_access_token}`;
      for (const p of GUEST_PAGES) await check(guestCtx, `/${locale}/guest${p ? `/${p}` : ''}?${q}`);
    }
  }
  await staffCtx.close();
  await guestCtx.close();
  const safe = problems.map((p) => p.replace(/token=[0-9a-f-]+/gi, 'token=…'));
  await testInfo.attach('launch-readiness.json', { body: JSON.stringify(safe, null, 2), contentType: 'application/json' });
  expect(safe, safe.join('\n')).toEqual([]);
});
