# CamperFlow — working rules

Standing rules for all work in this repo. They apply to every task unless Kevin says otherwise for that task.

## Rules

1. **Multi-tenant, always.** Every query and write stays scoped by `company_id`, on top of RLS. Never use the service-role key in new code without asking first.
2. **Surgical, minimal changes.** Change only what the task needs. No unrelated refactors, renames or cleanups.
3. **Plan first.** Before editing, show the plan and the list of files to be changed, and wait for approval.
4. **Every change gets e2e tests.** Add Playwright tests that run on both mobile projects (`checklist-mobile-chromium` = Pixel 7, `checklist-mobile-webkit` = iPhone 13). Run them in CI and show the results.
5. **Branches and PRs only.** Work on a new branch and open a PR. Never push to `master`.
6. **Database changes:** a migration in `supabase/migrations/` plus a rollback script in `supabase/rollback/`. Base the rollback on the current live definitions. Show both before anything is applied, and never apply to the hosted DB without approval.
7. **Test data: Alpine demo company only** (`aa8c5a35-8c06-4dee-8c13-7b3523f549d2`). Never touch real companies' data. The e2e setup aborts for any other company (`tests/e2e/fixtures/demo-guard.ts`).
8. **One manual task for Kevin at a time.** Explain any step he has to do (dashboard settings, secrets, SQL to run) in plain language: where to click, what to paste, what to expect.
9. **No local dev server or Playwright.** Don't run `npm run dev` or Playwright on Kevin's PC unless he asks; it overloads the machine. Commit and push instead, and let GitHub CI (`.github/workflows/e2e-preview.yml`) run the e2e suite on the Vercel preview. Make sure every new spec is in the `testMatch` of both mobile projects in `playwright.config.ts`.
10. **Short task reports.** After finishing any task, report in max 5 lines: what was done (1–2 lines), anything that needs Kevin's attention, then "Next:" with 2–3 numbered options, recommended one first. No long explanations unless he asks.

## Roadmap

1. ✅ **Handover-stage unification** (done: PRs #4, #7; migration 082 applied). Checklist types `pickup` and `handover` are the same stage everywhere. New code must use `isHandoverStage` / `HANDOVER_STAGE_TYPES` from `lib/checklists/handoverStage.ts`, never `'handover'` alone.
2. ✅ **Express handover + missed-handover catch-up** (done: PRs #8, #9, #10; no DB changes). Records are kept in `bookings.staff_metadata.handover_catch_up` and `handover_express`.
3. **Push notifications.** The first one is a missed-handover reminder.
4. **Full audit.** Start with tenant isolation. Done so far: all public views run with `security_invoker` and anon can't read them (migrations 083, 084; PRs #5, #6). Any new view must set `security_invoker = true`. Next: tables, RLS policies and SECURITY DEFINER functions.
5. **Make the repo private.**
