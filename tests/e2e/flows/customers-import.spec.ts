import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { parseCsv } from '../../../lib/customers/import/parseCsv';
import { buildCustomerPreview, normalizePhone } from '../../../lib/customers/import/customerImport';
import { isPlaceholderName, isPlaceholderPhone } from '../../../lib/customers/placeholders';
import { findOrCreateCustomer } from '../../../lib/customers/findOrCreateCustomer';

// Customer import (migration 171): Bookingmood contacts or generic CSV → preview (create / update /
// skip / error, test rows skipped, duplicates merged, placeholder phones dropped) → apply. Matching is
// by e-mail, then real phone, never by name; an update only fills empty fields; imported leads get
// no offer emails without an explicit opt-in. Placeholder data ("Unknown guest", +421000000000)
// never matches a client. Made-up rows in the demo company only, removed afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const mail = (n: string) => `e2e-cimp-${RUN}-${n}@example.com`;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

const BM_HEADER = 'id,avatar,email,phone,created_at,updated_at,organization_id,language,creator_id,first_name,last_name,street,street2,zip,city,province,state,country,name,notes,company_name,country_code,e_invoice_scheme,e_invoice_address,sms_opt_in,address,sms_failed_at,sms_failure_reason';
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v); // values with a comma are quoted, as in real exports
const bm = (o: { email?: string; phone?: string; first?: string; last?: string; notes?: string; company?: string; address?: string }) =>
  [randomUUID(), '', o.email ?? '', o.phone ?? '', '2025-03-01T10:00:00+00:00', '', 'org', 'sk-SK', '', o.first ?? '', o.last ?? '',
    'Street 1', '', '02001', 'Town', '', '', 'Slovensko', '', o.notes ?? '', o.company ?? '', 'SK', '', '', 'true', o.address ?? '', '', ''].map(csvCell).join(',');

let db: SupabaseClient;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).ilike('email', `e2e-cimp-${RUN}-%`);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('CSV parser: quoted commas, doubled quotes, line breaks inside quotes, tab files', () => {
  const { headers, rows } = parseCsv('name,email,notes\r\n"Doe, Jane",jane@x.io,"said ""hi""\nnext line"\n\nBob,bob@x.io,\n');
  expect(headers).toEqual(['name', 'email', 'notes']);
  expect(rows).toEqual([
    { name: 'Doe, Jane', email: 'jane@x.io', notes: 'said "hi"\nnext line' },
    { name: 'Bob', email: 'bob@x.io', notes: '' },
  ]);
  expect(parseCsv('name\temail\nAnn\tann@x.io').rows).toEqual([{ name: 'Ann', email: 'ann@x.io' }]);
});

test('phones: E.164 where possible, placeholders and junk left empty', () => {
  expect(normalizePhone('0905 123 456')).toEqual({ phone: '+421905123456', warning: null });
  expect(normalizePhone('905123456').phone).toBe('+421905123456');
  expect(normalizePhone('00421 905 123 456').phone).toBe('+421905123456');
  expect(normalizePhone('++421905123456').phone).toBe('+421905123456');
  expect(normalizePhone('+49 171 1234567').phone).toBe('+491711234567');
  expect(normalizePhone('+421000000000')).toEqual({ phone: '', warning: 'phone_placeholder' });
  expect(normalizePhone('000000')).toEqual({ phone: '', warning: 'phone_placeholder' });
  expect(normalizePhone('12345')).toEqual({ phone: '', warning: 'phone_invalid' });
  expect(isPlaceholderPhone('+421 000 000 000')).toBe(true);
  expect(isPlaceholderPhone('+421905123456')).toBe(false);
  expect(isPlaceholderName('Unknown guest')).toBe(true);
  expect(isPlaceholderName('[?] Unknown guest')).toBe(true);
  expect(isPlaceholderName('Jana Nováková')).toBe(false);
});

