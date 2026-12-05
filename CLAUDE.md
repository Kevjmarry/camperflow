# CamperFlow — working rules

Standing rules for all work in this repo. They apply to every task unless Kevin says otherwise for that task.

## Rules

1. **Multi-tenant, always.** Every query and write stays scoped by `company_id`, on top of RLS. Never use the service-role key in new code without asking first.
2. **Surgical, minimal changes.** Change only what the task needs. No unrelated refactors, renames or cleanups.
3. **Plan first.** Before editing, show the plan and the list of files to be changed, and wait for approval.
4. **Every change gets e2e tests.** Add Playwright tests that run on both mobile projects (`checklist-mobile-chromium` = Pixel 7, `checklist-mobile-webkit` = iPhone 13). Run them in CI and show the results.
5. **Branches and PRs only.** Work on a new branch and open a PR. Never push to `master`. Open the PR yourself with the GitHub CLI (`C:\Program Files\GitHub CLI\gh.exe`, run from PowerShell; pass the body with `--body-file`) and turn on auto-merge (`gh pr merge <branch> --auto --merge`). The "Protect master" ruleset merges only when `e2e-mobile` is green. Stage files by name; never commit `.claude/settings.local.json`.
6. **Database changes:** a migration in `supabase/migrations/` plus a rollback script in `supabase/rollback/`. Base the rollback on the current live definitions. Show both before anything is applied, and never apply to the hosted DB without approval.
7. **Test data: the two demo companies only**: Alpine (`aa8c5a35-8c06-4dee-8c13-7b3523f549d2`) and its test-only copy "Alpine Demo B (e2e)" (`e2eb0000-0000-4000-8000-00000000000b`, used by the parallel WebKit CI run). Never touch real companies' data. The e2e setup aborts for any other company (`tests/e2e/fixtures/demo-guard.ts`).
8. **One manual task for Kevin at a time.** Explain any step he has to do (dashboard settings, secrets, SQL to run) in plain language: where to click, what to paste, what to expect.
9. **No local dev server or Playwright.** Don't run `npm run dev` or Playwright on Kevin's PC unless he asks; it overloads the machine. Commit and push instead, and let GitHub CI (`.github/workflows/e2e-preview.yml`) run the e2e suite on the Vercel preview. Make sure every new spec is in the `testMatch` of both mobile projects in `playwright.config.ts`; specs for key screens (Operations, Company settings, guest pages, handover) also go in `desktop-chromium`. PRs that change only `.md` files pass the check without running the suite.
10. **Short task reports.** After finishing any task, report in max 5 lines: what was done (1–2 lines), anything that needs Kevin's attention, then "Next:" with 2–3 numbered options, recommended one first. No long explanations unless he asks.

## Roadmap

1. ✅ **Handover-stage unification** (done: PRs #4, #7; migration 082 applied). Checklist types `pickup` and `handover` are the same stage everywhere. New code must use `isHandoverStage` / `HANDOVER_STAGE_TYPES` from `lib/checklists/handoverStage.ts`, never `'handover'` alone.
2. ✅ **Express handover + missed-handover catch-up** (done: PRs #8, #9, #10; no DB changes). Records are kept in `bookings.staff_metadata.handover_catch_up` and `handover_express`.
3. ✅ **Full audit: tenant isolation** (done 2026-12-03: migrations 083–092, PRs #5, #6, #13–#15, #16, #18–#20). Rules for new code:
   - Any new view sets `security_invoker = true`.
   - Any new SECURITY DEFINER function: `REVOKE EXECUTE ... FROM PUBLIC, anon` (and from `authenticated` unless the app calls it), and check the caller's company inside.
   - Guest access needs the booking's secret token: `get_guest_booking(code, token)`, or booking code + email via `get_guest_access_token`. Never look up a guest booking by number alone.
   - anon gets only the columns guest pages need (see 085 `companies`, 091 `company_settings`).
   - Accepted (low risk): anon can read guest checklist templates of every company.
4. **Make the repo private** (on hold). Tried 2026-12-03 and reverted: on the free plan a private repo loses the "Protect master" ruleset (auto-merge then merges without CI) and gets only 2,000 Actions minutes a month. Needs GitHub Pro ($4/month).
5. ✅ **Booking system** (done 2026-12-03: PRs #24–#30, migrations 093–100; add-on split in migration 101). Request-to-book in the widget, pricing (`lib/booking/pricing.ts` is the one calculator for widget and staff), Requests inbox, iCal export. Booking features belong to the `online_booking` add-on and are enforced in the DB functions (`company_has_addon`).
6. **Push notifications**, built together with the booking system. The first one is a missed-handover reminder.
