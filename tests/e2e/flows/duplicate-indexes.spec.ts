import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 139 dropped one of each pair of identical indexes (Performance Advisor "Duplicate
// Index"). The lookups those indexes serve still work: a company's checklist templates, and a
// vehicle's unresolved issues (the readiness check). Read-only, demo company only.

const LOCALE = 'en';

test('checklist templates by company and unresolved vehicle issues still load', async () => {
  const db = (await demoStaffClient()).client; // aborts unless the user is in the demo company

  const templates = await db.from('checklist_templates').select('id').eq('company_id', DEMO_COMPANY_ID);
  expect(templates.error).toBeNull();
  expect(templates.data!.length).toBeGreaterThan(0);

  const { data: vehicle } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1).single();
  const issues = await db.from('vehicle_issues').select('id').eq('vehicle_id', vehicle!.id).eq('resolved', false);
  expect(issues.error).toBeNull();
});

test('the checklist templates page lists the templates', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/checklists/templates`);
  await expect(page.locator('a[href*="/staff/checklists/templates/"]').first()).toBeVisible({ timeout: 60_000 });
});
