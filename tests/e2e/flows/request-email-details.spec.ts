import { test, expect } from '@playwright/test';
import { companyRequestEmail, emailDate, termsFileName } from '../../../lib/booking/requestEmails';

// EpicVans test booking (2026-12-22): the staff email names the travellers, the package, its parts
// and the extras; trip dates read the local way; the T&C attachment has a clear name.
// No data is written: pure functions, then the signed-in guest-message preview.

test('dates the local way; the T&C file named after the company and the terms', () => {
  expect(emailDate('2027-03-01', 'sk')).toBe('1. 3. 2027');
  expect(emailDate('2027-03-01', 'cs')).toBe('1. 3. 2027');
  expect(emailDate('2027-03-01', 'en')).toBe('1 March 2027');
  expect(emailDate('2027-03-14', 'de')).toBe('14. März 2027');
  expect(termsFileName('Epic Vans', 'Zmluvné podmienky', '2026-12-20.1')).toBe('Epic Vans – Zmluvné podmienky – 2026-12-20.1.pdf');
  expect(termsFileName('A/B: Vans', 'Terms', 'v1')).toBe('AB Vans – Terms – v1.pdf');
});

test('staff email: travellers, package with its parts, extras and prices', () => {
  const m = companyRequestEmail({
    companyName: 'Epic Vans', vehicleName: 'Fiat Ducato 250', pickupDate: '2027-03-01', returnDate: '2027-03-14',
    guestName: 'TEST Cowork', guestEmail: 'guest@example.com', estimatedTotal: 1829, currency: 'EUR', locale: 'sk', source: 'widget',
    adults: 2, children: 1,
    items: [
      { kind: 'package', name: 'VIP', amount: 150 },
      { kind: 'part', name: 'Projektor', amount: null },
      { kind: 'part', name: 'Starlink', amount: 20 },
      { kind: 'extra', name: 'Bike rack', quantity: 2, amount: 40 },
    ],
  });
  expect(m.text).toContain('Pickup:   1 March 2027');
  expect(m.text).toContain('Return:   14 March 2027');
  expect(m.text).toContain('Guests:   2 adults, 1 child');
  expect(m.text).toMatch(/Package:  VIP – €150/);
  expect(m.text).toContain('+ Projektor (included)');
  expect(m.text).toMatch(/\+ Starlink – €20/);
  expect(m.text).toMatch(/Extra:    Bike rack ×2 – €40/);
  // Nothing chosen: no empty lines for it.
  const bare = companyRequestEmail({ companyName: 'X', vehicleName: 'V', pickupDate: '2027-03-01', returnDate: '2027-03-02', guestName: 'G', guestEmail: 'g@example.com', locale: 'en', source: 'widget' });
  expect(bare.text).not.toContain('Guests:');
  expect(bare.text).not.toContain('Package:');
});

test('guest email: Slovak dates read 1. 3. 2027, not 2027-03-01', async ({ page }) => {
  const res = await page.request.get('/api/staff/guest-messages/preview?key=request_received&locale=sk');
  expect(res.status()).toBe(200);
  const { text } = (await res.json()) as { text: string };
  expect(text).toMatch(/\d{1,2}\. \d{1,2}\. \d{4}/);
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  const en = (await (await page.request.get('/api/staff/guest-messages/preview?key=request_declined&locale=en')).json()) as { text: string };
  expect(en.text).toMatch(/\d{1,2} [A-Z][a-z]+ \d{4}/);
});
