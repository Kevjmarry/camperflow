"use client";

import { useState, useEffect } from "react";
import { appNowMs } from '@/lib/time/appNow'
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { useTheme, type ExtraCatalogItem } from "@/contexts/ThemeContext";
import { loadPricingData } from "@/lib/booking/loadPricing";
import type { PricingData } from "@/lib/booking/pricing";
import RequestCard, { type RequestRow } from "./RequestCard";
import AddonRequestsList from "@/components/staff/AddonRequestsList";
import { useCompanyAddon } from "@/components/staff/useCompanyAddon";
import GuestReportsInbox from "@/components/staff/GuestReportsInbox";
import { findFlaggedClient, type FlaggedClient } from "@/lib/customers/flagMatch";
import AddonLocked from "@/components/staff/billing/AddonLocked";
import StayLinks from "@/components/staff/StayLinks";
import { cleanHoldHours, holdPhrase } from "@/lib/booking/holdTime";
import RequestHoldTime from "@/components/staff/requests/RequestHoldTime";

// Booking system PR 6: the staff inbox for booking requests from the widget.
// Everyone in the company can see requests; admins (or can_manage) confirm or decline them.

type Tab = "pending" | "confirmed" | "declined" | "expired";
const TABS: Tab[] = ["pending", "confirmed", "declined", "expired"];

