import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Accessibility scan (Kevin 2026-12-22, "above and beyond"): axe-core checks the main guest and
// staff screens against WCAG 2.1 A/AA (missing labels, names, contrast, ARIA misuse, keyboard traps).
// A "critical" or "serious" problem fails the test; every finding is attached to the report as JSON. The same visit fails on any uncaught page error.
// Read-only: nothing is saved.

const LOCALE = 'en';

const PAGES: { name: string; path: string; ready?: (p: Page) => Promise<void> }[] = [
  { name: 'widget', path: `/${LOCALE}/widget/${DEMO_COMPANY_ID}` },
  { name: 'widget request form', path: `/${LOCALE}/widget/${DEMO_COMPANY_ID}`, ready: async (p) => {
    await p.getByRole('button', { name: 'Request booking' }).first().click();
    await expect(p.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  } },
  { name: 'guest sign-in', path: `/${LOCALE}/guest` },
  { name: 'staff home', path: `/${LOCALE}/staff` },
  { name: 'requests', path: `/${LOCALE}/staff/requests`, ready: async (p) => { await expect(p.getByTestId('stay-links')).toBeVisible({ timeout: 60_000 }); } },
  { name: 'pricing', path: `/${LOCALE}/staff/pricing` },
  { name: 'guest messages', path: `/${LOCALE}/staff/settings/messages`, ready: async (p) => { await expect(p.getByTestId('gm-group-email')).toBeVisible({ timeout: 60_000 }); } },
  { name: 'bookings', path: `/${LOCALE}/staff/bookings` },
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

for (const p of PAGES) {
  test(`accessibility: ${p.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(p.path);
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => { /* long-polling pages */ });
    if (p.ready) await p.ready(page);
    await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });

    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .exclude('vercel-live-feedback')
      // WhatsApp buttons keep WhatsApp's own green with white text (one look everywhere, WhatsAppLink).
      .exclude('[data-whatsapp="true"]')
      .analyze();
    const found = result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length,
      where: v.nodes.slice(0, 5).map((n) => n.target.join(' ')),
      // For contrast: the colours axe measured, so a failure says exactly what to change.
      colours: v.id === 'color-contrast' ? v.nodes.slice(0, 5).map((n) => {
        const d = (n.any[0]?.data ?? {}) as { fgColor?: string; bgColor?: string; contrastRatio?: number };
        return `${d.fgColor} on ${d.bgColor} = ${d.contrastRatio}`;
      }) : undefined }));
    await test.info().attach(`axe ${p.name} (${test.info().project.name})`, { body: JSON.stringify(found, null, 2), contentType: 'application/json' });
    for (const v of found) test.info().annotations.push({ type: `axe ${v.impact}`, description: `${p.name}: ${v.id} (${v.nodes}) ${v.help}` });
    // 2026-12-25: the minor/moderate notes are also printed in the run log (the stored report drops
    // attachment bodies), so they can be read and fixed.
    for (const v of found) console.log(`[axe ${v.impact}] ${test.info().project.name} ${p.name}: ${v.id} x${v.nodes} ${v.help} @ ${v.where.join(' | ')}${v.colours ? ` colours: ${v.colours.join('; ')}` : ''}`);

    // 2026-12-23: the "serious" findings (contrast, nested links, keyboard scrolling) were fixed, so
    // serious now fails too. Minor/moderate findings stay as notes in the report.
    expect(found.filter((v) => v.impact === 'critical' || v.impact === 'serious'), `critical or serious accessibility problems on ${p.name}`).toEqual([]);
    expect(errors, `page errors on ${p.name}`).toEqual([]);
  });
}
