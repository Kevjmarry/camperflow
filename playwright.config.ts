import { defineConfig, devices } from '@playwright/test';
import fs from 'fs';
import { startSessionRefresh } from './tests/e2e/fixtures/session-refresh';

// Load Supabase URL/anon key (.env.local) and the e2e demo login (.env.e2e.local).
// Both files are gitignored (.env*). Existing process env vars win.
for (const file of ['.env.local', '.env.e2e.local']) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

// Long runs outlast the 1-hour staff login: renew the saved login file mid-run (test workers only).
startSessionRefresh('tests/e2e/.auth/staff.json');

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Start the dev server if one isn't already running on :3000.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: 'npm run dev',
        url: 'http://localhost:3000',
        reuseExistingServer: true,
        timeout: 180_000,
      },
  projects: [
    // Guest tests — no auth needed
    {
      name: 'guest',
      testMatch: '**/flows/guest*.spec.ts',
    },

    // Staff login for the demo company. Aborts unless E2E_STAFF_EMAIL belongs to the
    // demo company (see tests/e2e/fixtures/demo-guard.ts). After every dependent
    // project finishes, 'demo-reset' restores the demo company from its snapshot
    // (opt out with E2E_SKIP_DEMO_RESET=1).
    // Setup/teardown handle credentials, so they never record traces or screenshots
    // (those are uploaded as CI artifacts, which GitHub does not mask).
    {
      name: 'staff-setup',
      testMatch: '**/fixtures/auth.setup.ts',
      teardown: 'demo-reset',
      use: { trace: 'off', screenshot: 'off' },
    },
    {
      name: 'demo-reset',
      testMatch: '**/fixtures/demo-reset.teardown.ts',
      use: { trace: 'off', screenshot: 'off' },
    },

    // Checklist flows on mobile (save reliability, handover stage): Android/Chromium and iPhone/WebKit.
    {
      name: 'checklist-mobile-chromium',
      testMatch: ['**/flows/checklist-save-reliability.spec.ts', '**/flows/handover-stage.spec.ts', '**/flows/ops-tenant-isolation.spec.ts', '**/flows/missed-handover.spec.ts', '**/flows/express-handover.spec.ts', '**/flows/companies-isolation.spec.ts', '**/flows/guest-access-token.spec.ts', '**/flows/guest-code-email-entry.spec.ts', '**/flows/anon-definer-functions.spec.ts', '**/flows/company-settings-isolation.spec.ts', '**/flows/checklist-items-isolation.spec.ts', '**/flows/pricing-rates-seasons.spec.ts', '**/flows/pricing-charges.spec.ts', '**/flows/auto-translate.spec.ts', '**/flows/extras-catalog.spec.ts', '**/flows/booking-extras.spec.ts', '**/flows/extras-stock.spec.ts', '**/flows/equipment-checklist.spec.ts', '**/flows/driver-eligibility.spec.ts', '**/flows/guest-small-wins.spec.ts', '**/flows/addons-access.spec.ts', '**/flows/pricing-calculator.spec.ts', '**/flows/widget-quote.spec.ts', '**/flows/booking-requests.spec.ts', '**/flows/widget-request.spec.ts', '**/flows/staff-requests.spec.ts', '**/flows/ical-export.spec.ts', '**/flows/widget-autoheight.spec.ts', '**/flows/widget-return-tap.spec.ts', '**/flows/online-booking-addon.spec.ts', '**/flows/push-notifications.spec.ts', '**/flows/push-booking-notifications.spec.ts', '**/flows/terms-settings.spec.ts', '**/flows/terms-acceptance.spec.ts', '**/flows/evidence-storage.spec.ts', '**/flows/contract-templates.spec.ts', '**/flows/online-checkin.spec.ts', '**/flows/staff-nav.spec.ts', '**/flows/pickup-return.spec.ts', '**/flows/lawyer-review-pack.spec.ts', '**/flows/ops-tidy.spec.ts', '**/flows/contract-signing.spec.ts', '**/flows/contract-tablet-signing.spec.ts', '**/flows/contract-paper.spec.ts', '**/flows/contract-per-day.spec.ts', '**/flows/staff-client-reuse.spec.ts', '**/flows/widget-embed.spec.ts', '**/flows/guest-slots.spec.ts', '**/flows/staff-profile-lock.spec.ts', '**/flows/id-photo-retention.spec.ts', '**/flows/staff-invite-accept.spec.ts', '**/flows/extras-rules.spec.ts', '**/flows/evidence-package.spec.ts', '**/flows/setup-checklist.spec.ts', '**/flows/your-documents.spec.ts', '**/flows/guest-texts.spec.ts', '**/flows/deposit-return-place.spec.ts', '**/flows/special-arrangement.spec.ts', '**/flows/documents-one-place.spec.ts', '**/flows/helper-tour.spec.ts', '**/flows/calendar-sync-schedule.spec.ts', '**/flows/occupancy-report.spec.ts', '**/flows/starter-items.spec.ts', '**/flows/website-setup.spec.ts', '**/flows/instant-booking-settings.spec.ts', '**/flows/instant-booking-widget.spec.ts', '**/flows/instant-booking-webhook.spec.ts', '**/flows/instant-fallback.spec.ts', '**/flows/offline-checklist.spec.ts', '**/flows/offline-pages.spec.ts', '**/flows/offline-guest.spec.ts', '**/flows/pickup-reminder-email.spec.ts', '**/flows/widget-company.spec.ts', '**/flows/setup-details.spec.ts', '**/flows/setup-imports.spec.ts', '**/flows/push-compliance-flags.spec.ts', '**/flows/guest-push.spec.ts', '**/flows/guest-reports.spec.ts', '**/flows/guest-extras.spec.ts', '**/flows/rebook-discount.spec.ts', '**/flows/guest-vehicle-photos.spec.ts', '**/flows/guest-trip-info.spec.ts', '**/flows/guest-addons.spec.ts', '**/flows/onboarding-tidy.spec.ts', '**/flows/guest-content-tabs.spec.ts', '**/flows/booking-safety.spec.ts', '**/flows/security-audit.spec.ts', '**/flows/security-audit-2.spec.ts', '**/flows/company-form-load.spec.ts', '**/flows/guest-theme-escape.spec.ts', '**/flows/contract-company-fields.spec.ts', '**/flows/function-search-path.spec.ts', '**/flows/pay-in-full.spec.ts', '**/flows/duplicate-indexes.spec.ts', '**/flows/rls-initplan.spec.ts', '**/flows/season-ranges.spec.ts', '**/flows/season-calendar.spec.ts', '**/flows/booking-layout.spec.ts', '**/flows/ops-layout.spec.ts', '**/flows/pricing-layout.spec.ts', '**/flows/company-layout.spec.ts', '**/flows/company-save.spec.ts', '**/flows/customer-profile.spec.ts', '**/flows/vehicle-condition.spec.ts', '**/flows/handover-name.spec.ts', '**/flows/bookings-timeline.spec.ts', '**/flows/client-whatsapp.spec.ts', '**/flows/season-calendar-new.spec.ts', '**/flows/customer-offer.spec.ts', '**/flows/whatsapp-renters.spec.ts', '**/flows/closed-dates.spec.ts', '**/flows/audit-fixes.spec.ts', '**/flows/stale-login.spec.ts', '**/flows/quick-fixes-a.spec.ts', '**/flows/ops-arrange.spec.ts', '**/flows/do-not-contact.spec.ts', '**/flows/demo-clock.spec.ts', '**/flows/demo-reset.spec.ts', '**/flows/demo-tour.spec.ts', '**/flows/full-app-sweep.spec.ts', '**/flows/page-layout-sweep.spec.ts', '**/flows/action-sweep.spec.ts', '**/flows/staff-meta-patch.spec.ts', '**/flows/booking-edit-meta-merge.spec.ts', '**/flows/booking-seats-snap.spec.ts', '**/flows/booking-new-timezone.spec.ts', '**/flows/guest-times-timezone.spec.ts', '**/flows/checklist-layout.spec.ts', '**/flows/push-guest-message.spec.ts', '**/flows/push-contract-balance-checkin.spec.ts', '**/flows/checkin-whatsapp.spec.ts', '**/flows/setup-guide.spec.ts', '**/flows/widget-prefill-events.spec.ts', '**/flows/widget-analytics.spec.ts', '**/flows/booking-closed-warning.spec.ts', '**/flows/checkin-demo-clock.spec.ts', '**/flows/booking-client-link.spec.ts', '**/flows/finance-reports.spec.ts', '**/flows/bookingmood-import.spec.ts', '**/flows/vehicle-lifecycle.spec.ts', '**/flows/customers-import.spec.ts', '**/flows/discounts.spec.ts', '**/flows/booking-discount.spec.ts', '**/flows/widget-form-layout.spec.ts', '**/flows/widget-spec.spec.ts', '**/flows/staff-availability.spec.ts', '**/flows/contacts-cleanup.spec.ts', '**/flows/contract-open-editor.spec.ts', '**/flows/pricing-extras-layout.spec.ts', '**/flows/balance-auto.spec.ts', '**/flows/free-stay-checklist.spec.ts', '**/flows/gift-vouchers.spec.ts', '**/flows/widget-vouchers.spec.ts', '**/flows/voucher-reports.spec.ts', '**/flows/voucher-card.spec.ts', '**/flows/widget-attribution.spec.ts', '**/flows/conversion-export.spec.ts', '**/flows/request-sources.spec.ts', '**/flows/webmaster-link.spec.ts', '**/flows/plan-trial.spec.ts', '**/flows/plan-billing.spec.ts', '**/flows/payment-requests.spec.ts', '**/flows/partial-deposit-refund.spec.ts', '**/flows/pricing-rules.spec.ts', '**/flows/loyalty-cancellation.spec.ts', '**/flows/locations.spec.ts', '**/flows/sites-licence.spec.ts', '**/flows/payments-layout.spec.ts', '**/flows/payments-reminders.spec.ts', '**/flows/stripe-connect-guide.spec.ts', '**/flows/account-lifecycle.spec.ts', '**/flows/launch-readiness.spec.ts', '**/flows/demo-plan-view.spec.ts'],
      dependencies: ['staff-setup'],
      timeout: 120_000,
      use: {
        ...devices['Pixel 7'],
        storageState: 'tests/e2e/.auth/staff.json',
        // The app's service worker (public/sw.js) handles fetches itself, and Playwright
        // can't intercept requests a service worker handles. Block it so page.route() can
        // simulate failed saves (WebKit otherwise lets them through).
        serviceWorkers: 'block',
      },
    },
    {
      name: 'checklist-mobile-webkit',
      testMatch: ['**/flows/checklist-save-reliability.spec.ts', '**/flows/handover-stage.spec.ts', '**/flows/ops-tenant-isolation.spec.ts', '**/flows/missed-handover.spec.ts', '**/flows/express-handover.spec.ts', '**/flows/companies-isolation.spec.ts', '**/flows/guest-access-token.spec.ts', '**/flows/guest-code-email-entry.spec.ts', '**/flows/anon-definer-functions.spec.ts', '**/flows/company-settings-isolation.spec.ts', '**/flows/checklist-items-isolation.spec.ts', '**/flows/pricing-rates-seasons.spec.ts', '**/flows/pricing-charges.spec.ts', '**/flows/auto-translate.spec.ts', '**/flows/extras-catalog.spec.ts', '**/flows/booking-extras.spec.ts', '**/flows/extras-stock.spec.ts', '**/flows/equipment-checklist.spec.ts', '**/flows/driver-eligibility.spec.ts', '**/flows/guest-small-wins.spec.ts', '**/flows/addons-access.spec.ts', '**/flows/pricing-calculator.spec.ts', '**/flows/widget-quote.spec.ts', '**/flows/booking-requests.spec.ts', '**/flows/widget-request.spec.ts', '**/flows/staff-requests.spec.ts', '**/flows/ical-export.spec.ts', '**/flows/widget-autoheight.spec.ts', '**/flows/widget-return-tap.spec.ts', '**/flows/online-booking-addon.spec.ts', '**/flows/push-notifications.spec.ts', '**/flows/push-booking-notifications.spec.ts', '**/flows/terms-settings.spec.ts', '**/flows/terms-acceptance.spec.ts', '**/flows/evidence-storage.spec.ts', '**/flows/contract-templates.spec.ts', '**/flows/online-checkin.spec.ts', '**/flows/staff-nav.spec.ts', '**/flows/pickup-return.spec.ts', '**/flows/lawyer-review-pack.spec.ts', '**/flows/ops-tidy.spec.ts', '**/flows/contract-signing.spec.ts', '**/flows/contract-tablet-signing.spec.ts', '**/flows/contract-paper.spec.ts', '**/flows/contract-per-day.spec.ts', '**/flows/staff-client-reuse.spec.ts', '**/flows/widget-embed.spec.ts', '**/flows/guest-slots.spec.ts', '**/flows/staff-profile-lock.spec.ts', '**/flows/id-photo-retention.spec.ts', '**/flows/staff-invite-accept.spec.ts', '**/flows/extras-rules.spec.ts', '**/flows/evidence-package.spec.ts', '**/flows/setup-checklist.spec.ts', '**/flows/your-documents.spec.ts', '**/flows/guest-texts.spec.ts', '**/flows/deposit-return-place.spec.ts', '**/flows/special-arrangement.spec.ts', '**/flows/documents-one-place.spec.ts', '**/flows/helper-tour.spec.ts', '**/flows/calendar-sync-schedule.spec.ts', '**/flows/occupancy-report.spec.ts', '**/flows/starter-items.spec.ts', '**/flows/website-setup.spec.ts', '**/flows/instant-booking-settings.spec.ts', '**/flows/instant-booking-widget.spec.ts', '**/flows/instant-booking-webhook.spec.ts', '**/flows/instant-fallback.spec.ts', '**/flows/offline-checklist.spec.ts', '**/flows/offline-pages.spec.ts', '**/flows/offline-guest.spec.ts', '**/flows/pickup-reminder-email.spec.ts', '**/flows/widget-company.spec.ts', '**/flows/setup-details.spec.ts', '**/flows/setup-imports.spec.ts', '**/flows/push-compliance-flags.spec.ts', '**/flows/guest-push.spec.ts', '**/flows/guest-reports.spec.ts', '**/flows/guest-extras.spec.ts', '**/flows/rebook-discount.spec.ts', '**/flows/guest-vehicle-photos.spec.ts', '**/flows/guest-trip-info.spec.ts', '**/flows/guest-addons.spec.ts', '**/flows/onboarding-tidy.spec.ts', '**/flows/guest-content-tabs.spec.ts', '**/flows/booking-safety.spec.ts', '**/flows/security-audit.spec.ts', '**/flows/security-audit-2.spec.ts', '**/flows/company-form-load.spec.ts', '**/flows/guest-theme-escape.spec.ts', '**/flows/contract-company-fields.spec.ts', '**/flows/function-search-path.spec.ts', '**/flows/pay-in-full.spec.ts', '**/flows/duplicate-indexes.spec.ts', '**/flows/rls-initplan.spec.ts', '**/flows/season-ranges.spec.ts', '**/flows/season-calendar.spec.ts', '**/flows/booking-layout.spec.ts', '**/flows/ops-layout.spec.ts', '**/flows/pricing-layout.spec.ts', '**/flows/company-layout.spec.ts', '**/flows/company-save.spec.ts', '**/flows/customer-profile.spec.ts', '**/flows/vehicle-condition.spec.ts', '**/flows/handover-name.spec.ts', '**/flows/bookings-timeline.spec.ts', '**/flows/client-whatsapp.spec.ts', '**/flows/season-calendar-new.spec.ts', '**/flows/customer-offer.spec.ts', '**/flows/whatsapp-renters.spec.ts', '**/flows/closed-dates.spec.ts', '**/flows/audit-fixes.spec.ts', '**/flows/stale-login.spec.ts', '**/flows/quick-fixes-a.spec.ts', '**/flows/ops-arrange.spec.ts', '**/flows/do-not-contact.spec.ts', '**/flows/demo-clock.spec.ts', '**/flows/demo-reset.spec.ts', '**/flows/demo-tour.spec.ts', '**/flows/full-app-sweep.spec.ts', '**/flows/page-layout-sweep.spec.ts', '**/flows/action-sweep.spec.ts', '**/flows/staff-meta-patch.spec.ts', '**/flows/booking-edit-meta-merge.spec.ts', '**/flows/booking-seats-snap.spec.ts', '**/flows/booking-new-timezone.spec.ts', '**/flows/guest-times-timezone.spec.ts', '**/flows/checklist-layout.spec.ts', '**/flows/push-guest-message.spec.ts', '**/flows/push-contract-balance-checkin.spec.ts', '**/flows/checkin-whatsapp.spec.ts', '**/flows/setup-guide.spec.ts', '**/flows/widget-prefill-events.spec.ts', '**/flows/widget-analytics.spec.ts', '**/flows/booking-closed-warning.spec.ts', '**/flows/checkin-demo-clock.spec.ts', '**/flows/booking-client-link.spec.ts', '**/flows/finance-reports.spec.ts', '**/flows/bookingmood-import.spec.ts', '**/flows/vehicle-lifecycle.spec.ts', '**/flows/customers-import.spec.ts', '**/flows/discounts.spec.ts', '**/flows/booking-discount.spec.ts', '**/flows/widget-form-layout.spec.ts', '**/flows/widget-spec.spec.ts', '**/flows/staff-availability.spec.ts', '**/flows/contacts-cleanup.spec.ts', '**/flows/contract-open-editor.spec.ts', '**/flows/pricing-extras-layout.spec.ts', '**/flows/balance-auto.spec.ts', '**/flows/free-stay-checklist.spec.ts', '**/flows/gift-vouchers.spec.ts', '**/flows/widget-vouchers.spec.ts', '**/flows/voucher-reports.spec.ts', '**/flows/voucher-card.spec.ts', '**/flows/widget-attribution.spec.ts', '**/flows/conversion-export.spec.ts', '**/flows/request-sources.spec.ts', '**/flows/webmaster-link.spec.ts', '**/flows/plan-trial.spec.ts', '**/flows/plan-billing.spec.ts', '**/flows/payment-requests.spec.ts', '**/flows/partial-deposit-refund.spec.ts', '**/flows/pricing-rules.spec.ts', '**/flows/loyalty-cancellation.spec.ts', '**/flows/locations.spec.ts', '**/flows/sites-licence.spec.ts', '**/flows/payments-layout.spec.ts', '**/flows/payments-reminders.spec.ts', '**/flows/stripe-connect-guide.spec.ts', '**/flows/account-lifecycle.spec.ts', '**/flows/launch-readiness.spec.ts', '**/flows/demo-plan-view.spec.ts'],
      dependencies: ['staff-setup'],
      timeout: 120_000,
      use: {
        ...devices['iPhone 13'],
        storageState: 'tests/e2e/.auth/staff.json',
        // The app's service worker (public/sw.js) handles fetches itself, and Playwright
        // can't intercept requests a service worker handles. Block it so page.route() can
        // simulate failed saves (WebKit otherwise lets them through).
        serviceWorkers: 'block',
      },
    },

    // Key screens on a desktop browser (office use): Operations, Company settings, guest
    // pages and a full handover. Not every spec — keeps CI minutes down (private repo).
    {
      name: 'desktop-chromium',
      testMatch: ['**/flows/handover-stage.spec.ts', '**/flows/page-layout-sweep.spec.ts', '**/flows/booking-seats-snap.spec.ts', '**/flows/booking-new-timezone.spec.ts', '**/flows/guest-times-timezone.spec.ts', '**/flows/checklist-layout.spec.ts', '**/flows/booking-closed-warning.spec.ts', '**/flows/checkin-demo-clock.spec.ts', '**/flows/booking-client-link.spec.ts', '**/flows/finance-reports.spec.ts', '**/flows/bookingmood-import.spec.ts', '**/flows/vehicle-lifecycle.spec.ts', '**/flows/customers-import.spec.ts', '**/flows/discounts.spec.ts', '**/flows/booking-discount.spec.ts', '**/flows/widget-form-layout.spec.ts', '**/flows/widget-spec.spec.ts', '**/flows/staff-availability.spec.ts', '**/flows/contacts-cleanup.spec.ts', '**/flows/contract-open-editor.spec.ts', '**/flows/pricing-extras-layout.spec.ts', '**/flows/balance-auto.spec.ts', '**/flows/free-stay-checklist.spec.ts', '**/flows/gift-vouchers.spec.ts', '**/flows/widget-vouchers.spec.ts', '**/flows/voucher-reports.spec.ts', '**/flows/voucher-card.spec.ts', '**/flows/widget-attribution.spec.ts', '**/flows/conversion-export.spec.ts', '**/flows/request-sources.spec.ts', '**/flows/webmaster-link.spec.ts', '**/flows/plan-trial.spec.ts', '**/flows/plan-billing.spec.ts', '**/flows/payment-requests.spec.ts', '**/flows/partial-deposit-refund.spec.ts', '**/flows/pricing-rules.spec.ts', '**/flows/loyalty-cancellation.spec.ts', '**/flows/locations.spec.ts', '**/flows/sites-licence.spec.ts', '**/flows/payments-layout.spec.ts', '**/flows/payments-reminders.spec.ts', '**/flows/stripe-connect-guide.spec.ts', '**/flows/account-lifecycle.spec.ts', '**/flows/launch-readiness.spec.ts', '**/flows/demo-plan-view.spec.ts', '**/flows/setup-guide.spec.ts', '**/flows/widget-prefill-events.spec.ts', '**/flows/widget-analytics.spec.ts', '**/flows/ops-tenant-isolation.spec.ts', '**/flows/companies-isolation.spec.ts', '**/flows/guest-access-token.spec.ts', '**/flows/guest-code-email-entry.spec.ts', '**/flows/staff-requests.spec.ts', '**/flows/extras-catalog.spec.ts', '**/flows/auto-translate.spec.ts', '**/flows/booking-extras.spec.ts', '**/flows/extras-stock.spec.ts', '**/flows/equipment-checklist.spec.ts', '**/flows/driver-eligibility.spec.ts', '**/flows/guest-small-wins.spec.ts', '**/flows/addons-access.spec.ts', '**/flows/ical-export.spec.ts', '**/flows/widget-autoheight.spec.ts', '**/flows/widget-return-tap.spec.ts', '**/flows/online-booking-addon.spec.ts', '**/flows/push-notifications.spec.ts', '**/flows/push-booking-notifications.spec.ts', '**/flows/terms-settings.spec.ts', '**/flows/terms-acceptance.spec.ts', '**/flows/evidence-storage.spec.ts', '**/flows/contract-templates.spec.ts', '**/flows/online-checkin.spec.ts', '**/flows/staff-nav.spec.ts', '**/flows/pickup-return.spec.ts', '**/flows/lawyer-review-pack.spec.ts', '**/flows/ops-tidy.spec.ts', '**/flows/contract-signing.spec.ts', '**/flows/contract-tablet-signing.spec.ts', '**/flows/contract-paper.spec.ts', '**/flows/contract-per-day.spec.ts', '**/flows/widget-embed.spec.ts', '**/flows/guest-slots.spec.ts', '**/flows/staff-profile-lock.spec.ts', '**/flows/id-photo-retention.spec.ts', '**/flows/extras-rules.spec.ts', '**/flows/evidence-package.spec.ts', '**/flows/setup-checklist.spec.ts', '**/flows/your-documents.spec.ts', '**/flows/guest-texts.spec.ts', '**/flows/deposit-return-place.spec.ts', '**/flows/special-arrangement.spec.ts', '**/flows/documents-one-place.spec.ts', '**/flows/helper-tour.spec.ts', '**/flows/calendar-sync-schedule.spec.ts', '**/flows/occupancy-report.spec.ts', '**/flows/starter-items.spec.ts', '**/flows/website-setup.spec.ts', '**/flows/instant-booking-settings.spec.ts', '**/flows/instant-booking-widget.spec.ts', '**/flows/instant-booking-webhook.spec.ts', '**/flows/instant-fallback.spec.ts', '**/flows/offline-checklist.spec.ts', '**/flows/offline-pages.spec.ts', '**/flows/offline-guest.spec.ts', '**/flows/pickup-reminder-email.spec.ts', '**/flows/widget-company.spec.ts', '**/flows/setup-details.spec.ts', '**/flows/setup-imports.spec.ts', '**/flows/push-compliance-flags.spec.ts', '**/flows/guest-push.spec.ts', '**/flows/guest-reports.spec.ts', '**/flows/guest-extras.spec.ts', '**/flows/rebook-discount.spec.ts', '**/flows/guest-vehicle-photos.spec.ts', '**/flows/guest-trip-info.spec.ts', '**/flows/guest-addons.spec.ts', '**/flows/onboarding-tidy.spec.ts', '**/flows/guest-content-tabs.spec.ts', '**/flows/booking-safety.spec.ts', '**/flows/security-audit.spec.ts', '**/flows/security-audit-2.spec.ts', '**/flows/company-form-load.spec.ts', '**/flows/guest-theme-escape.spec.ts', '**/flows/contract-company-fields.spec.ts', '**/flows/function-search-path.spec.ts', '**/flows/pay-in-full.spec.ts', '**/flows/duplicate-indexes.spec.ts', '**/flows/rls-initplan.spec.ts', '**/flows/season-ranges.spec.ts', '**/flows/season-calendar.spec.ts', '**/flows/booking-layout.spec.ts', '**/flows/ops-layout.spec.ts', '**/flows/pricing-layout.spec.ts', '**/flows/company-layout.spec.ts', '**/flows/company-save.spec.ts', '**/flows/customer-profile.spec.ts', '**/flows/vehicle-condition.spec.ts', '**/flows/handover-name.spec.ts', '**/flows/bookings-timeline.spec.ts', '**/flows/client-whatsapp.spec.ts', '**/flows/season-calendar-new.spec.ts', '**/flows/customer-offer.spec.ts', '**/flows/whatsapp-renters.spec.ts', '**/flows/closed-dates.spec.ts', '**/flows/audit-fixes.spec.ts', '**/flows/stale-login.spec.ts', '**/flows/quick-fixes-a.spec.ts', '**/flows/ops-arrange.spec.ts', '**/flows/do-not-contact.spec.ts', '**/flows/demo-clock.spec.ts', '**/flows/demo-reset.spec.ts', '**/flows/demo-tour.spec.ts'],
      dependencies: ['staff-setup'],
      timeout: 120_000,
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/e2e/.auth/staff.json',
        serviceWorkers: 'block',
      },
    },

    // Staff smoke tests — still skipped inside the spec until enabled.
    // {
    //   name: 'staff',
    //   testMatch: '**/flows/staff*.spec.ts',
    //   dependencies: ['staff-setup'],
    //   use: { storageState: 'tests/e2e/.auth/staff.json' },
    // },
  ],
});
