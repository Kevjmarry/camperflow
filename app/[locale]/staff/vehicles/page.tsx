// app/[locale]/staff/vehicles/page.tsx
"use client";

import { useState, useEffect, useRef } from "react";
import { appNow } from '@/lib/time/appNow'
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { hint } from '@/lib/ui/hint'
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { staffBookings } from "@/lib/supabase/staffBookings";
import { getStatusChipStyle } from "@/lib/statusChip";
import FoundVans from "@/components/staff/vehicles/FoundVans";

interface Vehicle {
  id: string;
  name: string;
  registration_plate: string;
  photo_url: string | null;
  status: 'ready' | 'preparing' | 'on_rent';
  operational_hold: boolean;
  hold_reason: string | null;
  created_at: string;
  updated_at: string;
  blockingReason?: string;
  isExcess?: boolean;
  lifecycle_status?: 'active' | 'sold' | 'archived' | null;
  retired_at?: string | null;
  /** Open cleaning checklist of the van's last returned booking ("Needs cleaning · Start"). */
  cleaningChecklistId?: string;
}

const isActive = (v: Vehicle) => (v.lifecycle_status ?? 'active') === 'active';

export default function VehiclesPage() {
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("staffVehicles");
  const th = useTranslations('hints');
  const supabase = createClient();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [canManage, setCanManage] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showOverLimitBanner, setShowOverLimitBanner] = useState(false);
  // Sold / archived vans live in their own tab; the default tab shows active vans only.
  const [retired, setRetired] = useState<Vehicle[]>([]);
  const [tab, setTab] = useState<'active' | 'retired'>('active');
  const companyIdRef = useRef<string | null>(null);

  useEffect(() => {
    checkUserCapabilities();
  }, []);

  useEffect(() => {
    if (canManage !== null) {
      fetchVehicles();
    }
  }, [canManage]);

  const checkUserCapabilities = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setError(t("errors.notAuthenticated"));
        setLoading(false);
        return;
      }

      const { data: profile } = await supabase
        .from('staff_profiles')
        .select('role, can_manage, company_id')
        .eq('auth_user_id', user.id)
        .maybeSingle();

      companyIdRef.current = profile?.company_id ?? null;
      setCanManage(profile ? (profile.role === 'admin' || profile.can_manage === true) : false);
    } catch (err: any) {
      setError(err.message || t("errors.failedCheckPermissions"));
      setLoading(false);
    }
  };

  const fetchVehicles = async () => {
    try {
      setLoading(true);
      setError("");

      const { data, error } = await supabase
        .from('vehicles')
        .select('*')
        .order('name', { ascending: true });

      if (error) throw error;

      const allVehicles: Vehicle[] = data || [];
      setRetired(allVehicles.filter((v) => !isActive(v)));
      // Everything below (plan limit, readiness signals) is about active vans only.
      const vehicleList: Vehicle[] = allVehicles.filter(isActive);

      // Fetch plan limits from billing API (Stripe-derived source of truth)
      let billingLimit = 0;
      try {
        const billingRes = await fetch('/api/billing/info');
        if (billingRes.ok) {
          const billingData = await billingRes.json();
          billingLimit = billingData.included_vehicles ?? 0;
        }
      } catch {}

      const markExcess = (list: Vehicle[]): Vehicle[] => {
        if (billingLimit === 0) return list;
        const excessCount = Math.max(0, list.length - billingLimit);
        if (excessCount === 0) return list;
        const sorted = [...list].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        const newest = sorted.slice(0, excessCount).map(v => v.id);
        const excessSet = new Set(newest);
        return list.map(v => excessSet.has(v.id) ? { ...v, isExcess: true } : v);
      };

      setShowOverLimitBanner(
        billingLimit > 0 &&
        vehicleList.length > billingLimit
      );

      // Enrich both preparing and ready vehicles with warning signals.
      // on_rent vehicles are skipped — their status is authoritative and
      // there's nothing actionable to surface here.
      const enrichIds = vehicleList.filter(v => v.status === 'preparing' || v.status === 'ready').map(v => v.id);

      // Open problems on every van, also on rent or out of service (Cowork 2027-01-01: a problem shown
      // on Operations had no "Open issue" note here because its van was not preparing or ready).
      const { data: openIssueRows } = vehicleList.length > 0 && companyIdRef.current
        ? await supabase.from('vehicle_issues').select('vehicle_id').eq('company_id', companyIdRef.current).in('vehicle_id', vehicleList.map(v => v.id)).eq('resolved', false)
        : { data: [] as { vehicle_id: string }[] };
      const issueSet = new Set(((openIssueRows || []) as { vehicle_id: string }[]).map((r) => r.vehicle_id));
      const noteIssue = (v: Vehicle): Vehicle => (issueSet.has(v.id) && !v.blockingReason ? { ...v, blockingReason: t("blockingReason.openIssue") } : v);

      if (enrichIds.length === 0) {
        setVehicles(markExcess(vehicleList.map(noteIssue)));
        return;
      }

      // Local date, not UTC: a document expiring today is still valid until local midnight.
      const today = appNow().toLocaleDateString('en-CA');

      // ── Enrichment queries ─────────────────────────────────────────────────
      // Run across all preparing+ready vehicles.
      const [r2, r3] = await Promise.all([
        // 1. Open unresolved vehicle issues: issueSet above (every van).
        // 2. Expired blocking compliance
        supabase
          .from('vehicle_compliance')
          .select('vehicle_id, compliance_types!inner(name, slug, is_system, blocks_readiness)')
          .in('vehicle_id', enrichIds)
          .eq('compliance_types.blocks_readiness', true)
          .lte('expiry_date', today),
        // 3. Next confirmed booking per vehicle (soonest pickup_at).
        // Used to scope the stale-state checklist guard to match the DB function.
        // pickup_at is in the select because a function read can only sort by a column it returns.
        staffBookings(supabase)
          .select('id, vehicle_id, pickup_at')
          .in('vehicle_id', enrichIds)
          .eq('status', 'confirmed')
          .order('pickup_at', { ascending: true }),
      ]);

      // Map vehicle_id → next confirmed booking id (first row per vehicle since ordered).
      const nextBookingByVehicle = new Map<string, string>();
      for (const b of (r3.data || []) as any[]) {
        if (!nextBookingByVehicle.has(b.vehicle_id)) {
          nextBookingByVehicle.set(b.vehicle_id, b.id);
        }
      }
      const nextBookingIds = [...nextBookingByVehicle.values()];

      // 4. Incomplete prep checklists for the next confirmed booking only.
      // Stale-state guard: DB may say 'ready' if a booking was inserted after
      // the last recompute trigger fired (INSERT does not trigger recompute).
      const { data: checklistData } = nextBookingIds.length > 0
        ? await supabase
            .from('checklist_instances')
            .select('vehicle_id')
            .in('booking_id', nextBookingIds)
            .in('checklist_type', ['cleaning', 'mechanical', 'vehicle_readiness', 'pre_season', 'post_season'])
            .neq('status', 'completed')
        : { data: [] as any[] };

      // 5. Open cleaning checklists of returned bookings (usability plan 2026-12-31): a preparing van
      // shows "Needs cleaning · Start" linking straight to it. Booking checklists carry no vehicle_id,
      // so the van comes from the booking; both sides are scoped to the company.
      const cid = companyIdRef.current;
      // 248: the bookings come from staff_bookings (the bookings table is managers only).
      const { data: cleaningData } = cid
        ? await supabase
            .from('checklist_instances')
            .select('id, created_at, booking_id')
            .eq('company_id', cid)
            .eq('checklist_type', 'cleaning')
            .neq('status', 'completed')
            .not('booking_id', 'is', null)
            .order('created_at', { ascending: true })
        : { data: [] as { id: string; booking_id: string }[] };
      const cleaningRows = (cleaningData || []) as { id: string; booking_id: string }[];
      const cleaningBookingIds = [...new Set(cleaningRows.map((r) => r.booking_id))];
      // In batches of 200 ids, so the request stays short however many open checklists there are.
      const vanOfBooking = new Map<string, string | null>();
      for (let i = 0; i < cleaningBookingIds.length; i += 200) {
        const { data: returnedData } = await staffBookings(supabase)
          .select('id, vehicle_id')
          .in('id', cleaningBookingIds.slice(i, i + 200))
          .eq('status', 'completed')
          .in('vehicle_id', enrichIds);
        for (const b of (returnedData || []) as { id: string; vehicle_id: string | null }[]) vanOfBooking.set(b.id, b.vehicle_id);
      }
      const cleaningByVehicle = new Map<string, string>();
      for (const r of cleaningRows) {
        const van = vanOfBooking.get(r.booking_id);
        if (van && !cleaningByVehicle.has(van)) cleaningByVehicle.set(van, r.id);
      }

      const compliance = r2.data || [];
      const checklists = checklistData || [];

      // ── Build enriched list ─────────────────────────────────────────────────
      const complianceNameByVehicle = new Map<string, string>();
      for (const r of compliance as any[]) {
        if (r.vehicle_id && r.compliance_types?.name && !complianceNameByVehicle.has(r.vehicle_id)) {
          complianceNameByVehicle.set(r.vehicle_id, r.compliance_types.name);
        }
      }

      // Vehicle IDs with at least one incomplete prep checklist for a confirmed booking.
      // Used as a stale-state guard when the DB hasn't recomputed yet.
      const openPrepVehicleSet = new Set(
        checklists.map((r: any) => r.vehicle_id).filter(Boolean)
      );

      const withReasons = vehicleList.map(v => {
        if (v.status === 'on_rent') return noteIssue(v);
        const cleaningId = cleaningByVehicle.get(v.id);
        if (cleaningId) v = { ...v, cleaningChecklistId: cleaningId };

        // Stale-state guard: DB says 'ready' but there are incomplete prep checklists
        // for a confirmed booking (can happen when a booking is inserted after the last
        // recompute trigger fired, since INSERT doesn't trigger recompute).
        const effectiveStatus: Vehicle['status'] =
          v.status === 'ready' && openPrepVehicleSet.has(v.id)
            ? 'preparing'
            : v.status;

        let blockingReason = '';
        if (issueSet.has(v.id)) {
          blockingReason = t("blockingReason.openIssue");
        } else {
          const complianceName = complianceNameByVehicle.get(v.id);
          if (complianceName !== undefined) {
            blockingReason = t("blockingReason.expiredComplianceWithName", { name: complianceName });
          } else if (effectiveStatus === 'preparing' && openPrepVehicleSet.has(v.id)) {
            blockingReason = t("blockingReason.checklistIncomplete");
          }
        }

        if (effectiveStatus !== v.status) {
          return { ...v, status: effectiveStatus, ...(blockingReason ? { blockingReason } : {}) };
        }
        return blockingReason ? { ...v, blockingReason } : v;
      });

      setVehicles(markExcess(withReasons));
    } catch (err: any) {
      setError(err.message || t("errors.failedLoadVehicles"));
    } finally {
      setLoading(false);
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'ready': return t("status.ready");
      case 'preparing': return t("status.preparing");
      case 'on_rent': return t("status.onRent");
      case 'blocked': return t("status.outOfService");
      default: return status;
    }
  };

  // The live chip never says Ready for a van that is out of service.
  const liveStatusOf = (v: Vehicle) => (v.operational_hold ? 'blocked' : v.status);
  const retiredLabel = (v: Vehicle) =>
    v.lifecycle_status === 'sold'
      ? (v.retired_at ? t("lifecycle.soldYear", { year: v.retired_at.slice(0, 4) }) : t("lifecycle.sold"))
      : t("lifecycle.archived");
  const shown = tab === 'active' ? vehicles : retired;

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div className="surface page-surface">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
          {/* Header */}
          <div style={{ 
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 'var(--space-4)'
          }}>
            <div>
              <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>
                {t("title")}
              </h1>
              <p style={{ marginTop: 'var(--space-2)', color: 'rgb(var(--muted))' }}>
                {t("subtitle")}
              </p>
            </div>
            {canManage && (
              <Link 
                href={`/${locale}/staff/vehicles/new`}
                className="btn btn-primary"
              >
                {t("actions.addVehicle")}
              </Link>
            )}
          </div>

          {/* Over-limit banner */}
          {showOverLimitBanner && (
            <div style={{
              padding: 'var(--space-3) var(--space-4)',
              background: 'rgb(var(--warning) / 0.1)',
              border: '1px solid rgb(var(--warning) / 0.3)',
              borderRadius: 'var(--radius)',
              color: 'rgb(var(--warning))',
              fontSize: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}>
              {t("overLimitBanner")}{' '}
              <Link {...hint(th('vnUpgradePlan'))} href={`/${locale}/staff/settings/billing`} style={{ color: 'inherit', fontWeight: 600, textDecoration: 'underline' }}>
                {t("overLimitBannerLink")}
              </Link>
            </div>
          )}

          {/* Error State */}
          {error && (
            <div style={{ 
              padding: 'var(--space-4)',
              background: 'rgb(var(--error) / 0.1)',
              border: '1px solid rgb(var(--error) / 0.3)',
              borderRadius: 'var(--radius)',
              color: 'rgb(var(--error))',
              fontSize: '14px'
            }}>
              {error}
            </div>
          )}

          {/* Loading State */}
          {loading && (
            <div style={{ 
              textAlign: 'center',
              padding: 'var(--space-8)',
              color: 'rgb(var(--muted))'
            }}>
              {t("loading")}
            </div>
          )}

          {/* "Set up from your website": vans found on the site or in the documents. */}
          {/* Quick tidy (usability audit 2026-12-31): once the fleet exists it folds into one line. */}
          {!loading && !error && canManage && companyIdRef.current && (vehicles.length === 0 ? (
            <FoundVans companyId={companyIdRef.current} existing={[...vehicles, ...retired].map((v) => v.name)} onAdded={() => { void fetchVehicles(); }} />
          ) : (
            <details data-testid="found-vans-fold">
              <summary {...hint(th('vnFoundFold'))} style={{ cursor: 'pointer', fontSize: '14px', color: 'rgb(var(--brand))', fontWeight: 600 }}>{t("foundFold")}</summary>
              <div style={{ marginTop: 'var(--space-2)' }}>
                <FoundVans companyId={companyIdRef.current} existing={[...vehicles, ...retired].map((v) => v.name)} onAdded={() => { void fetchVehicles(); }} />
              </div>
            </details>
          ))}

          {/* Active / Sold & archived tabs (only once a van has been retired) */}
          {!loading && !error && (retired.length > 0 || tab === 'retired') && (
            <div role="tablist" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {(['active', 'retired'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  data-testid={`vehicles-tab-${k}`}
                  onClick={() => setTab(k)}
                  className={tab === k ? 'btn btn-primary' : 'btn btn-secondary'}
                  style={{ padding: 'var(--space-2) var(--space-4)', fontSize: '14px', minHeight: '40px' }}
                >
                  {k === 'active'
                    ? t("lifecycle.tabActive", { count: vehicles.length })
                    : t("lifecycle.tabRetired", { count: retired.length })}
                </button>
              ))}
            </div>
          )}

          {!loading && !error && tab === 'retired' && retired.length === 0 && (
            <p style={{ color: 'rgb(var(--muted))', margin: 0 }}>{t("lifecycle.noneRetired")}</p>
          )}

          {/* Empty State */}
          {!loading && !error && tab === 'active' && vehicles.length === 0 && (
            <div style={{ 
              textAlign: 'center',
              padding: 'var(--space-8)',
              color: 'rgb(var(--muted))'
            }}>
              <p style={{ marginBottom: 'var(--space-4)' }}>
                {t("empty.noVehicles")}{canManage && t("empty.addFirstVehicle")}
              </p>
              {canManage && (
                <Link 
                  href={`/${locale}/staff/vehicles/new`}
                  className="btn btn-primary"
                >
                  {t("actions.addVehicle")}
                </Link>
              )}
            </div>
          )}

          {/* Vehicles List */}
          {!loading && !error && shown.length > 0 && (
            <div style={{ 
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-3)'
            }}>
              {shown.map((vehicle) => (
                <div
                  key={vehicle.id}
                  data-testid={`vehicle-row-${vehicle.id}`}
                  className="surface"
                  style={{
                    padding: 'var(--space-4)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    flexWrap: 'wrap',
                    // Subtle tint for held vehicles
                    background: vehicle.operational_hold
                      ? 'rgb(var(--error) / 0.03)'
                      : undefined,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flex: 1, minWidth: '200px' }}>
                    {/* Vehicle Photo/Placeholder */}
                    {vehicle.photo_url ? (
                      <img
                        src={vehicle.photo_url}
                        alt={vehicle.name}
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: 'var(--radius)',
                          objectFit: 'cover',
                          flexShrink: 0,
                          opacity: vehicle.operational_hold ? 0.5 : 1,
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: 'var(--radius)',
                          background: 'rgb(var(--muted) / 0.2)',
                          border: '1px solid rgb(var(--border))',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0
                        }}
                      >
                        <svg
                          width="20"
                          height="20"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="rgb(var(--muted))"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                          <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                        </svg>
                      </div>
                    )}
                    
                    {/* Vehicle Details */}
                    <div style={{ flex: 1 }}>
                      <h3 style={{ 
                        fontSize: '16px',
                        fontWeight: 600,
                        color: 'rgb(var(--text))',
                        marginBottom: 'var(--space-1)'
                      }}>
                        {vehicle.name}
                      </h3>
                      <p style={{ 
                        fontSize: '14px',
                        color: 'rgb(var(--muted))'
                      }}>
                        {vehicle.registration_plate || t('plateToFollow')}
                      </p>
                    </div>
                  </div>
                  
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-3)',
                    flexWrap: 'wrap'
                  }}>
                    {/* Sold / archived: one badge instead of the live status */}
                    {!isActive(vehicle) && (
                      <span data-testid={`vehicle-lifecycle-badge-${vehicle.id}`} style={getStatusChipStyle('draft')}>
                        {retiredLabel(vehicle)}
                      </span>
                    )}

                    {/* Operational hold badge — shown prominently, before status chip */}
                    {isActive(vehicle) && vehicle.operational_hold && (
                      <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '4px 10px',
                        borderRadius: 'var(--radius)',
                        background: 'rgb(var(--error) / 0.12)',
                        border: '1px solid rgb(var(--error) / 0.35)',
                        color: 'rgb(var(--error))',
                        fontSize: '12px',
                        fontWeight: 700,
                        letterSpacing: '0.02em',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: 'min(280px, calc(100vw - 80px))',
                      }}>
                        {/* Stop-sign icon */}
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/>
                          <line x1="12" y1="8" x2="12" y2="12"/>
                          <line x1="12" y1="16" x2="12.01" y2="16"/>
                        </svg>
                        {vehicle.hold_reason
                          ? t("holdStatus.outOfServiceWithReason", { reason: vehicle.hold_reason })
                          : t("holdStatus.outOfService")}
                      </span>
                    )}

                    {isActive(vehicle) && (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                      <span style={{ fontSize: '10px', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'rgb(var(--muted))' }}>
                        {t("status.liveLabel")}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        {vehicle.blockingReason && !vehicle.operational_hold && (
                          <span style={{
                            fontSize: '13px',
                            color: 'rgb(var(--warning, var(--muted)))',
                            fontStyle: 'italic'
                          }}>
                            {vehicle.blockingReason}
                          </span>
                        )}
                        {liveStatusOf(vehicle) === 'preparing' && vehicle.cleaningChecklistId ? (
                          <Link {...hint(th('vnNeedsCleaning'))} href={`/${locale}/staff/checklists/${vehicle.cleaningChecklistId}`}
                            data-testid={`vehicle-needs-cleaning-${vehicle.id}`} data-status="preparing"
                            style={{ ...getStatusChipStyle('preparing'), textDecoration: 'none', minHeight: 32, display: 'inline-flex', alignItems: 'center' }}>
                            {t("status.needsCleaningStart")}
                          </Link>
                        ) : (
                        <span data-testid={`vehicle-live-status-${vehicle.id}`} data-status={liveStatusOf(vehicle)} style={getStatusChipStyle(liveStatusOf(vehicle))}>
                          {getStatusLabel(liveStatusOf(vehicle))}
                        </span>
                        )}
                      </div>
                    </div>
                    )}

                    {vehicle.isExcess && (
                      <Link {...hint(th('vnUpgradePlan'))} href={`/${locale}/staff/settings/billing`} style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '2px 8px',
                        borderRadius: 9999,
                        background: 'rgb(var(--warning) / 0.12)',
                        border: '1px solid rgb(var(--warning) / 0.35)',
                        color: 'rgb(var(--warning))',
                        fontSize: '11px',
                        fontWeight: 600,
                        textDecoration: 'none',
                        whiteSpace: 'nowrap',
                      }}>
                        {t("overLimitChip")}
                      </Link>
                    )}

                    <Link
                      href={`/${locale}/staff/vehicles/${vehicle.id}`} {...hint(th('opsVan'))}
                      className="btn btn-secondary"
                      style={{
                        padding: 'var(--space-2) var(--space-4)',
                        fontSize: '14px',
                        minHeight: '36px'
                      }}
                    >
                      {t("buttons.view")}
                    </Link>
                    {canManage && (
                      <Link
                        href={`/${locale}/staff/vehicles/${vehicle.id}/edit`} {...hint(th('vnEdit'))}
                        className="btn btn-secondary"
                        style={{
                          padding: 'var(--space-2) var(--space-4)',
                          fontSize: '14px',
                          minHeight: '36px'
                        }}
                      >
                        {t("buttons.edit")}
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </div>
    </PageContainer>
  );
}