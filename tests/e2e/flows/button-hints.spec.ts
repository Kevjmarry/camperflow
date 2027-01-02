import { test, expect } from '@playwright/test';

// Button hints (Kevin 2026-12-29): action buttons explain what they do. Computer: hover shows the
// hint. Phone: press and hold shows it and the button does NOT fire; a normal tap still works.
// Screen readers get the same text (aria-description). Read-only: nothing is saved.

const LOCALE = 'en';

test('every hint has its text in 5 languages', async () => {
  const fs = await import('node:fs');
  const en = JSON.parse(fs.readFileSync('messages/en.json', 'utf8')).hints as Record<string, string>;
  expect(Object.keys(en).length).toBeGreaterThan(150);
  for (const l of ['sk', 'cs', 'de', 'pl']) {
    const h = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8')).hints as Record<string, string>;
    for (const k of Object.keys(en)) expect(typeof h[k] === 'string' && h[k].length > 0, `${l}: hints.${k}`).toBe(true);
  }
});

test('Operations: the Arrange tiles button explains itself (hover on computer, hold on phone)', async ({ page }, testInfo) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const btn = page.getByTestId('ops-arrange');
  await expect(btn).toBeVisible({ timeout: 30_000 });
  await expect(btn).toHaveAttribute('data-hint', /Saved on this device/);
  // Screen readers: the same text as the hint, on every hinted button on the page.
  const pairs = await page.locator('[data-hint]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-hint'), e.getAttribute('aria-description')]));
  for (const [h, d] of pairs) expect(d).toBe(h);
  const bubble = page.getByTestId('hint-bubble');
  // The bubble sits above or below the button, never over it.
  const clearOfButton = async () => {
    await expect(bubble).toHaveAttribute('data-placement', /above|below/);
    const b = (await bubble.boundingBox())!;
    const r = (await btn.boundingBox())!;
    expect(b.y + b.height <= r.y + 1 || b.y >= r.y + r.height - 1, `bubble ${JSON.stringify(b)} overlaps button ${JSON.stringify(r)}`).toBe(true);
  };

  const touch = !!testInfo.project.use.hasTouch;
  if (!touch) {
    await btn.hover();
    await expect(bubble).toBeVisible({ timeout: 3_000 });
    await expect(bubble).toContainText('Saved on this device');
    await clearOfButton();
    await page.mouse.move(0, 0);
    await expect(bubble).toBeHidden({ timeout: 3_000 });
    return;
  }

  // Press and hold: the hint shows and the button does not fire.
  await expect(async () => {
    const box = (await btn.boundingBox())!;
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true, pointerType: 'touch', isPrimary: true };
    await btn.dispatchEvent('pointerdown', at);
    await page.waitForTimeout(800);
    await btn.dispatchEvent('pointerup', at);
    await btn.dispatchEvent('click');
    await expect(bubble).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(bubble).toContainText('Saved on this device');
  await clearOfButton();
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('ops-arrange-panel')).toHaveCount(0);

  // A normal tap still works.
  await btn.tap();
  await expect(btn).toHaveAttribute('aria-expanded', 'true', { timeout: 5_000 });
  await expect(page.getByTestId('ops-arrange-panel')).toBeVisible();
  await expect(bubble).toBeHidden();
  await btn.tap(); // close again
});

