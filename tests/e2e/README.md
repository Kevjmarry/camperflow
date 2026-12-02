# E2E tests

## Checklist save reliability (`checklist-mobile-*` projects)

Runs `flows/checklist-save-reliability.spec.ts` on Pixel 7 (Chromium) and iPhone 13
(WebKit) against the Supabase project in `.env.local`.

**Demo data only.** The suite signs in as a staff user and aborts unless that user
belongs to the Alpine Campers demo company (`fixtures/demo-guard.ts`). It creates one
throwaway booking per project run (`E2E-<timestamp>`, far-future dates) and works only on
that booking's own checklists. All writes go through the test user's RLS-scoped session;
no service-role key is used.

### Setup

Create `.env.e2e.local` in the repo root (gitignored by `.env*`):

```
E2E_STAFF_EMAIL=<staff login in the demo company>
E2E_STAFF_PASSWORD=<password>
```

Install browsers once: `npx playwright install chromium webkit`

### Run

```
npx playwright test --project=checklist-mobile-chromium --project=checklist-mobile-webkit
npx playwright show-report
```

Uses a running dev server on :3000 or starts `npm run dev`.

### Demo reset (automatic, opt-out)

After the checklist projects finish, the `demo-reset` teardown restores the demo company
from its snapshot (`POST /api/staff/demo/reset`). That removes the run's `E2E-…` bookings
and checklists, and also any other changes made to the demo since its snapshot.

To keep the data for inspection, set `E2E_SKIP_DEMO_RESET=1`:

```
E2E_SKIP_DEMO_RESET=1 npx playwright test --project=checklist-mobile-chromium --project=checklist-mobile-webkit
```
