/**
 * GET /api/cron/account-cleanup  (Vercel cron, nightly)
 *
 * Ending the service (Terms; migration 165):
 *   * cancelled companies: all data deleted 90 days after cancelled_at;
 *   * trial companies that never chose a plan: every active admin is e-mailed 30 days before
 *     12 months after the trial ended; the company is deleted at 12 months, never sooner than
 *     30 days after a warning actually went out.
 * "Delete" = delete_company_data() (every row, one transaction), the company's storage files, and
 * the login accounts of its staff who have no profile in another company. Stripe (customer,
 * invoices) is not touched. Billing-exempt, demo and paying companies are always skipped.
 *
 * DRY-RUN unless ACCOUNT_CLEANUP_ENABLED=1: it then only logs (and records in
 * company_deletion_log with dry_run = true) what it would delete or e-mail.
 *
 * Also (migration 210, approved 2026-12-22): yearly plans that renew in 30 days get a reminder
 * e-mail to every active admin, once per period (Stripe's own renewal e-mail is set to 7 days).
 * Always live (it only sends an e-mail); demo and exempt companies are skipped.
 *
 * Uses the service-role key (approved 2026-12-12 for this job): deleting other companies' storage
 * files and login accounts is only possible with it. Secured by CRON_SECRET, like
 * /api/cron/purge-id-photos. At most MAX_COMPANIES_PER_RUN companies are handled per run.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getTranslations } from 'next-intl/server'
import { createServiceClient } from '@/lib/supabase/server'
import { withCronRun } from '@/lib/cron/recordRun'
import { emailClient } from '@/lib/email/send'
import { cleanupDecision, type CleanupCompany } from '@/lib/accounts/lifecycle'
import { deleteCompanyFiles } from '@/lib/accounts/companyFiles'
import { locales, type Locale } from '@/i18n'
import { renewalReminderDue, type RenewalCompany } from '@/lib/billing/renewal'
import { PAID_ADDONS, forInterval, isPlanKey, monthlyTotal, type PaidAddon } from '@/lib/billing/catalog'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_COMPANIES_PER_RUN = 20
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Service = ReturnType<typeof createServiceClient>
type Row = CleanupCompany & { name: string | null }
type Outcome = { company_id: string; name: string | null; action: string; reason: string; detail?: string }

async function logAction(sb: Service, c: Row, action: 'delete' | 'warn', reason: string, dryRun: boolean) {
  const { error } = await sb.from('company_deletion_log').insert({ company_id: c.id, company_name: c.name, action, reason, dry_run: dryRun })
  if (error) console.error('[account-cleanup] log failed company=%s error=%s', c.id, error.message)
}

/** The warning e-mail to every active admin, in the company's language. True when at least one went out. */
async function sendWarning(sb: Service, c: Row, deleteOn: string, origin: string): Promise<boolean> {
  const [{ data: admins }, { data: settings }] = await Promise.all([
    sb.from('staff_profiles').select('email').eq('company_id', c.id).eq('role', 'admin').eq('active', true),
    sb.from('company_settings').select('default_guest_language').eq('id', c.id).maybeSingle(),
  ])
  const to = [...new Set((admins ?? []).map((a) => String(a.email ?? '').trim()).filter((e) => e.includes('@')))]
  if (!to.length) return false
  const lang = String(settings?.default_guest_language ?? '')
  const locale: Locale = (locales as readonly string[]).includes(lang) ? (lang as Locale) : 'en'
  const t = await getTranslations({ locale, namespace: 'accountDeletionEmail' })
  const date = new Date(deleteOn).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  try {
    const r = await emailClient().emails.send({
      from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to,
      subject: t('subject', { company: c.name ?? 'CamperFlow' }),
      text: [
        t('greeting'), '',
        t('intro', { company: c.name ?? '', date }),
        t('keep', { url: `${origin}/${locale}/staff/settings/billing` }),
        t('export'),
        t('final'), '',
        t('signature'),
      ].join('\n'),
    })
    if (r.error) { console.error('[account-cleanup] warning e-mail failed company=%s', c.id, r.error); return false }
    return true
  } catch (e) {
    console.error('[account-cleanup] warning e-mail failed company=%s', c.id, e)
    return false
  }
}

