import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Widget date preselection (?from=&to=) and booking-step events for the embedding page
// ({ type: 'camperflow-widget-event', event, vehicleId?, from?, to?, nights? }).
// A stand-in website embeds the widget with its OWN iframe (like epicvans.sk does) and records
// every message. The send is answered by a stub, so no request is stored. Widget switch put back.

const LOCALE = 'en';

let db: SupabaseClient;
let original: { widget_public_enabled: boolean } | null = null;
let vehicleId = '';
let seededRateId = '';

test.describe.configure({ mode: 'serial' });

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const FROM = iso(Date.now() + 90 * day);
const TO = iso(Date.now() + 97 * day);

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('widget_public_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: data!.widget_public_enabled };
  const on = await db.from('company_settings').update({ widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const ids = (data as { widget_vehicle_ids: string[] | null }).widget_vehicle_ids;
  if (ids?.length) q = q.in('id', ids);
  const { data: v } = await q;
  vehicleId = (v?.[0]?.id as string) ?? '';
  expect(vehicleId).not.toBe('');
  // Days without a price are closed in the widget; Demo B's van may have none, so give it a test base price (removed after).
  const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId).is('season_id', null).limit(1);
  if (!base?.length) {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

type Msg = { type?: string; event?: string; vehicleId?: string; from?: string; to?: string; nights?: number; [k: string]: unknown };

// Stand-in website on the preview origin (Vercel preview protection only lets the iframe in with
// the CI login cookie). It builds the widget URL itself and records every message from the frame.
async function openHost(page: Page, origin: string, query: string) {
  const hostUrl = `${origin}/__e2e-widget-own-iframe`;
  const src = `${origin}/${LOCALE}/widget/${DEMO_COMPANY_ID}?${query}`;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><body style="margin:0">
<iframe id="cf" src="${src}" style="width:100%;border:0;height:400px"></iframe>
<script>
  window.__msgs = [];
  window.addEventListener('message', function (e) {
    var f = document.getElementById('cf');
    if (e.source !== f.contentWindow || e.origin !== ${JSON.stringify(origin)}) return;
    window.__msgs.push(e.data);
    if (e.data && e.data.type === 'camperflow-widget-height') f.style.height = e.data.height + 'px';
  });
</script></body></html>`,
  }));
  await page.goto(hostUrl);
  return page.frameLocator('#cf');
}

const events = (page: Page) => page.evaluate(() =>
  ((window as unknown as { __msgs: Msg[] }).__msgs ?? []).filter((m) => m && m.type === 'camperflow-widget-event'));

test('single-van URL with dates opens with the range and form filled in; events reach the page', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  // Stub the send: the step event is what is tested, not storing a request.
  await page.route(/\/api\/widget\/(request|enquiry)$/, (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
  }));
  const widget = await openHost(page, origin, `vehicles=${vehicleId}&color=ceab6a&from=${FROM}&to=${TO}`);

  // Form already open with the dates (and the one van) filled in.
  const pickup = widget.locator('#wf-pickup');
  await expect(pickup).toHaveValue(FROM, { timeout: 60_000 });
  await expect(widget.locator('#wf-return')).toHaveValue(TO);

  // widget_opened carries the preselection; dates_selected follows once; height still works.
  await expect.poll(async () => (await events(page)).map((e) => e.event), { timeout: 15_000 })
    .toEqual(expect.arrayContaining(['widget_opened', 'dates_selected']));
  const ev = await events(page);
  const opened = ev.find((e) => e.event === 'widget_opened')!;
  expect(opened).toMatchObject({ vehicleId, from: FROM, to: TO, nights: 7 });
  expect(ev.filter((e) => e.event === 'dates_selected')).toHaveLength(1);
  expect(ev.find((e) => e.event === 'dates_selected')).toMatchObject({ vehicleId, from: FROM, to: TO, nights: 7 });
  const heights = await page.evaluate(() => ((window as unknown as { __msgs: Msg[] }).__msgs).filter((m) => m?.type === 'camperflow-widget-height').length);
  expect(heights).toBeGreaterThan(0);

  // Send: request form (online booking on) or enquiry form.
  const isRequest = await widget.getByTestId('request-form').count() > 0;
  await widget.locator('#wf-name').fill('E2E Widget');
  await widget.locator('#wf-last-name').fill('Events');
  await widget.locator('#wf-email').fill('e2e-widget-events@example.com');
  await widget.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await widget.getByTestId('wf-address-street').fill('Hlavná 1');
  await widget.getByTestId('wf-address-city').fill('Bratislava');
  if (isRequest) {
    await widget.getByTestId('request-adults').fill('2');
    if (await widget.getByTestId('terms-accept').count()) await widget.getByTestId('terms-accept').check();
    await widget.getByTestId('request-submit').click();
  } else {
    await widget.locator('button[type="submit"]').first().click();
  }
  const sentName = isRequest ? 'request_sent' : 'enquiry_sent';
  await expect.poll(async () => (await events(page)).map((e) => e.event), { timeout: 15_000 }).toContain(sentName);

  // No guest personal data in any event: only type, event, vehicle and dates.
  for (const e of await events(page)) {
    for (const k of Object.keys(e)) expect(['type', 'event', 'vehicleId', 'from', 'to', 'nights', 'value', 'currency']).toContain(k);
    expect(JSON.stringify(e)).not.toContain('e2e-widget-events');
    expect(JSON.stringify(e)).not.toContain('E2E Widget Events');
  }
});

test('bad dates are ignored: the widget opens as usual', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const past = iso(Date.now() - 30 * day);
  for (const q of [`from=${past}&to=${FROM}`, `from=${TO}&to=${FROM}`, `from=2027-02-30&to=2027-03-04`, `from=nonsense&to=${TO}`]) {
    const widget = await openHost(page, origin, `vehicles=${vehicleId}&${q}`);
    // The call-to-action button shows, the form stays closed, and widget_opened has no dates.
    await expect(widget.getByRole('button', { name: /Request availability \/ Enquire|Request booking/ }).first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => (await events(page)).map((e) => e.event), { timeout: 15_000 }).toContain('widget_opened');
    const opened = (await events(page)).find((e) => e.event === 'widget_opened')!;
    expect(opened.from, q).toBeUndefined();
    expect((await events(page)).some((e) => e.event === 'dates_selected'), q).toBe(false);
  }
});

test('the all-vans widget fills the dates and leaves the van to the guest', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const widget = await openHost(page, origin, `from=${FROM}&to=${TO}`);
  await expect(widget.locator('#wf-pickup')).toHaveValue(FROM, { timeout: 60_000 });
  await expect(widget.locator('#wf-return')).toHaveValue(TO);
  await expect.poll(async () => (await events(page)).some((e) => e.event === 'widget_opened'), { timeout: 15_000 }).toBe(true);
  const ev = (await events(page)).find((e) => e.event === 'widget_opened')!;
  expect(ev).toMatchObject({ from: FROM, to: TO, nights: 7 });
});
