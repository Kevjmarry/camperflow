import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Checklist screens on phones (Pixel 7, iPhone 13) and desktop: nothing sticks out sideways, and
// each item's tick box and its Note / Flag buttons have a tap area of at least 44 px (used
// outside, on the tablet). Throwaway E2E booking in the demo company, deleted afterwards.

const LOCALE = 'en';
const MIN_TAP = 43.5; // 44 px, allowing for sub-pixel rounding

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (db && tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

async function open(page: Page, instanceId: string) {
  await page.goto(`/${LOCALE}/staff/checklists/${instanceId}`);
  await expect(page.locator('[data-testid^="checklist-item-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
}

async function expectNoSidewaysOverflow(page: Page) {
  const wide = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *, body > div *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.visibility === 'hidden') continue;
      // Inside a scroll box (e.g. a horizontal photo strip) is fine.
      let p = el.parentElement, scrolls = false;
      // Inside a fixed layer (menus, drawers, bars) is not part of the page width either.
      while (p && p !== document.body) { const cs = getComputedStyle(p); const o = cs.overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || cs.position === 'fixed') { scrolls = true; break } p = p.parentElement }
      if (!scrolls && r.right > vw + 1) out.push(`${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''} right=${Math.round(r.right)} vw=${vw}`);
    }
    return { scroll: document.documentElement.scrollWidth, vw, out: out.slice(0, 8) };
  });
  expect(wide.out, `elements past the right edge: ${wide.out.join('; ')}`).toEqual([]);
  expect(wide.scroll).toBeLessThanOrEqual(wide.vw + 1);
}

async function expectTapTargets(page: Page) {
  const boxes = page.getByTestId('item-check-target');
  const n = await boxes.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < Math.min(n, 5); i++) {
    const b = await boxes.nth(i).boundingBox();
    expect(b && b.width >= MIN_TAP && b.height >= MIN_TAP, `tick box ${i}: ${JSON.stringify(b)}`).toBe(true);
  }
  // Usability plan 2026-12-31: note and flag sit behind one "Problem?" button per row.
  const problem = page.getByTestId('item-problem-toggle').first();
  if (await problem.count()) {
    const b = await problem.boundingBox();
    expect(b && b.height >= MIN_TAP, `problem button: ${JSON.stringify(b)}`).toBe(true);
    await problem.click();
  }
  const note = page.getByTestId('item-notes-toggle').first();
  if (await note.count()) {
    const b = await note.boundingBox();
    expect(b && b.height >= MIN_TAP, `note button: ${JSON.stringify(b)}`).toBe(true);
  }
  const flag = page.getByTestId('item-flag-open').first();
  if (await flag.count()) {
    const b = await flag.boundingBox();
    expect(b && b.height >= MIN_TAP, `flag button: ${JSON.stringify(b)}`).toBe(true);
  }
}

test('handover checklist: nothing sticks out sideways and the item controls are easy to tap', async ({ page }) => {
  await open(page, tb.handoverId);
  await expectNoSidewaysOverflow(page);
  await expectTapTargets(page);
});

test('return checklist: nothing sticks out sideways and the item controls are easy to tap', async ({ page }) => {
  await open(page, tb.returnId);
  await expectNoSidewaysOverflow(page);
  await expectTapTargets(page);
});

test('tapping the larger area around the tick box still ticks the item', async ({ page }) => {
  await open(page, tb.handoverId);
  const target = page.getByTestId('item-check-target').first();
  const input = target.locator('input[type="checkbox"]');
  const before = await input.isChecked();
  await target.scrollIntoViewIfNeeded();
  const b = (await target.boundingBox())!;
  await page.mouse.click(b.x + 3, b.y + 3); // the corner of the tap area, outside the visible box
  await expect(input).toBeChecked({ checked: !before, timeout: 10_000 });
});

// Operations and booking page: small buttons marked .tap-area (app/globals.css) answer a tap a
// little above or below them on touch screens; how they look is unchanged.
async function expectTapAreas(page: Page): Promise<number> {
  return page.evaluate(() => {
    const out: string[] = [];
    let checked = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.tap-area'))) {
      const r = el.getBoundingClientRect();
      // Leave out buttons next to the fixed bottom menu on phones (a tap below them lands on the menu).
      if (r.width === 0 || r.height === 0 || r.top < 30 || r.bottom > window.innerHeight - 90) continue;
      const room = (44 - r.height) / 2;
      if (room < 3) continue; // already tall enough
      const dy = Math.min(8, room - 1);
      for (const y of [r.top - dy, r.bottom + dy]) {
        const hit = document.elementFromPoint(r.left + r.width / 2, y);
        // a hit on a neighbouring small button in the same row (e.g. the page dots) is fine: the tap still lands on a button
        const near = hit?.closest('.tap-area');
        if (!hit || !(hit === el || el.contains(hit) || (near && near.parentElement === el.parentElement))) out.push(`${el.textContent?.trim().slice(0, 20) || el.getAttribute('aria-label') || el.tagName} at y=${Math.round(y)} hit ${hit?.tagName ?? 'nothing'}`);
      }
      if (++checked >= 8) break;
    }
    if (out.length) throw new Error(`taps beside small buttons missed: ${out.join('; ')}`);
    return checked;
  });
}

test('Operations and booking page: small buttons take a tap just above or below them', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  test.skip(!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)), 'not a touch screen');
  // The Today list is always there (Next up hides itself when nothing is coming up).
  await expect(page.getByTestId('ops-today')).toBeVisible({ timeout: 60_000 });
  let checked = 0;
  for (const el of await page.locator('.tap-area').all()) {
    if (!(await el.isVisible())) continue;
    await el.scrollIntoViewIfNeeded();
    checked += await expectTapAreas(page);
    if (checked >= 6) break;
  }

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('booking-more-toggle').click();
  const toggle = page.locator('#reminders .tap-area').first();
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  await toggle.scrollIntoViewIfNeeded();
  checked += await expectTapAreas(page);
  expect(checked).toBeGreaterThan(0);
});