/** Admins' e-mails and the company's language (as for the deletion warning). */
async function adminsAndLocale(sb: Service, companyId: string): Promise<{ to: string[]; locale: Locale }> {
  const [{ data: admins }, { data: settings }] = await Promise.all([
    sb.from('staff_profiles').select('email').eq('company_id', companyId).eq('role', 'admin').eq('active', true),
    sb.from('company_settings').select('default_guest_language').eq('id', companyId).maybeSingle(),
  ])
  const to = [...new Set((admins ?? []).map((a) => String(a.email ?? '').trim()).filter((e) => e.includes('@')))]
  const lang = String(settings?.default_guest_language ?? '')
  return { to, locale: (locales as readonly string[]).includes(lang) ? (lang as Locale) : 'en' }
}

type RenewalRow = RenewalCompany & { id: string; name: string | null; subscription_plan: string | null }

/** Migration 210: e-mails yearly customers 30 days before their plan renews. */
async function sendRenewalReminders(sb: Service, now: Date, origin: string): Promise<Outcome[]> {
  const { data, error } = await sb.from('companies')
    .select('id, name, billing_exempt, subscription_status, subscription_plan, billing_interval, current_period_end, renewal_reminder_sent_for')
    .eq('billing_exempt', false).eq('subscription_status', 'active').eq('billing_interval', 'year')
  if (error) { console.error('[account-cleanup] renewal load failed', error.message); return [] }
  const out: Outcome[] = []
  for (const c of (data ?? []) as RenewalRow[]) {
    if (!renewalReminderDue(c, now)) continue
    const { to, locale } = await adminsAndLocale(sb, c.id)
    if (!to.length) { out.push({ company_id: c.id, name: c.name, action: 'renewal_no_admin', reason: 'renewal' }); continue }
    const { data: rows } = await sb.from('company_addons').select('addon_key, enabled, trial_ends_at')
      .eq('company_id', c.id).in('addon_key', PAID_ADDONS as unknown as string[])
    const paid = (k: PaidAddon) => (rows ?? []).some((r) => r.addon_key === k && r.enabled && !r.trial_ends_at)
    const plan = isPlanKey(c.subscription_plan) ? c.subscription_plan : null
    const t = await getTranslations({ locale, namespace: 'renewalReminderEmail' })
    const tPlan = await getTranslations({ locale, namespace: 'yourPlan.plans' })
    const date = new Date(c.current_period_end!).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    const amount = plan
      ? new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
        .format(forInterval(monthlyTotal(plan, { online_booking: paid('online_booking'), digital_contracts: paid('digital_contracts') }).total, 'year'))
      : null
    try {
      const r = await emailClient().emails.send({
        from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to,
        subject: t('subject', { company: c.name ?? 'CamperFlow', date }),
        text: [
          t('greeting'), '',
          t('intro', { company: c.name ?? '', date }),
          ...(plan ? [t('plan', { plan: tPlan(plan) })] : []),
          ...(amount ? [t('amount', { amount })] : []),
          '',
          t('change', { url: `${origin}/${locale}/staff/settings/billing` }),
          t('cancel'), '',
          t('signature'),
        ].join('\n'),
      })
      if (r.error) throw r.error
      await sb.from('companies').update({ renewal_reminder_sent_for: c.current_period_end }).eq('id', c.id)
      out.push({ company_id: c.id, name: c.name, action: 'renewal_reminded', reason: 'renewal', detail: c.current_period_end ?? '' })
    } catch (e) {
      console.error('[account-cleanup] renewal e-mail failed company=%s', c.id, e)
      out.push({ company_id: c.id, name: c.name, action: 'renewal_failed', reason: 'renewal' })
    }
  }
  return out
}

/** Rows, files and logins of one company. Throws on any failure (the company is then kept). */
async function deleteCompany(sb: Service, c: Row): Promise<string> {
  const [{ data: staff }, { data: vehicles }] = await Promise.all([
    sb.from('staff_profiles').select('auth_user_id').eq('company_id', c.id),
    sb.from('vehicles').select('id').eq('company_id', c.id),
  ])
  const userIds = [...new Set((staff ?? []).map((s) => s.auth_user_id as string | null).filter((u): u is string => !!u && UUID_RE.test(u)))]
  const vehicleIds = (vehicles ?? []).map((v) => v.id as string)

  // Files first: if the rows step then fails, the company stays and is retried next night.
  const files = await deleteCompanyFiles(sb, c.id, vehicleIds)
  const { data, error } = await sb.rpc('delete_company_data', { p_company_id: c.id })
  if (error) throw new Error(`delete_company_data: ${error.message}`)

  // Login accounts: only people with no profile left in another company.
  let users = 0
  for (const uid of userIds) {
    const { count } = await sb.from('staff_profiles').select('id', { count: 'exact', head: true }).eq('auth_user_id', uid)
    if ((count ?? 0) > 0) continue
    const { error: e } = await sb.auth.admin.deleteUser(uid)
    if (e) console.error('[account-cleanup] login not deleted user=%s company=%s error=%s', uid, c.id, e.message)
    else users++
  }
  const d = data as { bookings?: number; vehicles?: number } | null
  return `files=${files} bookings=${d?.bookings ?? 0} vehicles=${d?.vehicles ?? 0} logins=${users}`
}

