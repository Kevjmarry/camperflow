import { test, expect } from '@playwright/test';

// Operations layout (density audit): on wide screens the vehicle timeline leads; on phones it
// stays last. "Attention needed" sits above "Next up". The getting-started card shows only the
// steps still to do (finished ones behind "Show finished steps"). Read-only.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('#ops-section-next-up')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#ops-section-timeline')).toBeVisible({ timeout: 60_000 });
});

test('timeline first on wide screens, last on phones; attention above next up', async ({ page }) => {
  const y = async (sel: string) => (await page.locator(sel).boundingBox())!.y;
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  const timeline = await y('#ops-section-timeline');
  const nextUp = await y('#ops-section-next-up');
  if (wide) expect(timeline, 'timeline above next up').toBeLessThan(nextUp);
  else expect(timeline, 'timeline below on rent now').toBeGreaterThan(await y('#ops-section-on-rent'));

  if (await page.locator('#ops-section-attention').count()) {
    expect(await y('#ops-section-attention')).toBeLessThan(nextUp);
  }
});

test('the getting-started card hides finished steps until asked', async ({ page }) => {
  const card = page.getByTestId('setup-checklist');
  test.skip((await card.count()) === 0, 'setup finished or hidden for this demo company');
  const done = card.locator('[data-testid^="setup-step-"][data-done="true"]');
  test.skip((await done.count()) === 0, 'no finished steps yet');
  await expect(done.first()).toBeHidden();
  await card.getByTestId('setup-show-done').click();
  await expect(done.first()).toBeVisible();
});

test('attention needed: one row per vehicle, nothing empty, counted documents, nothing spills out', async ({ page }) => {
  const box = page.locator('#ops-section-attention');
  test.skip(!(await box.count()), 'the demo company has nothing that needs attention');
  const rows = box.locator('.ops-attention-row');
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  const vehicles: string[] = [];
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    expect(Number(await row.getAttribute('data-chips')), 'no empty rows').toBeGreaterThan(0);
    const v = await row.getAttribute('data-vehicle');
    if (v) vehicles.push(v);
  }
  expect(new Set(vehicles).size, 'each vehicle once').toBe(vehicles.length);

  // The tags stay inside the box.
  const overflow = await box.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // A row with expired documents shows one counted tag; the full list unfolds on tap.
  const grouped = box.locator('details.ops-attention-details').first();
  if (await grouped.count()) {
    await expect(grouped.locator('summary')).toContainText(/document/);
    await expect(grouped.getByTestId('ops-attention-all')).toBeHidden();
    await grouped.locator('summary .ops-attention-caret').click();
    await expect(grouped.getByTestId('ops-attention-all')).toBeVisible();
  }
});
