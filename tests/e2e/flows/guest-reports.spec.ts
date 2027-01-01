import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 5 (migration 123): guests report a problem (with photos), return out of hours
// (key-box instructions, photos, km, fuel) and report lost items; staff see the reports on the
// booking and reply. Main guest link only; photos go up only through single-use tickets. Demo
// companies only: throwaway bookings (their reports go with them) and the settings are restored.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const BUCKET = 'guest-report-photos';
const INSTRUCTIONS = 'E2E: park in bay 3, key box left of the door, code 0000.';
// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let db: SupabaseClient;
let anon: SupabaseClient;
let out: TestBooking;    // camper is out, return time 1 h ago (return day, all windows open)
let future: TestBooking; // confirmed, far in the future (nothing open yet)
let tokenOut: string;
let tokenFuture: string;
let saved: { guest_self_return_enabled: boolean; guest_self_return_instructions: string | null } | null = null;

const tokenOf = async (id: string) => {
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return data.guest_access_token as string;
};
const reportsOf = async (bk: TestBooking, tk: string) =>
  (await anon.rpc('get_guest_reports', { p_code: bk.bookingNumber, p_token: tk })).data as {
    problem_open: boolean; lost_open: boolean; self_return_open: boolean; self_return_instructions: string | null;
    reports: { kind: string; status: string; staff_reply: string | null; photo_count: number }[];
  } | null;
const ticket = async (bk: TestBooking, tk: string, kind: string, count: number) =>
  (await anon.rpc('guest_photo_ticket', { p_code: bk.bookingNumber, p_token: tk, p_kind: kind, p_count: count })).data as { ok: boolean; error?: string; paths?: string[] };
const submit = async (bk: TestBooking, tk: string, kind: string, details: object, photos: string[]) =>
  (await anon.rpc('guest_submit_report', { p_code: bk.bookingNumber, p_token: tk, p_kind: kind, p_details: details, p_photos: photos })).data as { ok: boolean; error?: string };