export default function RequestsPage() {
  const t = useTranslations("staffRequests");
  const tHold = useTranslations("holdTime");
  const params = useParams();
  const locale = (params.locale as string) || "en";
  const router = useRouter();
  const supabase = createClient();
  const { company, loading: themeLoading } = useTheme();
  const onlineBooking = useCompanyAddon("online_booking");

  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("pending");
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [vehicles, setVehicles] = useState<{ id: string; name: string; registration: string | null }[]>([]);
  const [stayVehicles, setStayVehicles] = useState<{ id: string; name: string; registration: string | null }[]>([]);
  const [catalog, setCatalog] = useState<ExtraCatalogItem[]>([]);
  const [currency, setCurrency] = useState("EUR");
  const [holdHours, setHoldHours] = useState(48); // company hold time (215)
  const [pricing, setPricing] = useState<PricingData | null>(null);
  const [flash, setFlash] = useState("");
  // Requests sent through a personal short-stay link (migration 213), by request id.
  const [stays, setStays] = useState<Record<string, { unit_price: number | null }>>({});

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace(`/${locale}/staff/login`); return; }
      const { data: profile } = await supabase.from("staff_profiles").select("role, can_manage").eq("auth_user_id", user.id).maybeSingle();
      if (profile) setIsAdmin(profile.role === "admin" || profile.can_manage === true);
    };
    init();
  }, [supabase, locale, router]);

  const [flagged, setFlagged] = useState<FlaggedClient[]>([]);
  const flagFor = (r: RequestRow) => findFlaggedClient(flagged, r.guest_email, r.guest_phone);
  // Friends & family clients (migration 179): their booking becomes a free stay.
  const [family, setFamily] = useState<FlaggedClient[]>([]);
  const familyFor = (r: RequestRow) => !!findFlaggedClient(family, r.guest_email, r.guest_phone);

  const load = async () => {
    if (!company?.id) return;
    const [reqRes, vehRes, setRes, pricingData, dncRes, famRes, stayRes] = await Promise.all([
      supabase.from("booking_requests").select("*, terms_acceptances(accepted_at, emailed_at, legal_documents(version, locale, title)), rebook_booking:bookings!rebook_booking_id(booking_number), voucher:vouchers!voucher_id(number), pickup_site:company_locations!pickup_location_id(name), return_site:company_locations!return_location_id(name), discount:discounts!discount_id(season_ids)").eq("company_id", company.id).order("created_at", { ascending: false }).limit(300),
      supabase.from("vehicles").select("id, name, registration").eq("company_id", company.id),
      supabase.from("company_settings").select("extras_catalog, booking_currency, request_hold_hours, widget_vehicle_ids").eq("id", company.id).maybeSingle(),
      loadPricingData(supabase, company.id),
      // Kevin #7: clients a manager flagged "don't rent / don't contact" (migration 145).
      supabase.from("customers").select("email, phone, do_not_contact_reason").eq("company_id", company.id).not("do_not_contact_at", "is", null),
      supabase.from("customers").select("email, phone, do_not_contact_reason").eq("company_id", company.id).not("friends_family_at", "is", null),
      supabase.from("stay_offers").select("request_id, unit_price").eq("company_id", company.id).not("request_id", "is", null),
    ]);
    if (reqRes.error) setError(reqRes.error.message);
    setRequests((reqRes.data ?? []) as RequestRow[]);
    setVehicles(vehRes.data ?? []);
    // Audit 2026-12-27: a short-stay link works only for a van the widget lists (its prices and the
    // request check are the widget's); none chosen = every van.
    const listed = ((setRes.data as { widget_vehicle_ids?: string[] | null } | null)?.widget_vehicle_ids ?? []) as string[];
    setStayVehicles(listed.length ? (vehRes.data ?? []).filter((v) => listed.includes(v.id)) : (vehRes.data ?? []));
    setCatalog(((setRes.data?.extras_catalog ?? []) as ExtraCatalogItem[]) || []);
    setCurrency(setRes.data?.booking_currency ?? "EUR");
    setHoldHours(cleanHoldHours((setRes.data as { request_hold_hours?: number } | null)?.request_hold_hours));
    setPricing(pricingData);
    setFlagged((dncRes.data ?? []) as FlaggedClient[]);
    setFamily((famRes.data ?? []) as FlaggedClient[]);
    setStays(Object.fromEntries((stayRes.data ?? []).map((x) => [x.request_id as string, { unit_price: x.unit_price as number | null }])));
    setLoading(false);
  };

  useEffect(() => {
    if (company?.id) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the company changes
  }, [company?.id]);

  const isExpired = (r: RequestRow) => r.status === "expired" || (r.status === "pending" && Date.parse(r.expires_at) <= appNowMs());
  const inTab = (r: RequestRow, tb: Tab) => (tb === "expired" ? isExpired(r) : !isExpired(r) && r.status === tb);
  const counts = Object.fromEntries(TABS.map((tb) => [tb, requests.filter((r) => inTab(r, tb)).length])) as Record<Tab, number>;
  const shown = requests
    .filter((r) => inTab(r, tab))
    .sort((a, b) => (tab === "pending" ? a.expires_at.localeCompare(b.expires_at) : 0));

  const vehicleName = (id: string) => {
    const v = vehicles.find((x) => x.id === id);
    return v ? `${v.name}${v.registration ? ` (${v.registration})` : ""}` : "–";
  };
  const extraName = (id: string) => {
    const c = catalog.find((x) => x.id === id);
    return c ? (c.name_i18n as Record<string, string | undefined> | undefined)?.[locale]?.trim() || c.name_i18n?.en?.trim() || c.name || id : id;
  };

  const helper: React.CSSProperties = { fontSize: "14px", color: "rgb(var(--muted))", margin: "var(--space-2) 0 0", lineHeight: 1.5 };

  if (loading && (themeLoading || company?.id)) {
    return <PageContainer maxWidth="1400px"><p style={{ color: "rgb(var(--muted))" }}>{t("loading")}</p></PageContainer>;
  }

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div className="surface page-surface">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
            <div>
              <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0 }}>{t("title")}</h1>
              <p style={helper}>{t("subtitle", { hold: holdPhrase(tHold, holdHours) })}</p>
              {onlineBooking === false && (
                <div style={{ marginTop: "var(--space-3)" }}><AddonLocked addon="online_booking" feature="requests" testId="requests-addon-off" /></div>
              )}
              {!isAdmin && <p data-testid="requests-readonly" style={{ ...helper, fontStyle: "italic" }}>{t("readOnly")}</p>}
            </div>

            {company?.id && <GuestReportsInbox companyId={company.id} locale={locale} />}

            <div role="tablist" style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
              {TABS.map((tb) => (
                <button key={tb} type="button" role="tab" aria-selected={tab === tb} data-testid={`requests-tab-${tb}`}
                  className={tab === tb ? "btn btn-primary" : "btn btn-secondary"} onClick={() => { setTab(tb); setFlash(""); }}>
                  {t(`tabs.${tb}`)} ({counts[tb]})
                </button>
              ))}
            </div>

            {/* Guest portal PR 3: guests' add-on requests (shown only when there are waiting ones). */}
            {company?.id && <AddonRequestsList companyId={company.id} canDecide={isAdmin} />}

            {flash && <p role="status" data-testid="requests-flash" style={{ margin: 0, color: "rgb(var(--success))" }}>{flash}</p>}
            {error && <p role="alert" style={{ margin: 0, color: "rgb(var(--danger))" }}>{error}</p>}
            {shown.length === 0 && <p data-testid="requests-empty" style={{ margin: 0, color: "rgb(var(--muted))" }}>{t(`empty.${tab}`)}</p>}

            {shown.map((r) => (
              <RequestCard key={`${r.id}-${r.status}`} req={r} locale={locale} isAdmin={isAdmin} vehicleName={vehicleName(r.vehicle_id)}
                extraName={extraName} pricing={pricing} currency={currency} onDone={(text) => { setFlash(text); load(); }}
                flagged={flagFor(r)} family={familyFor(r)} stay={stays[r.id] ?? null} />
            ))}

            {/* Quick tidy (usability audit 2026-12-31): set-up below the requests, not above them. */}
            {company?.id && onlineBooking !== false && (
              <section data-testid="requests-settings" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", borderTop: "1px solid rgb(var(--border))", paddingTop: "var(--space-4)" }}>
                <h2 style={{ fontSize: "16px", fontWeight: 600, margin: 0, color: "rgb(var(--text))" }}>{t("settingsTitle")}</h2>
                {isAdmin && <RequestHoldTime companyId={company.id} hours={holdHours} onSaved={setHoldHours} />}
                {/* Short-stay links (migration 213): one guest, set dates below the minimum stay. */}
                <StayLinks companyId={company.id} isAdmin={isAdmin} vehicles={stayVehicles} pricing={pricing} locale={locale} />
              </section>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