test('preview: test rows skipped, duplicates merged, e-mail out of company, existing matched by e-mail not name', () => {
  const csv = [
    BM_HEADER,
    bm({ email: mail('a'), phone: '0905 111 222', first: 'Anna', last: 'Lead' }),
    bm({ email: mail('A').toUpperCase(), phone: '', first: 'Anna', last: 'Lead', notes: 'wants August' }),
    bm({ email: '', phone: '+421905111222', first: 'Anna', last: 'L.', company: 'Lead s.r.o.' }),
    bm({ email: 'info@company.sk', phone: '+421000000000', first: 'INTERNAL TEST', last: 'Static' }),
    bm({ email: 'x@bookingmood.com', first: 'Bm', last: 'Support' }),
    bm({ email: '', phone: '000000', first: 'Petr', last: 'Nophone', company: `Petr ${mail('p')}` }),
    bm({ email: 'existing@example.com', first: 'Same Name', last: '' }),
    bm({ email: '', phone: '', first: 'Same Name', last: '' }),
    bm({}),
  ].join('\n');
  const existing = [{ id: 'c1', full_name: 'Same Name', email: 'existing@example.com', phone: null, notes: 'keep me' }];
  const p = buildCustomerPreview(csv, existing);
  expect(p.format).toBe('bookingmood_contacts');
  const byName = (n: string) => p.rows.filter((r) => r.contact.fullName === n);

  const anna = byName('Anna Lead');
  expect(anna).toHaveLength(1);
  expect(anna[0]).toMatchObject({ action: 'create', mergedCount: 3 });
  expect(anna[0].contact).toMatchObject({ email: mail('a'), phone: '+421905111222', companyName: 'Lead s.r.o.', notes: 'wants August', marketingOptIn: null });

  expect(byName('INTERNAL TEST Static')[0]).toMatchObject({ action: 'skip', reason: 'test', applyAction: 'create', defaultSelected: false });
  expect(byName('Bm Support')[0]).toMatchObject({ action: 'skip', reason: 'test' });

  const petr = byName('Petr Nophone')[0];
  expect(petr.contact).toMatchObject({ email: mail('p'), phone: '', companyName: 'Petr' });
  expect(petr.warnings).toEqual(expect.arrayContaining(['email_from_company', 'phone_placeholder']));

  const same = byName('Same Name');
  expect(same.find((r) => r.contact.email === 'existing@example.com')).toMatchObject({ action: 'update', matchId: 'c1' });
  expect(same.find((r) => r.contact.email === 'existing@example.com')!.fills).not.toContain('notes');
  // Name alone never matches: the contact-less "Same Name" row is a new client, not c1.
  expect(same.find((r) => r.contact.email === '')).toMatchObject({ action: 'create', matchId: null });
  expect(p.rows.find((r) => r.reason === 'empty')).toBeTruthy();
});

test('placeholder guest data never matches or creates a client', async () => {
  const id = await findOrCreateCustomer(db, DEMO_COMPANY_ID, 'Unknown guest', '+421000000000', null);
  expect(id).toBeNull();
});

