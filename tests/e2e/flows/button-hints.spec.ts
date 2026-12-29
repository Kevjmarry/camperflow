import { test, expect } from '@playwright/test';

// Button hints (Kevin 2026-12-29): action buttons explain what they do. Computer: hover shows the
// hint. Phone: press and hold shows it and the button does NOT fire; a normal tap still works.
// Screen readers get the same text (aria-description). Read-only: nothing is saved.

const LOCALE = 'en';

test('every hint has its text in 5 languages', async () => {
  const fs = await import('node:fs');
  const en = JSON.parse(fs.readFileSync('messages/en.json', 'utf8')).hints as Record<string, string>;
  expect(Object.keys(en).length).toBeGreaterThan(30);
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
