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

### CI (GitHub Actions)

`.github/workflows/e2e-preview.yml` runs both mobile projects against every successful
Vercel **preview** deployment (`deployment_status` event), so results appear as a check
on the PR. Two runs go side by side, each on its own demo company: Chromium (+ desktop) on
Alpine, WebKit on "Alpine Demo B (e2e)" (`E2E_DEMO_COMPANY=b`, secrets `E2E_STAFF_EMAIL_B` /
`E2E_STAFF_PASSWORD_B`; created once with `supabase/scripts/demo_b_setup.sql`). Runs on the same
company are queued, never overlapped. The required check `e2e-mobile` passes when both pass.
Alpine B is cleaned (its test data deleted) before and after its run instead of the Alpine
snapshot reset.

Repository secrets (Settings → Secrets and variables → Actions → New repository secret):

| Secret | Value |
|---|---|
| `E2E_SUPABASE_URL` | Supabase URL used by **Preview** deployments (Vercel env `NEXT_PUBLIC_SUPABASE_URL`) |
| `E2E_SUPABASE_ANON_KEY` | Matching anon key (`NEXT_PUBLIC_SUPABASE_ANON_KEY`) |
| `E2E_STAFF_EMAIL` | Demo-company staff login |
| `E2E_STAFF_PASSWORD` | Its password |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Only if Vercel Deployment Protection is on for previews: Vercel → Project → Settings → Deployment Protection → Protection Bypass for Automation |

The suite never types the password into the browser (setup signs in from Node and
injects session cookies), and setup/teardown record no traces, so credentials don't
end up in uploaded artifacts. The bypass secret is only ever sent as a header.

### Demo reset (automatic, opt-out)

After the checklist projects finish, the `demo-reset` teardown restores the demo company
from its snapshot (`POST /api/staff/demo/reset`). That removes the run's `E2E-…` bookings
and checklists, and also any other changes made to the demo since its snapshot.

To keep the data for inspection, set `E2E_SKIP_DEMO_RESET=1`:

```
E2E_SKIP_DEMO_RESET=1 npx playwright test --project=checklist-mobile-chromium --project=checklist-mobile-webkit
```

## E-mail on previews (dry run)

Vercel **Preview** deployments set `EMAIL_DRY_RUN=1`: routes that send e-mail (check-in link,
signed contract, widget enquiry/request, request answers) go through `lib/email/send.ts`, which then
logs the e-mail and answers like a successful send (id `dry-run-…`) instead of calling Resend. The
tests still check that the e-mail was attempted and recorded, without using up the Resend quota.
Production has no `EMAIL_DRY_RUN` and sends for real.