const upload = (path: string) => anon.storage.from(BUCKET).upload(path, PNG, { contentType: 'image/png', upsert: false });
const setSelfReturn = async (enabled: boolean, text: string | null) =>
  expect((await db.from('company_settings').update({ guest_self_return_enabled: enabled, guest_self_return_instructions: text }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings').select('guest_self_return_enabled, guest_self_return_instructions').eq('id', DEMO_COMPANY_ID).single();
  saved = s as typeof saved;
  await setSelfReturn(false, null);

  const now = await companyNowMs(db);
  out = await createTestBooking(db, { pickupAt: new Date(now - 3 * 86_400_000), returnAt: new Date(now - 3_600_000) }, 'on_rent');
  future = await createTestBooking(db);
  tokenOut = await tokenOf(out.bookingId);
  tokenFuture = await tokenOf(future.bookingId);
});

test.afterAll(async () => {
  if (!db) return;
  for (const bk of [out, future]) if (bk) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
});

test('reports need the main guest link; guests and staff can\'t read or write the tables directly', async () => {
  expect(await reportsOf(out, WRONG_TOKEN)).toBeNull();
  expect((await ticket(out, WRONG_TOKEN, 'problem', 1)).error).toBe('not_found');
  expect((await submit(out, WRONG_TOKEN, 'problem', { urgency: 'can_drive', description: 'Wrong token' }, [])).error).toBe('not_found');

  // The co-driver link gets nothing either.
  const group = crypto.randomUUID();
  await db.from('bookings').update({ guest_group_token: group }).eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(await reportsOf(out, group)).toBeNull();
  expect((await ticket(out, group, 'problem', 1)).error).toBe('not_found');

  expect((await anon.from('guest_reports').select('id').limit(1)).data ?? []).toHaveLength(0);
  expect((await anon.from('guest_photo_tickets').select('path').limit(1)).data ?? []).toHaveLength(0);
  const direct = await db.from('guest_reports').insert({ company_id: DEMO_COMPANY_ID, booking_id: out.bookingId, kind: 'problem' });
  expect(direct.error).not.toBeNull();
  // No ticket, no upload.
  expect((await upload(`${DEMO_COMPANY_ID}/${out.bookingId}/problem/${crypto.randomUUID()}.jpg`)).error).not.toBeNull();
  // Guests can't call the staff function.
  expect((await anon.rpc('staff_handle_guest_report', { p_id: crypto.randomUUID(), p_status: 'handled', p_reply: null })).error).not.toBeNull();
});

test('nothing is open before the trip; out-of-hours return needs the switch and instructions', async () => {
  const f = await reportsOf(future, tokenFuture);
  expect(f).toMatchObject({ problem_open: false, lost_open: false, self_return_open: false });
  expect((await ticket(future, tokenFuture, 'problem', 1)).error).toBe('closed');
  expect((await submit(future, tokenFuture, 'lost_item', { description: 'Sunglasses' }, [])).error).toBe('closed');

  expect(await reportsOf(out, tokenOut)).toMatchObject({ problem_open: true, lost_open: true, self_return_open: false, self_return_instructions: null });
  await setSelfReturn(true, null); // switched on but no instructions: still hidden
  expect((await reportsOf(out, tokenOut))!.self_return_open).toBe(false);
  expect((await submit(out, tokenOut, 'self_return', { km: '1000', fuel: 'full', keys_in_box: true }, [])).error).toBe('closed');
  await setSelfReturn(true, INSTRUCTIONS);
  expect(await reportsOf(out, tokenOut)).toMatchObject({ self_return_open: true, self_return_instructions: INSTRUCTIONS });
});

test('the guest reports a problem with a photo on the report page', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(out.bookingNumber)}&token=${tokenOut}`);
  await expect(page.getByTestId('guest-card-selfReturn')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('guest-card-report').click();
  await expect(page.getByTestId('report-self-return-instructions')).toHaveText(INSTRUCTIONS, { timeout: 20_000 });

  const form = page.getByTestId('report-problem');
  await form.getByTestId('report-problem-urgency-need_help').check();
  await form.getByTestId('report-problem-description').fill('E2E: the water pump makes no sound.');
  await form.getByTestId('report-problem-photos').setInputFiles({ name: 'pump.png', mimeType: 'image/png', buffer: PNG });
  await expect(form.getByTestId('report-problem-photo-list')).toHaveAttribute('data-count', '1');
  await form.getByTestId('report-problem-submit').click();
  await expect(form.getByTestId('report-problem-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  await expect(page.locator('[data-testid="report-item"][data-kind="problem"]')).toBeVisible({ timeout: 20_000 });

  const { data } = await db.from('guest_reports').select('kind, details, photos').eq('booking_id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(data).toHaveLength(1);
  expect(data![0]).toMatchObject({ kind: 'problem', details: { urgency: 'need_help' } });
  expect(data![0].photos).toHaveLength(1);
  // Staff of the company can open the photo.
  expect((await db.storage.from(BUCKET).createSignedUrl(data![0].photos[0], 60)).error).toBeNull();
});

test('out-of-hours return: photos only through tickets, at least 4, once per booking', async () => {
  const tk = await ticket(out, tokenOut, 'self_return', 4);
  expect(tk.ok).toBe(true);
  const paths = tk.paths!;
  for (const p of paths) expect((await upload(p)).error).toBeNull();
  // A ticketed file can't be overwritten, and guests can't read it back.
  expect((await upload(paths[0])).error).not.toBeNull();
  expect((await anon.storage.from(BUCKET).download(paths[0])).error).not.toBeNull();

  const details = { km: '123456', fuel: 'three_quarters', keys_in_box: true, note: 'E2E self return' };
  expect((await submit(out, tokenOut, 'self_return', details, paths.slice(0, 3))).error).toBe('invalid_input');
  expect((await submit(out, tokenOut, 'self_return', { ...details, keys_in_box: false }, paths)).error).toBe('invalid_input');
  const forged = [...paths.slice(0, 3), `${DEMO_COMPANY_ID}/${out.bookingId}/self_return/${crypto.randomUUID()}.jpg`];
  expect((await submit(out, tokenOut, 'self_return', details, forged)).error).toBe('photos');
  expect(await submit(out, tokenOut, 'self_return', details, paths)).toMatchObject({ ok: true });
  expect((await submit(out, tokenOut, 'self_return', details, paths)).error).toBe('already_sent');
  expect((await reportsOf(out, tokenOut))!.self_return_open).toBe(false);

  // Lost item without photos is fine.
  expect(await submit(out, tokenOut, 'lost_item', { description: 'E2E: blue sunglasses', where: 'door pocket' }, [])).toMatchObject({ ok: true });
});

test('staff see the reports on the booking, reply, and the guest sees the reply', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${out.bookingId}`);
  const panel = page.getByTestId('guest-reports');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByTestId('guest-report')).toHaveCount(3);
  await expect(panel.locator('[data-testid="guest-report"][data-kind="self_return"]').getByTestId('guest-report-photos')).toHaveAttribute('data-count', '4');

  const lost = panel.locator('[data-testid="guest-report"][data-kind="lost_item"]');
  // Usability PR 4: one tap ("Found"); the reply typed first goes with it.
  await lost.getByTestId('guest-report-reply').fill('E2E: found them, we will post them.');
  await lost.getByTestId('guest-report-found').click();
  await expect(lost.getByTestId('guest-report-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(panel.locator('[data-testid="guest-report"][data-kind="lost_item"]')).toHaveAttribute('data-status', 'found');

  // A lost item can't be marked "handled", only found / not found.
  const { data: row } = await db.from('guest_reports').select('id').eq('booking_id', out.bookingId).eq('kind', 'lost_item').single();
  expect(((await db.rpc('staff_handle_guest_report', { p_id: row!.id, p_status: 'handled', p_reply: null })).data as { error?: string }).error).toBe('invalid_input');

  const r = await reportsOf(out, tokenOut);
  expect(r!.reports.find((x) => x.kind === 'lost_item')).toMatchObject({ status: 'found', staff_reply: 'E2E: found them, we will post them.' });

  await page.context().clearCookies({ name: /^sb-/ });
  await page.goto(`/${LOCALE}/guest/report?code=${encodeURIComponent(out.bookingNumber)}&token=${tokenOut}`);
  await expect(page.locator('[data-testid="report-item"][data-kind="lost_item"]').getByTestId('report-reply')).toContainText('found them', { timeout: 20_000 });
  await expect(page.getByTestId('report-self-return')).toHaveCount(0);

  await page.goto(`/${LOCALE}/guest/report?code=${encodeURIComponent(out.bookingNumber)}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
});
