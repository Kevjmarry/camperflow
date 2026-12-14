import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Kevin 2026-12-14 (competitor check): portal calendars (iCal per vehicle) are imported every hour,
// not once a night, so a booking made on a portal blocks the van in CamperFlow within the hour.
// Reads the Vercel cron config only; nothing is fetched or changed.

test('the iCal import job runs every hour', () => {
  const cfg = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { crons: { path: string; schedule: string }[] };
  const job = cfg.crons.find((c) => c.path === '/api/cron/sync-calendars');
  expect(job?.schedule).toBe('0 * * * *');
  // The other nightly jobs keep their times.
  expect(cfg.crons.find((c) => c.path === '/api/cron/payments')?.schedule).toBe('0 7 * * *');
});

test('the vehicle page says "Every hour" for the automatic import', () => {
  const page = readFileSync(join(process.cwd(), 'app', '[locale]', 'staff', 'vehicles', '[id]', 'page.tsx'), 'utf8');
  expect(page).toContain('const CRON_SCHEDULE_KEY = "interval1h"');
  const en = JSON.parse(readFileSync(join(process.cwd(), 'messages', 'en.json'), 'utf8'));
  expect(JSON.stringify(en)).toContain('"interval1h":"Every hour"');
});
