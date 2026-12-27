import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_DEMO_ID } from '../fixtures/demo-guard';
import { demoSnapshotPayload } from '../../../lib/demo/snapshotPayload';
import { bucketForPath } from '../../../lib/storage/evidence';

// Demo refresh PR 3b: the "What to try" list on Operations (Alpine demo only) and the demo's
// photos: the Laika's photo and every checklist photo the snapshot points to, ID photos included
// (scripts/demo/upload-sample-photos.mjs; the ID-photo retention job runs on the demo date).

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  test.skip(DEMO_COMPANY_ID !== ALPINE_DEMO_ID, 'the demo controls are shown for the Alpine demo company only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('"What to try" lists the demo steps and each one opens its screen', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.getByTestId('demo-tour-button').click();
  const tour = page.getByTestId('demo-tour');
  await expect(tour).toBeVisible();
  await expect(tour.locator('li')).toHaveCount(16);

  // Every link step points at a page that loads.
  const links = tour.locator('a[data-testid^="demo-tour-step-"]');
  const hrefs = await links.evaluateAll((els) => els.map((e) => (e as HTMLAnchorElement).getAttribute('href')!));
  expect(hrefs.length).toBe(15);
  for (const href of hrefs) {
    expect(href.startsWith(`/${LOCALE}/staff/`), href).toBeTruthy();
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }

  // The "needs attention" step stays on Operations and closes the list.
  await page.getByTestId('demo-tour-step-5').click();
  await expect(tour).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/operations`));

  // Step 1 opens today's pickup.
  await page.getByTestId('demo-tour-button').click();
  await page.getByTestId('demo-tour-step-1').click();
  await expect(page).toHaveURL(/\/staff\/bookings\/9a739596-ac2e-4be9-a613-375fef743743/, { timeout: 30_000 });
  await expect(page.getByText('RIYQ').first()).toBeVisible({ timeout: 30_000 });
});

test('the demo photos exist: the Laika and the pickup ID photos', async ({ request }) => {
  const payload = demoSnapshotPayload() as Record<string, Record<string, unknown>[]>;
  const laika = payload.vehicles.find((v) => v.name === 'Laika Ecovip 690');
  expect(laika?.photo_url, 'the Laika has a photo').toBeTruthy();
  expect((await request.get(String(laika!.photo_url))).status()).toBe(200);

  // Every evidence photo the snapshot points to is in storage; ID photos in the private bucket.
  const db = (await demoStaffClient()).client;
  const paths = [...new Set([...JSON.stringify(payload).matchAll(/"(aa8c5a35-8c06-4dee-8c13-7b3523f549d2\/[^"]+\.(?:jpe?g|png|webp))"/g)].map((m) => m[1]))]
    .filter((p) => !p.includes('/contracts/')) // contract files: booking-documents, checked in demo-reset.spec
    .filter((p) => !payload.extras.some((e) => e.photo_path === p)) // extras photos: extra-photos bucket, checked below
    .filter((p) => !(payload.booking_charges ?? []).some((c) => c.photo_path === p)) // package photos (208): extra-photos too
    .filter((p) => !p.includes('/demo-gallery-')); // gallery photos (extra-photos): checked in demo-showcase.spec
  expect(paths.length).toBeGreaterThan(10);
  const ids = paths.filter((p) => p.includes('/pickup/id/'));
  expect(ids.length).toBe(4);
  for (const p of paths) {
    // Guest trip and pickup photos (story): guest-report-photos; checklist photos: evidence buckets.
    const bucket = /\/(trip_photo|pickup_photos|return_photos)\//.test(p) ? 'guest-report-photos' : bucketForPath(p);
    const { data, error } = await db.storage.from(bucket).createSignedUrl(p, 60);
    expect(error, p).toBeNull();
    expect((await request.head(data!.signedUrl)).status(), p).toBe(200);
  }
  // Extras and package photos (public bucket).
  for (const e of [...payload.extras, ...(payload.booking_charges ?? [])].filter((x) => x.photo_path)) {
    const url = db.storage.from('extra-photos').getPublicUrl(String(e.photo_path)).data.publicUrl;
    expect((await request.head(url)).status(), String(e.photo_path)).toBe(200);
  }
});

test('after a reset no story booking is a missed handover (Thomas and Matteo are on rent, handed over)', async () => {
  // A checklist completed in the snapshot stays completed only with all its items ticked
  // (lib/demo/story.ts); otherwise Operations shows "Missed handovers".
  const db = (await demoStaffClient()).client;
  const { data, error } = await db.from('ops_bookings').select('booking_number, booking_status, handover_checklist_done')
    .eq('company_id', DEMO_COMPANY_ID).in('booking_number', ['BK-20260531-9KN6', 'BK-20260531-EZVH']);
  expect(error).toBeNull();
  expect(data).toHaveLength(2);
  for (const b of data!) expect(b.handover_checklist_done, b.booking_number).toBe(true);
});

test('after a reset every booked fee, package and extra has its name (no "(no name)")', async ({ page }) => {
  // The story saves each line with its name, as the app does (lib/demo/story.ts lineName).
  const db = (await demoStaffClient()).client;
  const { data: story } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID)
    .in('booking_number', ['BK-20260531-RIYQ', 'BK-20260531-9KN6', 'BK-20260531-XGRI']);
  const { data: lines, error } = await db.from('booking_extras').select('id, kind, name_i18n').eq('company_id', DEMO_COMPANY_ID)
    .in('booking_id', (story ?? []).map((b) => b.id));
  expect(error).toBeNull();
  expect(lines!.length).toBe(7);
  for (const l of lines!) expect((l.name_i18n as Record<string, string> | null)?.en, `${l.kind} ${l.id}`).toBeTruthy();

  const { data: thomas } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID)
    .eq('booking_number', 'BK-20260531-9KN6').single();
  await page.goto(`/${LOCALE}/staff/bookings/${thomas!.id}`);
  await expect(page.getByText(/VIP Experience/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('(no name)')).toHaveCount(0);
});
