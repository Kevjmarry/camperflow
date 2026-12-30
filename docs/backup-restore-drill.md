# Backup restore drill

Goal: prove, once a season, that CamperFlow can come back after the database is lost or broken.
The drill restores a backup into a **separate, throwaway Supabase project**. The live project is
never touched. Takes about 30–45 minutes. Kevin does the dashboard steps; Claude reads the results.

## What a Supabase backup covers

| Covered by the daily database backup | NOT covered (needs its own copy) |
|---|---|
| All tables: companies, bookings, payments, checklists, contracts (rows), clients, settings | **Storage files**: van photos, checklist and ID photos, signed contract PDFs, guest report photos, logos, legal documents |
| Database functions, RLS policies, cron schedules | Auth settings and e-mail templates in the dashboard, Vercel env vars, secrets |

Storage buckets in use: `booking-documents`, `checklist-evidence`, `checklist-id-documents`,
`company-documents`, `company-logos`, `extra-photos`, `guest-report-photos`, `legal-documents`,
`offer-images`, `vehicle-photos`.

## Steps (one at a time)

1. **Check what the plan keeps.** Supabase → project → Database → Backups. Note how many daily
   backups are listed and whether Point-in-time recovery is on. No backups listed = the plan has
   none: stop and tell Claude (the fix is a paid plan or a nightly `pg_dump`).
2. **Count rows on live.** SQL Editor on the live project → paste
   `supabase/scripts/backup_drill_counts.sql` → Run → copy the result table into the chat.
3. **Restore into a new project.** Backups page → pick yesterday's backup → "Restore to a new
   project" (name it `camperflow-restore-drill`, same region). Wait until it says ready.
   If the plan only offers "Restore" (in place), **do not click it**: that overwrites live.
   Tell Claude instead.
4. **Count rows on the copy.** SQL Editor on the drill project → same script → copy the result.
   Claude compares: the counts should match yesterday's (today's new bookings will be missing).
5. **Spot-check one booking.** In the drill project's Table editor open `bookings`, find a recent
   booking number from live and check customer, dates and price match.
6. **Delete the drill project.** Project settings → General → Delete project (it costs money
   while it runs and holds real guest data).

## Afterwards

- Write the date, the backup used and the result into this file (log below).
- Storage files: decide separately whether to keep a second copy (e.g. a weekly export of the
  buckets above); the database backup alone brings back every booking but not the photos/PDFs.

## Log

| Date | Backup used | Rows matched | Notes |
|---|---|---|---|
