'use client';

import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { staffBookings } from '@/lib/supabase/staffBookings';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import PageContainer from '@/components/PageContainer';
import { hint } from '@/lib/ui/hint';
import { isHandoverStage } from '@/lib/checklists/handoverStage';

// Vehicle condition (was "Checklists", Kevin 2026-12-07; redesign Kevin #6 2026-12-08): one card per
// vehicle — open problems first, then only the checklists that matter now (started, or due by the
// end of today; future empty ones are hidden), the latest finished check (per booking, with who did
// it), the season checks, and the history per booking (folded) to trace when damage appeared and who
// checked. Vehicles with high-severity problems come first. Every read is scoped to the company.

type Severity = 'low' | 'medium' | 'high';

interface Vehicle { id: string; name: string; plate: string | null }
interface Issue {
  id: string; checklist_instance_id: string; note: string; severity: Severity | null; created_at: string;
  vehicle_id: string | null; booking_number: string | null; href?: string;
}
interface Check {
  id: string; type: string; template_name: string | null; status: 'not_started' | 'in_progress' | 'completed';
  vehicle_id: string | null; booking_id: string | null; booking_number: string | null; customer_name: string | null;
  due_at: string | null; created_at: string; completed_at: string | null; completed_by: string | null;
  return_at: string | null;
}
/** Finished checklists of one booking, for "Latest check" and "History". */
interface BookingGroup { booking_id: string; booking_number: string | null; customer_name: string | null; at: string; checks: Check[] }

// Vehicle checklists (scope 'vehicle', e.g. pre-season / post-season): one per template and vehicle,
// not tied to a booking. Shown as a "Season" block on each card (Kevin 2026-12-08).
interface SeasonCheck {
  key: string; vehicle_id: string; template_id: string; type: string; name: string | null;
  instance_id: string | null; status: 'not_started' | 'in_progress' | 'completed'; completed_at: string | null;
}

const NO_VEHICLE = '__none__';
const SEV_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };
const SEV_COLOR: Record<string, string> = { high: 'var(--error)', medium: 'var(--warning)', low: 'var(--muted)' };
const HISTORY_MAX = 30; // bookings shown in a vehicle's history