// Links explain themselves too (Kevin 2027-01-02): every link in the Today tile, every To do row and
// the booking / van links in the other tiles carry a hint saying where they lead.
test('Operations: links say where they lead; holding one shows the hint and does not follow the link', async ({ page }, testInfo) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const today = page.getByTestId('ops-today');
  await expect(today).toBeVisible({ timeout: 60_000 });

  // Every link in the Today tile has a hint (WhatsApp buttons are their own component).
  const bare = await today.locator('a:not([data-hint])').evaluateAll((els) => els
    .filter((e) => !(e.getAttribute('href') ?? '').startsWith('https://wa.me'))
    .map((e) => e.getAttribute('data-testid') ?? e.textContent ?? ''));
  expect(bare, `Today links without a hint: ${bare.join(', ')}`).toEqual([]);
  // Every To do row too.
  const todo = page.getByTestId('ops-todo');
  if (await todo.count()) expect(await todo.locator('li a:not([data-hint])').count()).toBe(0);

  const link = page.getByTestId('ops-today-calendar');
  await expect(link).toHaveAttribute('data-hint', /calendar/i);
  const bubble = page.getByTestId('hint-bubble');
  if (!testInfo.project.use.hasTouch) {
    await link.hover();
    await expect(bubble).toBeVisible({ timeout: 3_000 });
    await expect(bubble).toContainText(/calendar/i);
    await page.mouse.move(0, 0);
    await expect(bubble).toBeHidden({ timeout: 3_000 });
  } else {
    // Press and hold: the hint shows and the page does not jump.
    await expect(async () => {
      // A try made before the hint layer is ready follows the link: start each try without the jump.
      await page.evaluate(() => { if (location.hash) history.replaceState(null, '', location.pathname + location.search); });
      const box = (await link.boundingBox())!;
      const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true, pointerType: 'touch', isPrimary: true };
      await link.dispatchEvent('pointerdown', at);
      await page.waitForTimeout(800);
      await link.dispatchEvent('pointerup', at);
      await link.dispatchEvent('click');
      await expect(bubble).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(bubble).toContainText(/calendar/i);
    expect(new URL(page.url()).hash).toBe('');
  }
  // A normal tap or click still follows the link.
  await link.click();
  await expect.poll(() => new URL(page.url()).hash).toBe('#ops-section-timeline');
});

// Hint sweep (Kevin 2027-01-02): the other staff pages got hints on their unclear links and buttons.
// Each page shows at least one, and every hint is also the element's description for screen readers.
for (const path of ['bookings', 'vehicles', 'customers', 'team', 'checklists', 'pricing#prices', 'company', 'guest-content']) {
  test(`hints on /staff/${path}: present, and the same text for screen readers`, async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/${path}`);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => page.locator('[data-hint]').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const pairs = await page.locator('[data-hint]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-hint'), e.getAttribute('aria-description')]));
    for (const [h, d] of pairs) {
      expect((h ?? '').length).toBeGreaterThan(5);
      expect(d).toBe(h);
    }
  });
}

test('the Tips menu switch turns button hints off and on again (saved per person)', async ({ page }, testInfo) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const btn = page.getByTestId('ops-arrange');
  await expect(btn).toBeVisible({ timeout: 30_000 });
  const tips = page.getByTestId('helper-button').filter({ visible: true }).first();
  const toggle = page.getByTestId('hints-toggle').filter({ visible: true }).first();
  const setHints = async (on: boolean) => {
    await expect(async () => {
      if (!(await toggle.isVisible())) await tips.click();
      await expect(toggle).toBeEnabled({ timeout: 2_000 });
      if ((await toggle.isChecked()) !== on) await toggle.click();
      await expect(toggle).toBeChecked({ checked: on, timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await page.keyboard.press('Escape');
  };
  const bubble = page.getByTestId('hint-bubble');
  const touch = !!testInfo.project.use.hasTouch;
  const tryHint = async () => {
    if (!touch) { await btn.hover(); await page.waitForTimeout(900); return; }
    const box = (await btn.boundingBox())!;
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2, bubbles: true, pointerType: 'touch', isPrimary: true };
    await btn.dispatchEvent('pointerdown', at);
    await page.waitForTimeout(900);
    await btn.dispatchEvent('pointerup', at);
  };
  try {
    await setHints(false);
    await tryHint();
    await expect(bubble).toHaveCount(0);
    // The text stays for screen readers.
    await expect(btn).toHaveAttribute('aria-description', /Saved on this device/);
  } finally {
    await setHints(true); // the staff login is shared by every test: always switch hints back on
  }
  if (!touch) await page.mouse.move(0, 0);
  await expect(async () => {
    await tryHint();
    await expect(bubble).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
});

test('the hints switch has its texts in 5 languages', async () => {
  const fs = await import('node:fs');
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8'));
    expect(typeof m.helper.hintsSwitch, `${l}: hintsSwitch`).toBe('string');
    expect(typeof m.helper.hintsSwitchHelp, `${l}: hintsSwitchHelp`).toBe('string');
  }
});