test('import page: preview, tick a test row back in, apply, re-import only fills gaps', async ({ page }) => {
  const csv = [
    BM_HEADER,
    bm({ email: mail('ui1'), phone: '0905 333 444', first: 'Uma', last: 'Import' }),
    bm({ email: mail('ui1'), phone: '', first: 'Uma', last: 'Import', notes: 'from the e2e' }),
    bm({ email: mail('ui2'), phone: '+421000000000', first: 'Vera', last: 'Lead' }),
    bm({ email: mail('ui3'), first: 'Test', last: 'Person' }),
  ].join('\n');

  await page.goto(`/${LOCALE}/staff/customers`);
  await page.getByTestId('customers-more').locator('summary').click({ timeout: 60_000 }); // Import sits under "⋯" (quick tidy 2026-12-31)
  await page.getByTestId('customers-import').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/customers/import`));
  await page.getByTestId('cimp-file').setInputFiles({ name: 'contacts.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });

  await expect(page.getByTestId('cimp-format')).toHaveAttribute('data-format', 'bookingmood_contacts', { timeout: 60_000 });
  await expect(page.getByTestId('cimp-chip-total')).toHaveAttribute('data-count', '3');
  await expect(page.getByTestId('cimp-chip-create')).toHaveAttribute('data-count', '2');
  await expect(page.getByTestId('cimp-chip-skip')).toHaveAttribute('data-count', '1');
  await expect(page.locator('[data-testid^="cimp-row-"][data-name="Uma Import"]')).toHaveAttribute('data-merged', '2');
  const testRow = page.locator('[data-testid^="cimp-row-"][data-name="Test Person"]');
  await expect(testRow).toHaveAttribute('data-reason', 'test');
  await testRow.locator('input[type="checkbox"]').check();
  await expect(testRow).toHaveAttribute('data-action', 'create');
  await expect(page.getByTestId('cimp-apply')).toHaveText('Apply 3 changes');
  await page.getByTestId('cimp-apply').click();
  await expect(page.getByTestId('cimp-result')).toHaveAttribute('data-created', '3', { timeout: 60_000 });

  const { data: rows } = await db.from('customers')
    .select('full_name, email, phone, notes, source_type, source_contact_id, imported_at, marketing_opt_in, company_id')
    .eq('company_id', DEMO_COMPANY_ID).ilike('email', `e2e-cimp-${RUN}-ui%`).order('email');
  expect(rows).toHaveLength(3);
  expect(rows![0]).toMatchObject({ full_name: 'Uma Import', phone: '+421905333444', notes: 'from the e2e', source_type: 'bookingmood_contacts', marketing_opt_in: null });
  expect(rows![0].imported_at).toBeTruthy();
  expect(rows![1]).toMatchObject({ full_name: 'Vera Lead', phone: null });

  // Staff add a phone to Vera and clear her address; re-importing never overwrites, only fills what is empty.
  await db.from('customers').update({ phone: '+421905999888', address: null }).eq('company_id', DEMO_COMPANY_ID).eq('email', mail('ui2'));
  const again = [BM_HEADER, bm({ email: mail('ui2'), phone: '+421905777666', first: 'Vera', last: 'Changed', address: 'New street 5, Town' })].join('\n');
  await page.goto(`/${LOCALE}/staff/customers/import`);
  await page.getByTestId('cimp-file').setInputFiles({ name: 'again.csv', mimeType: 'text/csv', buffer: Buffer.from(again) });
  await expect(page.getByTestId('cimp-chip-update')).toHaveAttribute('data-count', '1', { timeout: 60_000 });
  await page.getByTestId('cimp-apply').click();
  await expect(page.getByTestId('cimp-result')).toHaveAttribute('data-updated', '1', { timeout: 60_000 });
  const { data: vera } = await db.from('customers').select('full_name, phone, address').eq('company_id', DEMO_COMPANY_ID).eq('email', mail('ui2')).single();
  expect(vera).toMatchObject({ full_name: 'Vera Lead', phone: '+421905999888', address: 'New street 5, Town' });
});

test('imported leads get no offer emails without an explicit opt-in', async ({ page }) => {
  const { data } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).eq('email', mail('ui1')).single();
  const res = await page.request.post('/api/staff/customers/offer', { data: { customerIds: [data!.id], preview: true } });
  expect(res.ok()).toBeTruthy();
  expect(await res.json()).toMatchObject({ recipients: 0, optedOut: 1 });
});

test('the import API takes the company from the session and re-checks rows', async ({ page }) => {
  const res = await page.request.post('/api/staff/customers/import', {
    data: { company_id: '00000000-0000-0000-0000-000000000000', rows: [
      { key: 'ok', contact: { sourceType: 'csv', fullName: '  Api   Lead ', email: mail('API').toUpperCase(), phone: '0905 444 555' } },
      { key: 'bad', contact: { sourceType: 'csv', fullName: 'Bad', email: 'not-an-email' } },
    ] },
  });
  expect(res.ok()).toBeTruthy();
  const json = await res.json();
  expect(json).toMatchObject({ created: 1, errors: 1 });
  const { data } = await db.from('customers').select('company_id, full_name, email, phone, source_type').eq('email', mail('api')).single();
  expect(data).toMatchObject({ company_id: DEMO_COMPANY_ID, full_name: 'Api Lead', email: mail('api'), phone: '+421905444555', source_type: 'csv' });
});