async function run(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim()
  const authHeader = (request.headers.get('authorization') ?? '').trim()
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const dryRun = process.env.ACCOUNT_CLEANUP_ENABLED?.trim() !== '1'
  const sb = createServiceClient()
  const now = new Date()
  const origin = request.nextUrl.origin

  // Candidates: not exempt, not paying. Demo companies are filtered again by the rules and the
  // database function.
  const { data: companies, error } = await sb.from('companies')
    .select('id, name, billing_exempt, subscription_status, cancelled_at, trial_ends_at, deletion_warning_sent_at')
    .eq('billing_exempt', false)
    .not('subscription_status', 'in', '(active,trialing,past_due)')
    .order('created_at')
  if (error) {
    console.error('[account-cleanup] load failed', error.message)
    return NextResponse.json({ error: 'load failed' }, { status: 500 })
  }
  const ids = (companies ?? []).map((c) => c.id as string)
  const { data: settings } = ids.length
    ? await sb.from('company_settings').select('id, demo_frozen_date').in('id', ids)
    : { data: [] as { id: string; demo_frozen_date: string | null }[] }
  const demo = new Map((settings ?? []).map((s) => [s.id as string, (s.demo_frozen_date as string | null) ?? null]))

  const outcomes: Outcome[] = []
  let handled = 0
  for (const raw of companies ?? []) {
    const c: Row = { ...(raw as Omit<Row, 'demo_frozen_date'>), demo_frozen_date: demo.get(raw.id as string) ?? null }
    const decision = cleanupDecision(c, now)
    if (decision.action === 'skip') continue
    if (decision.action === 'wait') { outcomes.push({ company_id: c.id, name: c.name, action: 'wait', reason: decision.reason, detail: decision.deleteOn }); continue }
    if (handled >= MAX_COMPANIES_PER_RUN) { outcomes.push({ company_id: c.id, name: c.name, action: 'next_run', reason: decision.reason }); continue }
    handled++

    if (decision.action === 'warn') {
      if (dryRun) {
        await logAction(sb, c, 'warn', decision.reason, true)
        outcomes.push({ company_id: c.id, name: c.name, action: 'would_warn', reason: decision.reason, detail: decision.deleteOn })
        continue
      }
      const sent = await sendWarning(sb, c, decision.deleteOn, origin)
      if (sent) {
        await sb.from('companies').update({ deletion_warning_sent_at: now.toISOString() }).eq('id', c.id)
        await logAction(sb, c, 'warn', decision.reason, false)
      }
      outcomes.push({ company_id: c.id, name: c.name, action: sent ? 'warned' : 'warning_failed', reason: decision.reason, detail: decision.deleteOn })
      continue
    }

    // delete
    if (dryRun) {
      await logAction(sb, c, 'delete', decision.reason, true)
      outcomes.push({ company_id: c.id, name: c.name, action: 'would_delete', reason: decision.reason })
      continue
    }
    try {
      const detail = await deleteCompany(sb, c)
      await logAction(sb, c, 'delete', decision.reason, false)
      outcomes.push({ company_id: c.id, name: c.name, action: 'deleted', reason: decision.reason, detail })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[account-cleanup] delete failed company=%s error=%s', c.id, msg)
      outcomes.push({ company_id: c.id, name: c.name, action: 'delete_failed', reason: decision.reason, detail: msg })
    }
  }

  outcomes.push(...await sendRenewalReminders(sb, now, origin))

  console.log('[account-cleanup] %s checked=%d %j', dryRun ? 'DRY-RUN' : 'LIVE', companies?.length ?? 0, outcomes)
  return NextResponse.json({ dryRun, checked: companies?.length ?? 0, outcomes })
}

export const GET = withCronRun('account-cleanup', run)