export default function VehicleConditionPage() {
  const router = useRouter();
  const params = useParams();
  const locale = params.locale as string;
  const t = useTranslations('staff.checklistsPage');
  const th = useTranslations('hints');

  const [loading, setLoading] = useState(true);
  const [canManage, setCanManage] = useState(false);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [checks, setChecks] = useState<Check[]>([]);
  const [season, setSeason] = useState<SeasonCheck[]>([]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.push(`/${locale}/staff/login`); return; }

      const { data: profile } = await supabase
        .from('staff_profiles')
        .select('company_id, can_manage, role')
        .eq('auth_user_id', user.id)
        .single();
      if (!profile?.company_id) { router.push(`/${locale}/staff/login`); return; }
      const companyId = profile.company_id as string;
      if (cancelled) return;
      setCanManage(profile.can_manage === true || profile.role === 'admin');

      const [vRes, ciRes, flagRes, tplRes, vciRes, viRes] = await Promise.all([
        supabase.from('vehicles').select('id, name, registration_plate, lifecycle_status').eq('company_id', companyId).order('name'),
        supabase.from('checklist_instances')
          .select('id, checklist_type, status, created_at, completed_at, completed_by, booking_id, template:checklist_templates!checklist_instances_template_id_fkey(name, title)')
          .eq('company_id', companyId)
          .in('checklist_type', ['cleaning', 'pickup', 'return', 'guest_prereturn', 'handover', 'mechanical'])
          .not('booking_id', 'is', null),
        supabase.from('issue_flags')
          .select('id, note, severity, created_at, checklist_instance_id')
          .eq('company_id', companyId).eq('status', 'open')
          .order('created_at', { ascending: false }),
        supabase.from('checklist_templates').select('id, name, type')
          .eq('company_id', companyId).eq('scope', 'vehicle').eq('active', true),
        supabase.from('checklist_instances')
          .select('id, template_id, checklist_type, status, completed_at, vehicle_id')
          .eq('company_id', companyId).is('booking_id', null).not('vehicle_id', 'is', null),
        // Open vehicle issues (the ones Operations shows), so both pages agree (demo audit 2026-12-28).
        supabase.from('vehicle_issues')
          .select('id, vehicle_id, title, severity, blocking, created_at, checklist_instance_id, source_checklist_instance_id')
          .eq('company_id', companyId).eq('resolved', false),
      ]);

      type CiRow = { id: string; checklist_type: string; status: string; created_at: string; completed_at: string | null; completed_by: string | null; booking_id: string;
        template: { name: string | null; title: string | null } | { name: string | null; title: string | null }[] | null };
      const ciRows = (ciRes.data ?? []) as CiRow[];
      const flags = (flagRes.data ?? []) as { id: string; note: string | null; severity: Severity | null; created_at: string; checklist_instance_id: string | null }[];

      // Flags can point at checklists outside the list above (e.g. vehicle-only types): fetch those too.
      const known = new Set(ciRows.map((c) => c.id));
      const missing = [...new Set(flags.map((f) => f.checklist_instance_id).filter((id): id is string => !!id && !known.has(id)))];
      const extra = missing.length
        ? ((await supabase.from('checklist_instances').select('id, booking_id, vehicle_id').eq('company_id', companyId).in('id', missing)).data ?? []) as { id: string; booking_id: string | null; vehicle_id: string | null }[]
        : [];
      // Flags on vehicle checklists (no booking) belong to that vehicle.
      const vehicleInstances = (vciRes.data ?? []) as { id: string; template_id: string | null; checklist_type: string; status: string; completed_at: string | null; vehicle_id: string }[];
      const vehicleOf = new Map<string, string>([
        ...vehicleInstances.map((c) => [c.id, c.vehicle_id] as const),
        ...extra.filter((c) => !c.booking_id && c.vehicle_id).map((c) => [c.id, c.vehicle_id!] as const),
      ]);
      const bookingOf = new Map<string, string | null>([...ciRows.map((c) => [c.id, c.booking_id] as const), ...extra.map((c) => [c.id, c.booking_id] as const)]);

      const bookingIds = [...new Set([...bookingOf.values()].filter((b): b is string => !!b))];
      const bookings = new Map<string, { booking_number: string | null; customer_name: string | null; pickup_at: string | null; return_at: string | null; vehicle_id: string | null; status: string | null }>();
      for (let i = 0; i < bookingIds.length; i += 200) {
        const { data } = await staffBookings(supabase)
          .select('id, booking_number, customer_name, pickup_at, return_at, vehicle_id, status')
          .eq('company_id', companyId).in('id', bookingIds.slice(i, i + 200));
        for (const b of data ?? []) bookings.set(b.id as string, b as never);
      }

      // 238: a cancelled booking's checklists are no work for anyone: not listed.
      const checkRows: Check[] = ciRows.filter((c) => bookings.get(c.booking_id)?.status !== 'cancelled').map((c) => {
        const b = bookings.get(c.booking_id);
        const tpl = Array.isArray(c.template) ? c.template[0] : c.template;
        return {
          id: c.id,
          type: c.checklist_type,
          template_name: tpl?.title ?? tpl?.name ?? null,
          status: (c.status === 'pending' ? 'not_started' : c.status) as Check['status'],
          vehicle_id: b?.vehicle_id ?? null,
          booking_number: b?.booking_number ?? null,
          customer_name: b?.customer_name ?? null,
          // Handover is due at pickup; everything else (return, cleaning, …) at return.
          due_at: isHandoverStage(c.checklist_type) ? (b?.pickup_at ?? b?.return_at ?? null) : (b?.return_at ?? b?.pickup_at ?? null),
          created_at: c.created_at,
          booking_id: c.booking_id,
          completed_at: c.completed_at,
          completed_by: c.completed_by,
          return_at: b?.return_at ?? null,
        };
      });
      // Who finished each checklist: completed_by is the staff member's login id.
      const doneBy = [...new Set(checkRows.map((c) => c.completed_by).filter((x): x is string => !!x))];
      const names = new Map<string, string>();
      if (doneBy.length) {
        const { data: staff } = await supabase.from('staff_profiles').select('auth_user_id, name, email')
          .eq('company_id', companyId).in('auth_user_id', doneBy);
        for (const p of (staff ?? []) as { auth_user_id: string | null; name: string | null; email: string | null }[]) {
          if (p.auth_user_id) names.set(p.auth_user_id, p.name || p.email || '');
        }
      }
      for (const c of checkRows) c.completed_by = c.completed_by ? (names.get(c.completed_by) || null) : null;
      const issueRows: Issue[] = flags
        .filter((f) => f.checklist_instance_id && (bookingOf.has(f.checklist_instance_id) || vehicleOf.has(f.checklist_instance_id)))
        .map((f) => {
          const bid = bookingOf.get(f.checklist_instance_id!);
          const b = bid ? bookings.get(bid) : undefined;
          return { id: f.id, checklist_instance_id: f.checklist_instance_id!, note: f.note || t('condition.issue'), severity: f.severity,
            created_at: f.created_at, vehicle_id: b?.vehicle_id ?? vehicleOf.get(f.checklist_instance_id!) ?? null, booking_number: b?.booking_number ?? null };
        });
      const flaggedChecklists = new Set(issueRows.map((i) => i.checklist_instance_id));
      for (const vi of (viRes.data ?? []) as { id: string; vehicle_id: string; title: string | null; severity: string | null; blocking: boolean | null; created_at: string; checklist_instance_id: string | null; source_checklist_instance_id: string | null }[]) {
        const ci = vi.checklist_instance_id ?? vi.source_checklist_instance_id;
        if (ci && flaggedChecklists.has(ci)) continue; // the same problem, already listed from its checklist flag
        issueRows.push({ id: vi.id, checklist_instance_id: ci ?? '', note: vi.title || t('condition.issue'), severity: (['low', 'medium', 'high'].includes(vi.severity ?? '') ? vi.severity as Severity : vi.blocking ? 'high' : null),
          created_at: vi.created_at, vehicle_id: vi.vehicle_id, booking_number: null,
          href: ci ? undefined : `/${locale}/staff/vehicles/${vi.vehicle_id}` });
      }

      // Season block: every active vehicle template for every vehicle, with its checklist if started.
      const templates = (tplRes.data ?? []) as { id: string; name: string | null; type: string }[];
      // Sold / archived vans get no season checklists (their past checklists stay listed).
      const vehicleIds = ((vRes.data ?? []) as { id: string; lifecycle_status?: string | null }[])
        .filter((v) => (v.lifecycle_status ?? 'active') === 'active').map((v) => v.id);
      const seasonRows: SeasonCheck[] = [];
      for (const vid of vehicleIds) {
        for (const tpl of templates) {
          const inst = vehicleInstances.find((c) => c.vehicle_id === vid && c.template_id === tpl.id);
          seasonRows.push({
            key: `${vid}:${tpl.id}`, vehicle_id: vid, template_id: tpl.id, type: tpl.type, name: tpl.name,
            instance_id: inst?.id ?? null,
            status: !inst || inst.status === 'pending' ? 'not_started' : (inst.status as SeasonCheck['status']),
            completed_at: inst?.completed_at ?? null,
          });
        }
      }

      if (cancelled) return;
      setSeason(seasonRows);
      setVehicles(((vRes.data ?? []) as { id: string; name: string | null; registration_plate: string | null }[])
        .map((v) => ({ id: v.id, name: v.name ?? '—', plate: v.registration_plate })));
      setChecks(checkRows);
      setIssues(issueRows);
      // Demo companies run on a frozen date: "due now" follows the company clock.
      const { data: companyNow } = await supabase.rpc('get_company_now', { p_company_id: companyId });
      setNow(companyNow ? Date.parse(companyNow as string) : Date.now());
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [locale, router, t]);

  const cards = useMemo(() => {
    // "Due now": started, or due by the end of the company's today (overdue included).
    const endOfToday = now ? now + 24 * 3_600_000 : 0;
    const ids = [...vehicles.map((v) => v.id)];
    if (issues.some((i) => !i.vehicle_id) || checks.some((c) => !c.vehicle_id && c.status !== 'completed')) ids.push(NO_VEHICLE);
    return ids.map((id) => {
      const vid = id === NO_VEHICLE ? null : id;
      const vIssues = issues.filter((i) => i.vehicle_id === vid)
        .sort((a, b) => (SEV_RANK[b.severity ?? ''] ?? 0) - (SEV_RANK[a.severity ?? ''] ?? 0) || a.created_at.localeCompare(b.created_at));
      const vChecks = checks.filter((c) => c.vehicle_id === vid);
      const open = vChecks.filter((c) => c.status !== 'completed');
      const todo = open.filter((c) => c.status === 'in_progress' || (Date.parse(c.due_at ?? c.created_at) <= endOfToday))
        .sort((a, b) => (a.due_at ?? a.created_at).localeCompare(b.due_at ?? b.created_at));
      const upcoming = open.length - todo.length;
      // Finished checklists grouped per booking, newest booking (by return) first.
      const groups = new Map<string, BookingGroup>();
      for (const c of vChecks.filter((x) => x.status === 'completed' && x.booking_id)) {
        const g = groups.get(c.booking_id!) ?? { booking_id: c.booking_id!, booking_number: c.booking_number, customer_name: c.customer_name, at: c.return_at ?? c.completed_at ?? c.created_at, checks: [] };
        g.checks.push(c);
        groups.set(c.booking_id!, g);
      }
      const history = [...groups.values()]
        .map((g) => ({ ...g, checks: g.checks.sort((a, b) => (a.completed_at ?? '').localeCompare(b.completed_at ?? '')) }))
        .sort((a, b) => b.at.localeCompare(a.at));
      const worst = Math.max(0, ...vIssues.map((i) => SEV_RANK[i.severity ?? ''] ?? 0));
      const v = vehicles.find((x) => x.id === id);
      const vSeason = season.filter((x) => x.vehicle_id === vid)
        .sort((a, b) => a.type.localeCompare(b.type) || (a.name ?? '').localeCompare(b.name ?? ''));
      return { id, name: v?.name ?? t('condition.noVehicle'), plate: v?.plate ?? null, issues: vIssues, todo, upcoming,
        latest: history[0] ?? null, history: history.slice(1, HISTORY_MAX + 1), historyTotal: Math.max(0, history.length - 1), worst, season: vSeason };
    }).sort((a, b) => b.worst - a.worst || b.issues.length - a.issues.length || b.todo.length - a.todo.length || a.name.localeCompare(b.name));
  }, [vehicles, issues, checks, season, now, t]);

  const typeLabel = (c: Check) => {
    const key = `checklistTypes.${c.type}`;
    return t.has(key) ? t(key) : (c.template_name ?? c.type);
  };
  const statusLabel = (s: Check['status']) => t(`status.${s}`);
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString(locale, { day: '2-digit', month: 'short' }) : '—');
  const daysOpen = (iso: string) => Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));
  const checkHref = (id: string) => `/${locale}/staff/checklists/${id}?listScope=all&listStatus=all`;
  const issueHref = (id: string) => `/${locale}/staff/checklists/${id}?from=list&listScope=all&listStatus=all`;

  const totalIssues = issues.length;
  const seasonTodo = season.filter((x) => x.status !== 'completed').length;
  const seasonLabel = (x: SeasonCheck) => {
    const key = `checklistTypes.${x.type}`;
    return t.has(key) ? t(key) : (x.name ?? x.type);
  };
  const vehiclesWithIssues = cards.filter((c) => c.issues.length > 0).length;
  // "To do now" (usability plan, Kevin 2026-12-31): the checklists due now and the open problems of
  // every van in one list first; the per-van cards (season checks, latest, history) fold under "All vans".
  const nowChecks = cards.flatMap((c) => c.todo.map((k) => ({ ...k, van: c.name })))
    .sort((a, b) => (a.status === 'in_progress' ? 0 : 1) - (b.status === 'in_progress' ? 0 : 1) || (a.due_at ?? a.created_at).localeCompare(b.due_at ?? b.created_at));
  const nowIssues = cards.flatMap((c) => c.issues.map((i) => ({ ...i, van: c.name })))
    .sort((a, b) => (SEV_RANK[b.severity ?? ''] ?? 0) - (SEV_RANK[a.severity ?? ''] ?? 0) || a.created_at.localeCompare(b.created_at));
  const nothingNow = nowChecks.length === 0 && nowIssues.length === 0;

  const card: React.CSSProperties = { border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' };
  const small: React.CSSProperties = { fontSize: '13px', color: 'rgb(var(--muted))' };
  const rowLink: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', alignItems: 'baseline', flexWrap: 'wrap', padding: 'var(--space-2) 0', borderTop: '1px solid rgb(var(--border))', textDecoration: 'none', color: 'rgb(var(--text))', fontSize: '14px' };

  if (loading) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface">
          <div style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'rgb(var(--muted))' }}>{t('loading')}</div>
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <div>
                <h1 style={{ fontSize: '28px', fontWeight: 600, color: 'rgb(var(--text))', margin: 0 }}>{t('condition.title')}</h1>
                <p data-testid="condition-summary" data-issues={totalIssues}
                  style={{ margin: 'var(--space-2) 0 0', fontSize: '14px', color: totalIssues ? 'rgb(var(--error))' : 'rgb(var(--success))' }}>
                  {totalIssues ? t('condition.summary', { issues: totalIssues, vehicles: vehiclesWithIssues }) : t('condition.allGood')}
                </p>
                {seasonTodo > 0 && (
                  <p data-testid="condition-season-summary" data-todo={seasonTodo} style={{ margin: 'var(--space-1) 0 0', fontSize: '14px', color: 'rgb(var(--muted))' }}>
                    {t('condition.seasonSummary', { n: seasonTodo })}
                  </p>
                )}
              </div>
              {canManage && (
                <Link href={`/${locale}/staff/checklists/templates`} className="btn btn-secondary" data-testid="condition-templates" {...hint(th('clTemplates'))}>
                  {t('condition.templates')}
                </Link>
              )}
            </div>

            {cards.length > 0 && (
              <section data-testid="condition-todo-now" data-checks={nowChecks.length} data-issues={nowIssues.length} style={card}>
                <h2 style={{ fontSize: '18px', fontWeight: 600, margin: 0 }}>{t('condition.todoNow')}</h2>
                {nothingNow && <p data-testid="condition-todo-now-empty" style={{ ...small, margin: 0, color: 'rgb(var(--success))' }}>{t('condition.todoNowEmpty')}</p>}
                {nowChecks.map((k) => (
                  <Link key={k.id} href={checkHref(k.id)} style={rowLink} data-testid={`condition-now-check-${k.id}`} {...hint(th('clCheckOpen'))}>
                    <span><strong>{k.van}</strong> · {typeLabel(k)}{k.booking_number ? <span style={small}> · {k.booking_number}</span> : null}</span>
                    <span style={small}>{fmt(k.due_at)} · {statusLabel(k.status)}</span>
                  </Link>
                ))}
                {nowIssues.map((i) => (
                  <Link key={i.id} href={i.href ?? issueHref(i.checklist_instance_id)} style={rowLink} data-testid={`condition-now-issue-${i.id}`} {...hint(th('clIssueOpen'))}>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
                      {i.severity && (
                        <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: `rgb(${SEV_COLOR[i.severity]})` }}>{t(`severity.${i.severity}`)}</span>
                      )}
                      <span style={{ overflowWrap: 'anywhere' }}><strong>{i.van}</strong> · {i.note}</span>
                    </span>
                    <span style={small}>{t('condition.openDays', { n: daysOpen(i.created_at) })}</span>
                  </Link>
                ))}
              </section>
            )}

            {cards.length === 0 ? (
              <p style={{ ...small, textAlign: 'center', padding: 'var(--space-8)' }}>{t('condition.noVehicles')}</p>
            ) : (
              <details data-testid="condition-all-vans" open={nothingNow || undefined}>
                <summary data-testid="condition-all-vans-toggle" style={{ cursor: 'pointer', fontWeight: 600, fontSize: '16px', padding: 'var(--space-2) 0', minHeight: 44, display: 'flex', alignItems: 'center' }}>
                  {t('condition.allVans', { n: cards.length })}
                </summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))', gap: 'var(--space-4)', alignItems: 'start' }}>
                {cards.map((c) => (
                  <section key={c.id} data-testid={`condition-vehicle-${c.id}`} data-issues={c.issues.length} data-todo={c.todo.length}
                    style={{ ...card, borderColor: c.worst === 3 ? 'rgb(var(--error) / 0.5)' : 'rgb(var(--border))' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)', alignItems: 'baseline' }}>
                      <div>
                        {c.id === NO_VEHICLE ? <strong>{c.name}</strong> : (
                          <Link href={`/${locale}/staff/vehicles/${c.id}`} {...hint(th('opsVan'))} style={{ fontWeight: 600, color: 'rgb(var(--text))', textDecoration: 'none' }}>{c.name}</Link>
                        )}
                        {c.plate && <span style={{ ...small, marginLeft: 6 }}>{c.plate}</span>}
                      </div>
                      <span style={{ fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap', color: c.issues.length ? 'rgb(var(--error))' : 'rgb(var(--success))' }}>
                        {c.issues.length ? t('condition.problems', { n: c.issues.length }) : t('condition.ok')}
                      </span>
                    </div>

                    {c.issues.length > 0 && (
                      <div data-testid="condition-issues">
                        {c.issues.map((i) => (
                          <Link key={i.id} href={i.href ?? issueHref(i.checklist_instance_id)} style={rowLink} data-testid={`condition-issue-${i.id}`} {...hint(th('clIssueOpen'))}>
                            <span style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
                              {i.severity && (
                                <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: `rgb(${SEV_COLOR[i.severity]})` }}>{t(`severity.${i.severity}`)}</span>
                              )}
                              <span style={{ overflowWrap: 'anywhere' }}>{i.note}</span>
                            </span>
                            <span style={small}>
                              {t('condition.openDays', { n: daysOpen(i.created_at) })}{i.booking_number ? ` · ${i.booking_number}` : ''}
                            </span>
                          </Link>
                        ))}
                      </div>
                    )}

                    {c.todo.length > 0 && (
                      <div data-testid="condition-todo">
                        <div style={{ ...small, fontWeight: 600, marginBottom: 2 }}>{t('condition.dueNow')}</div>
                        {c.todo.map((k) => (
                          <Link key={k.id} href={checkHref(k.id)} style={rowLink} data-testid={`condition-check-${k.id}`} {...hint(th('clCheckOpen'))}>
                            <span>{typeLabel(k)}{k.booking_number ? <span style={small}> · {k.booking_number}</span> : null}</span>
                            <span style={small}>{fmt(k.due_at)} · {statusLabel(k.status)}</span>
                          </Link>
                        ))}
                      </div>
                    )}
                    {c.upcoming > 0 && (
                      <p data-testid="condition-upcoming" data-n={c.upcoming} style={{ ...small, margin: 0 }}>{t('condition.upcomingHidden', { n: c.upcoming })}</p>
                    )}

                    {c.latest && (
                      <div data-testid="condition-latest">
                        <div style={{ ...small, fontWeight: 600, marginBottom: 2 }}>
                          {t('condition.latest')} · {c.latest.booking_number ?? '—'}{c.latest.customer_name ? ` · ${c.latest.customer_name}` : ''}
                        </div>
                        {c.latest.checks.map((k) => (
                          <Link key={k.id} href={checkHref(k.id)} style={rowLink} data-testid={`condition-done-${k.id}`} {...hint(th('clCheckDone'))}>
                            <span>{typeLabel(k)}</span>
                            <span style={small}>{fmt(k.completed_at)}{k.completed_by ? ` · ${t('condition.by', { name: k.completed_by })}` : ''}</span>
                          </Link>
                        ))}
                      </div>
                    )}

                    {c.season.length > 0 && (
                      <div data-testid={`condition-season-${c.id}`}>
                        <div style={{ ...small, fontWeight: 600, marginBottom: 2 }}>{t('condition.season')}</div>
                        {c.season.map((x) => (
                          <Link key={x.key} data-testid={`condition-season-row-${x.key}`} data-status={x.status} {...hint(th('clSeasonRow'))}
                            href={x.instance_id ? checkHref(x.instance_id) : `/${locale}/staff/vehicles/${x.vehicle_id}`} style={rowLink}>
                            <span>{seasonLabel(x)}</span>
                            <span style={{ ...small, color: x.status === 'completed' ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>
                              {x.status === 'completed' ? t('condition.seasonDone', { date: fmt(x.completed_at) }) : statusLabel(x.status)}
                            </span>
                          </Link>
                        ))}
                      </div>
                    )}

                    {c.historyTotal > 0 && (
                      <details data-testid="condition-history">
                        <summary style={{ ...small, cursor: 'pointer' }}>{t('condition.history', { n: c.historyTotal })}</summary>
                        <p style={{ ...small, margin: 'var(--space-1) 0' }}>{t('condition.historyHint')}</p>
                        {c.history.map((g) => (
                          <div key={g.booking_id} data-testid={`condition-history-${g.booking_id}`} style={{ marginTop: 'var(--space-2)' }}>
                            <div style={{ ...small, fontWeight: 600 }}>{g.booking_number ?? '—'}{g.customer_name ? ` · ${g.customer_name}` : ''} · {fmt(g.at)}</div>
                            {g.checks.map((k) => (
                              <Link key={k.id} href={checkHref(k.id)} style={rowLink} {...hint(th('clCheckDone'))}>
                                <span>{typeLabel(k)}</span>
                                <span style={small}>{fmt(k.completed_at)}{k.completed_by ? ` · ${t('condition.by', { name: k.completed_by })}` : ''}</span>
                              </Link>
                            ))}
                          </div>
                        ))}
                      </details>
                    )}

                    {c.issues.length === 0 && c.todo.length === 0 && !c.latest && c.season.length === 0 && (
                      <p style={{ ...small, margin: 0 }}>{t('condition.nothingYet')}</p>
                    )}
                  </section>
                ))}
              </div>
              </details>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
