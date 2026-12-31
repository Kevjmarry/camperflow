import { test, expect } from '@playwright/test';
import { demoStaffClient } from '../fixtures/demo-guard';

// "Getting started" card on Operations. Since settings audit fix 8 it shows the Setup guide's own
// list and count, so it is checked against /staff/setup. Read-only. Demo companies only.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await demoStaffClient(); // aborts unless the user is in the demo company
});

test('managers see the getting-started card with the Setup guide\'s own list and count', async ({ page }) => {
  // Settings audit fix 8: the card and the Setup guide show the same steps and the same count.
  await page.goto(`/${LOCALE}/staff/setup`);
  const progress = page.getByTestId('guide-progress');
  await expect(progress).toBeVisible({ timeout: 60_000 });
  const doneN = await progress.getAttribute('data-done');
  const totalN = await progress.getAttribute('data-total');
  // The guide's "to do" list, in order (steps put off for later are listed separately as guide-later-*).
  const todo = await page.locator('[data-testid^="guide-step-"]').evaluateAll((els) =>
    els.map((e) => (e.getAttribute('data-testid') ?? '').replace('guide-step-', '')));

  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  const card = page.getByTestId('setup-checklist');
  if (todo.length === 0 || doneN === totalN) {
    // Nothing left to do, or every required step done (only optional ones left): the card stays out of the way.
    await expect(card).toHaveCount(0);
    return;
  }
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveAttribute('data-done', doneN ?? '');
  await expect(card).toHaveAttribute('data-total', totalN ?? '');
  await expect(card).toHaveAttribute('data-todo', String(todo.length));
  // Quick tidy (2026-12-31): one line until tapped; the steps are inside.
  await expect(card.getByTestId('setup-summary')).toBeVisible();
  await expect(card.getByTestId('setup-step-' + todo[0])).toBeHidden();
  await card.getByTestId('setup-summary').click();
  const shown = todo.slice(0, 3);
  await expect(card.locator('[data-testid^="setup-step-"]')).toHaveCount(shown.length);
  for (const k of shown) {
    await expect(card.getByTestId(`setup-step-${k}`)).toBeVisible();
    await expect(card.getByTestId(`setup-go-${k}`)).toHaveAttribute('href', new RegExp(`[?&]setup=${k}(&|$)`));
  }
  if (todo.length > 3) await expect(card.getByTestId('setup-more')).toHaveAttribute('href', `/${LOCALE}/staff/setup`);

  // Optional settings: listed with their current value and a link to change them.
  await card.getByTestId('setup-optional').locator('summary').click();
  await expect(card.getByTestId('setup-default-driver')).toBeVisible();
  await expect(card.getByTestId('setup-default-driver').getByRole('link')).toHaveAttribute('href', /\/staff\/company#driver-requirements$/);
});

test('"Hide" removes the card and it stays hidden after a reload', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  const card = page.getByTestId('setup-checklist');
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  test.skip((await card.count()) === 0, 'nothing left in the setup guide, so the card is not shown');
  await expect(card).toBeVisible();
  await card.getByTestId('setup-summary').click();
  await card.getByTestId('setup-hide').click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
});

test('pricing page says which setting is required', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#prices`);
  await expect(page.getByTestId('pricing-required-hint')).toContainText('Only the base price per vehicle is required', { timeout: 60_000 });
  await expect(page.locator('#vehicle-prices')).toBeVisible();
});
