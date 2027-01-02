import { createClient } from "@/lib/supabase/server";
import { appNow, appNowMs } from '@/lib/time/appNow'
import { redirect } from "next/navigation";
import Link from "next/link";
import PageContainer from "@/components/PageContainer";
import BackLink from "@/components/staff/BackLink";
import { getTranslations } from "next-intl/server";
import { hint } from '@/lib/ui/hint'
import { whatsappLink } from "@/lib/customers/whatsapp";
import ConfirmSubmitButton from "@/components/staff/customers/ConfirmSubmitButton";
import WhatsAppLink from "@/components/WhatsAppLink";
import { isPlaceholderName, isPlaceholderPhone } from "@/lib/customers/placeholders";
import MergeDeleteClient from "@/components/staff/customers/MergeDeleteClient";
import { splitName } from "@/lib/customers/names";

export const dynamic = "force-dynamic";

// Client profile (migration 142): contact + staff notes + review link, details from the latest
// renter form, trips, guest feedback and the returning-guest discount. Every read is scoped to
// the staff member's company on top of RLS.

interface Customer {
  id: string;
  full_name: string | null;
  first_name?: string | null; // 216
  last_name?: string | null;
  email: string | null;
  phone: string | null;
  marketing_opt_out_at?: string | null;
  do_not_contact_at?: string | null;
  do_not_contact_reason?: string | null;
  /** Friends & family: their bookings are free stays (179). */
  friends_family_at?: string | null;
  created_at: string | null;
  google_review_url: string | null;
  staff_notes: string | null;
}

interface Booking {
  id: string;
  booking_number: string | null;
  status: string | null;
  pickup_at: string | null;
  return_at: string | null;
  review_request_whatsapp_sent: boolean | null;
  vehicle_id: string | null;
}

interface Renter {
  booking_id: string;
  renter_type: string | null;
  street: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
  date_of_birth: string | null;
  id_document_number: string | null;
  company_name: string | null;
  company_ico: string | null;
  company_dic: string | null;
}

interface Driver { booking_id: string; position: number; full_name: string; licence_number: string | null }
interface Feedback { id: string; booking_code: string; message: string; created_at: string }
interface RebookUse { id: string; rebook_booking_id: string; status: string; expires_at: string | null; created_at: string }

type DiscountState = "off" | "none" | "active" | "used" | "expired";

function formatDate(value: string | null, locale: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString(locale, { day: "2-digit", month: "short", year: "numeric" });
}

// Server-rendered once per request, so reading the clock here is fine.
const currentTime = () => appNowMs();

const addMonths = (iso: string, months: number) => {
  const d = new Date(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
};

const card: React.CSSProperties = {
  border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-4)",
  display: "flex", flexDirection: "column", gap: "var(--space-3)",
};
const h2: React.CSSProperties = { fontSize: "16px", fontWeight: 600, color: "rgb(var(--text))", margin: 0 };
const muted: React.CSSProperties = { color: "rgb(var(--muted))", fontSize: "13px" };
const label: React.CSSProperties = { fontSize: "12px", color: "rgb(var(--muted))", display: "block", marginBottom: "2px" };

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ saved?: string; error?: string; merged?: string }>;
}) {
  const { locale, id } = await params;
  const { saved, error: saveError, merged } = await searchParams;
  const t = await getTranslations({ locale, namespace: "staffCustomerDetail" });
  const th = await getTranslations({ locale, namespace: 'hints' });

  const statusLabels: Record<string, string> = {
    pending: t("status.pending"),
    confirmed: t("status.confirmed"),
    blocked: t("status.blocked"),
    on_rent: t("status.on_rent"),
    completed: t("status.completed"),
    cancelled: t("status.cancelled"),
  };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/${locale}/staff/login`);

  const { data: profile } = await supabase
    .from("staff_profiles")
    .select("company_id")
    .eq("auth_user_id", user!.id)
    .maybeSingle();
  const companyId = profile?.company_id as string | undefined;

  // Fetch customer — must belong to this company (security)
  let customer: Customer | null = null;
  if (companyId) {
    const { data } = await supabase
      .from("customers")
      .select("id, full_name, first_name, last_name, email, phone, created_at, google_review_url, staff_notes, marketing_opt_out_at, do_not_contact_at, do_not_contact_reason, friends_family_at")
      .eq("id", id)
      .eq("company_id", companyId)
      .maybeSingle();
    customer = (data as Customer | null) ?? null;
  }

  if (!customer || !companyId) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <p style={{ color: "rgb(var(--muted))" }}>{t("notFound")}</p>
            <Link href={`/${locale}/staff/customers`} className="btn btn-secondary" style={{ alignSelf: "flex-start" }}>
              {t("backToCustomers")}
            </Link>
          </div>
        </div>
      </PageContainer>
    );
  }

  async function saveContactInfo(fd: FormData) {
    "use server";
    // 216: first name + surname; the database rebuilds the one-field name from them.
    const firstName = (fd.get("first_name") as string | null)?.trim() || null;
    const lastName = (fd.get("last_name") as string | null)?.trim() || null;
    const email = (fd.get("email") as string | null)?.trim() || null;
    const phone = (fd.get("phone") as string | null)?.trim() || null;
    const reviewUrl = (fd.get("google_review_url") as string | null)?.trim() || null;
    const notes = (fd.get("staff_notes") as string | null)?.trim() || null;

    if (reviewUrl && (!/^https:\/\/\S+$/.test(reviewUrl) || reviewUrl.length > 500)) {
      redirect(`/${locale}/staff/customers/${id}?error=review`);
    }
    if (notes && notes.length > 2000) redirect(`/${locale}/staff/customers/${id}?error=1`);
    if ((firstName && firstName.length > 200) || (lastName && lastName.length > 200)) redirect(`/${locale}/staff/customers/${id}?error=1`);

    const supa = await createClient();
    const { data: { user } } = await supa.auth.getUser();
    if (!user) redirect(`/${locale}/staff/login`);

    const { data: prof } = await supa
      .from("staff_profiles")
      .select("company_id")
      .eq("auth_user_id", user.id)
      .maybeSingle();

    if (!prof?.company_id) redirect(`/${locale}/staff/customers/${id}?error=1`);

    const { error: custErr } = await supa
      .from("customers")
      .update({ ...(firstName || lastName ? { first_name: firstName, last_name: lastName } : {}), email, phone, google_review_url: reviewUrl, staff_notes: notes })
      .eq("id", id)
      .eq("company_id", prof.company_id);

    if (custErr) redirect(`/${locale}/staff/customers/${id}?error=1`);
    const fullName = firstName || lastName ? [firstName, lastName].filter(Boolean).join(" ") : null;

    await supa
      .from("bookings")
      .update({ ...(fullName ? { customer_name: fullName } : {}), customer_email: email, customer_phone: phone ?? "" }) // fullName: as the database rebuilt it
      .eq("customer_id", id)
      .eq("company_id", prof.company_id)
      .neq("status", "completed");

    redirect(`/${locale}/staff/customers/${id}?saved=1`);
  }

  // Kevin #7 (migration 145): managers flag a client "don't rent / don't contact" with a staff-only
  // reason, or clear it. The database refuses the change for non-managers.
  async function setDoNotContact(fd: FormData) {
    "use server";
    const clear = fd.get("clear") === "1";
    const reason = ((fd.get("reason") as string | null) ?? "").trim().slice(0, 500) || null;
    const supa = await createClient();
    const { data: { user } } = await supa.auth.getUser();
    if (!user) redirect(`/${locale}/staff/login`);
    const { data: prof } = await supa.from("staff_profiles").select("company_id").eq("auth_user_id", user.id).maybeSingle();
    if (!prof?.company_id) redirect(`/${locale}/staff/customers/${id}?error=1`);
    const { error: flagErr } = await supa.from("customers")
      .update(clear ? { do_not_contact_at: null, do_not_contact_reason: null } : { do_not_contact_at: new Date().toISOString(), do_not_contact_reason: reason })
      .eq("id", id).eq("company_id", prof.company_id);
    redirect(`/${locale}/staff/customers/${id}${flagErr ? "?error=1" : "?saved=1"}`);
  }

  // Friends & family (migration 179, managers): their bookings are free stays. Switching it on can
  // also make their upcoming bookings free; the database refuses the change for non-managers.
  async function setFamily(fd: FormData) {
    "use server";
    const on = fd.get("on") === "1";
    const applyUpcoming = fd.get("apply_upcoming") === "1";
    const supa = await createClient();
    const { data: { user } } = await supa.auth.getUser();
    if (!user) redirect(`/${locale}/staff/login`);
    const { data: prof } = await supa.from("staff_profiles").select("company_id").eq("auth_user_id", user.id).maybeSingle();
    if (!prof?.company_id) redirect(`/${locale}/staff/customers/${id}?error=1`);
    const { error: famErr } = await supa.from("customers")
      .update({ friends_family_at: on ? new Date().toISOString() : null })
      .eq("id", id).eq("company_id", prof.company_id);
    if (!famErr && on && applyUpcoming) {
      await supa.from("bookings").update({ free_stay: true })
        .eq("customer_id", id).eq("company_id", prof.company_id)
        .in("status", ["draft", "confirmed"]).gte("pickup_at", appNow().toISOString());
    }
    redirect(`/${locale}/staff/customers/${id}${famErr ? "?error=1" : "?saved=1"}`);
  }

  // Managers can delete guest feedback (migration 144: RLS allows it for admin / can_manage only).
  async function deleteFeedback(fd: FormData) {
    "use server";
    const feedbackId = (fd.get("feedback_id") as string | null) ?? "";
    const supa = await createClient();
    const { data: { user } } = await supa.auth.getUser();
    if (!user) redirect(`/${locale}/staff/login`);
    const { data: prof } = await supa.from("staff_profiles").select("company_id").eq("auth_user_id", user.id).maybeSingle();
    if (!prof?.company_id || !/^[0-9a-f-]{36}$/i.test(feedbackId)) redirect(`/${locale}/staff/customers/${id}?error=1`);
    const { error: delErr } = await supa.from("guest_feedback").delete().eq("id", feedbackId).eq("company_id", prof.company_id);
    redirect(`/${locale}/staff/customers/${id}${delErr ? "?error=1" : ""}`);
  }

  // ── Everything else about the client, in parallel ─────────────────────────
  const { data: bookingsData } = await supabase
    .from("bookings")
    .select("id, booking_number, status, pickup_at, return_at, review_request_whatsapp_sent, vehicle_id")
    .eq("customer_id", customer.id)
    .eq("company_id", companyId)
    .order("pickup_at", { ascending: false });
  const bookings: Booking[] = (bookingsData as Booking[] | null) ?? [];
  const bookingIds = bookings.map((b) => b.id);
  const codes = bookings.map((b) => b.booking_number).filter((c): c is string => !!c);

  const none = { data: [] as never[] };
  const vehicleIds = [...new Set(bookings.map((b) => b.vehicle_id).filter((v): v is string => !!v))];
  const [rentersRes, driversRes, feedbackRes, usesRes, settingsRes, vehiclesRes, manageRes] = await Promise.all([
    bookingIds.length
      ? supabase.from("booking_renters")
          .select("booking_id, renter_type, street, postal_code, city, country, date_of_birth, id_document_number, company_name, company_ico, company_dic")
          .eq("company_id", companyId).in("booking_id", bookingIds)
      : none,
    bookingIds.length
      ? supabase.from("booking_drivers").select("booking_id, position, full_name, licence_number")
          .eq("company_id", companyId).in("booking_id", bookingIds).order("position")
      : none,
    codes.length
      ? supabase.from("guest_feedback").select("id, booking_code, message, created_at")
          .eq("company_id", companyId).in("booking_code", codes).order("created_at", { ascending: false })
      : none,
    bookingIds.length
      ? supabase.from("booking_requests").select("id, rebook_booking_id, status, expires_at, created_at")
          .eq("company_id", companyId).in("rebook_booking_id", bookingIds)
      : none,
    supabase.from("company_settings").select("name, rebook_discount_enabled, rebook_discount_percent, rebook_discount_months")
      .eq("id", companyId).maybeSingle(),
    vehicleIds.length
      ? supabase.from("vehicles").select("id, name").eq("company_id", companyId).in("id", vehicleIds)
      : none,
    supabase.rpc("current_staff_can_manage"),
  ]);
  const canManage = manageRes.data === true;
  const vehicleName: Record<string, string> = Object.fromEntries(
    ((vehiclesRes.data as { id: string; name: string | null }[] | null) ?? []).map((v) => [v.id, v.name ?? ""]));

  const renters = (rentersRes.data as Renter[] | null) ?? [];
  const drivers = (driversRes.data as Driver[] | null) ?? [];
  const feedback = (feedbackRes.data as Feedback[] | null) ?? [];
  const uses = (usesRes.data as RebookUse[] | null) ?? [];
  const settings = settingsRes.data as { name?: string | null; rebook_discount_enabled: boolean | null; rebook_discount_percent: number | null; rebook_discount_months: number | null } | null;

  // Latest booking (by pickup, bookings are sorted newest first) that has a renter form.
  const renter = bookings.map((b) => renters.find((r) => r.booking_id === b.id)).find(Boolean) ?? null;
  const renterBooking = renter ? bookings.find((b) => b.id === renter.booking_id) ?? null : null;
  const renterDrivers = renter ? drivers.filter((d) => d.booking_id === renter.booking_id) : [];

  // Trips
  const trips = bookings.filter((b) => b.status !== "cancelled" && b.status !== "blocked");
  const now = currentTime();
  const pastTrips = trips.filter((b) => b.pickup_at && Date.parse(b.pickup_at) <= now);
  const nextTrip = [...trips].reverse().find((b) => b.pickup_at && Date.parse(b.pickup_at) > now) ?? null;
  const firstTrip = pastTrips[pastTrips.length - 1] ?? null;
  const lastTrip = pastTrips[0] ?? null;
  const reviewRequests = bookings.filter((b) => b.review_request_whatsapp_sent).length;
  // "Vehicles rented": each vehicle once, with how many trips, most used first.
  const vehicleCounts = new Map<string, number>();
  for (const b of trips) if (b.vehicle_id && vehicleName[b.vehicle_id]) vehicleCounts.set(vehicleName[b.vehicle_id], (vehicleCounts.get(vehicleName[b.vehicle_id]) ?? 0) + 1);
  const vehiclesRented = [...vehicleCounts.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ");

  // Returning-guest discount (migration 125): each finished trip gives one offer, valid for N months
  // after the return, used once (a confirmed request, or a pending one that hasn't expired).
  const isUse = (u: RebookUse) => u.status === "confirmed" || (u.status === "pending" && !!u.expires_at && Date.parse(u.expires_at) > now);
  const percent = settings?.rebook_discount_enabled ? settings.rebook_discount_percent : null;
  const months = settings?.rebook_discount_months ?? 12;
  const lastFinished = bookings
    .filter((b) => b.status === "completed" && b.return_at)
    .sort((a, b) => Date.parse(b.return_at!) - Date.parse(a.return_at!))[0] ?? null;
  const usedTimes = uses.filter((u) => u.status === "confirmed").length;
  let discount: DiscountState = "off";
  let validUntil: Date | null = null;
  if (percent != null) {
    // A placeholder client ("Unknown guest" / filler phone) stands for many guests: no offer.
    if (!lastFinished || isPlaceholderName(customer.full_name) || (!customer.email && isPlaceholderPhone(customer.phone))) discount = "none";
    else {
      validUntil = addMonths(lastFinished.return_at!, months);
      if (uses.some((u) => u.rebook_booking_id === lastFinished.id && isUse(u))) discount = "used";
      else if (validUntil.getTime() < now) discount = "expired";
      else discount = "active";
    }
  }
  const discountText: Record<DiscountState, string> = {
    off: t("profile.discount.off"),
    none: t("profile.discount.none", { percent: percent ?? 0 }),
    active: t("profile.discount.active", { percent: percent ?? 0, date: formatDate(validUntil?.toISOString() ?? null, locale) }),
    used: t("profile.discount.used", { percent: percent ?? 0 }),
    expired: t("profile.discount.expired", { date: formatDate(validUntil?.toISOString() ?? null, locale) }),
  };

  const name = (customer.full_name ?? "").replace(/^(\[\?\]|\?)\s*/, "").trim() || t("unnamedCustomer");

  // WhatsApp: opens the chat with a ready greeting (plus the returning-guest offer when it is open).
  const firstName = (customer.full_name ?? "").replace(/^(\[\?\]|\?)\s*/, "").trim().split(/\s+/)[0] ?? "";
  const waText = [
    t("profile.whatsapp.greeting", { name: firstName, company: settings?.name ?? "" }),
    discount === "active" ? t("profile.whatsapp.offer", { percent: percent ?? 0, date: formatDate(validUntil?.toISOString() ?? null, locale) }) : "",
  ].filter(Boolean).join(" ");
  const flagged = !!customer.do_not_contact_at;
  const waHref = flagged ? null : whatsappLink(customer.phone, waText);
  const address = renter ? [renter.street, [renter.postal_code, renter.city].filter(Boolean).join(" "), renter.country].filter((s) => s && s.trim()).join(", ") : "";
  const detailRows: [string, string, string][] = renter ? ([
    ["address", t("profile.details.address"), address],
    ["dob", t("profile.details.dateOfBirth"), renter.date_of_birth ? formatDate(renter.date_of_birth, locale) : ""],
    ["id", t("profile.details.idNumber"), renter.id_document_number ?? ""],
    ["company", t("profile.details.company"), [renter.company_name, renter.company_ico, renter.company_dic].filter(Boolean).join(" · ")],
    ...renterDrivers.map((d): [string, string, string] => [`driver-${d.position}`, t("profile.details.driver", { n: d.position }), [d.full_name, d.licence_number].filter(Boolean).join(" · ")]),
  ] as [string, string, string][]).filter(([, , v]) => v) : [];

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div>
          <BackLink href={`/${locale}/staff/customers`}>{t("backLink")}</BackLink>
        </div>
      <div className="surface page-surface" data-testid="customer-profile">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>

          {/* Save feedback */}
          {merged === "1" && (
            <p data-testid="customer-merged" role="status" style={{ margin: 0, fontSize: "14px", color: "rgb(34 197 94)" }}>{t("profile.merge.done")}</p>
          )}
          {saved === "1" && (
            <p data-testid="customer-saved" role="status" style={{ margin: 0, fontSize: "14px", color: "rgb(34 197 94)" }}>{t("savedSuccess")}</p>
          )}
          {saveError && (
            <p data-testid="customer-save-error" role="alert" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--error))" }}>
              {saveError === "review" ? t("profile.reviewInvalid") : t("saveError")}
            </p>
          )}

          {/* Header + stats */}
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
              <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0 }}>{name}</h1>
              {customer.friends_family_at && (
                <span data-testid="customer-family-badge" style={{ fontSize: "12px", fontWeight: 600, padding: "2px 8px", borderRadius: 999, background: "rgb(var(--accent) / 0.12)", color: "rgb(var(--accent))" }}>
                  {t("profile.family.badge")}
                </span>
              )}
              {waHref ? (
                <WhatsAppLink href={waHref} testId="customer-whatsapp">{t("profile.whatsapp.button")}</WhatsAppLink>
              ) : customer.phone && !flagged ? (
                <span data-testid="customer-whatsapp-hint" style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{t("profile.whatsapp.needsCountryCode")}</span>
              ) : null}
            </div>
            <div data-testid="customer-stats" data-trips={trips.length}
              style={{ display: "flex", gap: "var(--space-5)", flexWrap: "wrap", fontSize: "14px" }}>
              {/* Quick tidy (2026-12-31): a date with no trip behind it is left out, not shown as a dash. */}
              {([
                [t("profile.stats.trips"), String(trips.length)],
                ...(firstTrip?.pickup_at ? [[t("profile.stats.firstTrip"), formatDate(firstTrip.pickup_at, locale)]] : []),
                ...(lastTrip?.pickup_at ? [[t("profile.stats.lastTrip"), formatDate(lastTrip.pickup_at, locale)]] : []),
                ...(nextTrip?.pickup_at ? [[t("profile.stats.nextTrip"), formatDate(nextTrip.pickup_at, locale)]] : []),
              ] as [string, string][]).map(([k, v]) => (
                <span key={k} style={{ color: "rgb(var(--muted))" }}>
                  {k} <strong style={{ color: "rgb(var(--text))" }}>{v}</strong>
                </span>
              ))}
            </div>
            {vehiclesRented && (
              <p data-testid="customer-vehicles" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>
                {t("profile.stats.vehicles")} <strong style={{ color: "rgb(var(--text))" }}>{vehiclesRented}</strong>
              </p>
            )}
          </div>

          {/* Don't rent / don't contact (migration 145) */}
          {flagged && (
            <div data-testid="customer-dnc-banner" role="note"
              style={{ padding: "var(--space-3) var(--space-4)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--danger) / 0.4)", background: "rgb(var(--danger) / 0.08)", fontSize: "14px", display: "flex", flexDirection: "column", gap: 4 }}>
              <strong style={{ color: "rgb(var(--danger))" }}>{t("profile.dnc.banner", { date: formatDate(customer.do_not_contact_at ?? null, locale) })}</strong>
              {customer.do_not_contact_reason && <span data-testid="customer-dnc-reason" style={{ whiteSpace: "pre-wrap" }}>{customer.do_not_contact_reason}</span>}
            </div>
          )}
          {canManage && (
            <details data-testid="customer-dnc" open={false} style={{ fontSize: "14px" }}>
              <summary style={{ cursor: "pointer", color: "rgb(var(--muted))" }}>{flagged ? t("profile.dnc.manageFlagged") : t("profile.dnc.manage")}</summary>
              <form action={setDoNotContact} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)", maxWidth: 560 }}>
                {flagged ? (
                  <>
                    <input type="hidden" name="clear" value="1" />
                    <button type="submit" className="btn btn-secondary" data-testid="customer-dnc-clear" {...hint(th('cuDncClear'))} style={{ alignSelf: "flex-start" }}>{t("profile.dnc.clear")}</button>
                  </>
                ) : (
                  <>
                    <label htmlFor="dnc_reason" className="label">{t("profile.dnc.reason")}</label>
                    <textarea id="dnc_reason" name="reason" className="input" maxLength={500} rows={2} data-testid="customer-dnc-reason-input"
                      placeholder={t("profile.dnc.reasonPlaceholder")} />
                    <p style={{ margin: 0, fontSize: "12px", color: "rgb(var(--muted))" }}>{t("profile.dnc.help")}</p>
                    <button type="submit" className="btn btn-secondary" data-testid="customer-dnc-set"
                      style={{ alignSelf: "flex-start", color: "rgb(var(--danger))", borderColor: "rgb(var(--danger) / 0.5)" }}>{t("profile.dnc.set")}</button>
                  </>
                )}
              </form>
            </details>
          )}

          {/* Friends & family (migration 179) */}
          {canManage && (
            <details data-testid="customer-family" style={{ fontSize: "14px" }}>
              <summary style={{ cursor: "pointer", color: "rgb(var(--muted))" }}>{customer.friends_family_at ? t("profile.family.manageOn") : t("profile.family.manage")}</summary>
              <form action={setFamily} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)", maxWidth: 560 }}>
                <p style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>{t("profile.family.help")}</p>
                {customer.friends_family_at ? (
                  <>
                    <input type="hidden" name="on" value="0" />
                    <button type="submit" className="btn btn-secondary" data-testid="customer-family-off" style={{ alignSelf: "flex-start" }}>{t("profile.family.off")}</button>
                  </>
                ) : (
                  <>
                    <input type="hidden" name="on" value="1" />
                    <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <input type="checkbox" name="apply_upcoming" value="1" defaultChecked data-testid="customer-family-apply" />
                      {t("profile.family.applyUpcoming")}
                    </label>
                    <button type="submit" className="btn btn-secondary" data-testid="customer-family-on" style={{ alignSelf: "flex-start" }}>{t("profile.family.on")}</button>
                  </>
                )}
              </form>
            </details>
          )}

          {customer.marketing_opt_out_at && (
            <p data-testid="customer-opted-out" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>
              {t("profile.optedOut", { date: formatDate(customer.marketing_opt_out_at, locale) })}
            </p>
          )}

          {customer.staff_notes && (
            <p data-testid="customer-notes-view" style={{ margin: 0, padding: "var(--space-3) var(--space-4)", borderRadius: "var(--radius)", background: "rgb(var(--brand) / 0.08)", fontSize: "14px", whiteSpace: "pre-wrap" }}>
              <strong>{t("profile.notesLabel")}:</strong> {customer.staff_notes}
            </p>
          )}

          {/* Bookings section. Quick tidy (usability audit 2026-12-31): right under the notes, the history people come for. */}
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <h2 style={{ fontSize: "18px", fontWeight: 600, color: "rgb(var(--text))", margin: 0 }}>{t("bookingsTitle")}</h2>

            {bookings.length === 0 ? (
              <div style={{ padding: "var(--space-8)", textAlign: "center", color: "rgb(var(--muted))", border: "1px dashed rgb(var(--border))", borderRadius: "var(--radius-md)", fontSize: "14px" }}>
                {t("noBookings")}
              </div>
            ) : (
              <div data-testid="customer-bookings">
              <style>{`
                .customer-booking-cards { display: none; }
                @media (max-width: 767px) { .customer-booking-table { display: none; } .customer-booking-cards { display: flex; } }
              `}</style>
              <div className="customer-booking-cards" style={{ flexDirection: "column", gap: "var(--space-2)" }}>
                {bookings.map((b) => (
                  <Link key={b.id} {...hint(th('opsViewBooking'))} href={`/${locale}/staff/bookings/${b.id}`} data-testid={`customer-booking-card-${b.id}`}
                    style={{ ...card, gap: 4, padding: "var(--space-3)", textDecoration: "none", color: "rgb(var(--text))" }}>
                    <span style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-2)", flexWrap: "wrap" }}>
                      <strong style={{ color: "rgb(var(--accent))" }}>{b.booking_number ?? b.id.slice(0, 8)}</strong>
                      <span style={{ fontSize: "13px" }}>{b.status ? (statusLabels[b.status] ?? b.status) : "—"}</span>
                    </span>
                    <span style={{ ...muted }}>
                      {b.vehicle_id && vehicleName[b.vehicle_id] ? `${vehicleName[b.vehicle_id]} · ` : ""}{formatDate(b.pickup_at, locale)} → {formatDate(b.return_at, locale)}
                    </span>
                  </Link>
                ))}
              </div>
              <div className="customer-booking-table" style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "14px" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid rgb(var(--border))", color: "rgb(var(--muted))", textAlign: "left" }}>
                      <th style={{ padding: "var(--space-3) var(--space-4)", fontWeight: 500 }}>{t("table.bookingNumber")}</th>
                      <th style={{ padding: "var(--space-3) var(--space-4)", fontWeight: 500 }}>{t("table.status")}</th>
                      <th style={{ padding: "var(--space-3) var(--space-4)", fontWeight: 500 }}>{t("profile.stats.vehicle")}</th>
                      <th style={{ padding: "var(--space-3) var(--space-4)", fontWeight: 500 }}>{t("table.pickup")}</th>
                      <th style={{ padding: "var(--space-3) var(--space-4)", fontWeight: 500 }}>{t("table.return")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map((booking) => (
                      <tr key={booking.id} style={{ borderBottom: "1px solid rgb(var(--border))" }}>
                        <td style={{ padding: "var(--space-3) var(--space-4)" }}>
                          <Link {...hint(th('opsViewBooking'))} href={`/${locale}/staff/bookings/${booking.id}`} style={{ color: "rgb(var(--accent))", textDecoration: "none", fontWeight: 500 }}>
                            {booking.booking_number ?? booking.id.slice(0, 8)}
                          </Link>
                        </td>
                        <td style={{ padding: "var(--space-3) var(--space-4)", color: "rgb(var(--text))" }}>
                          {booking.status ? (statusLabels[booking.status] ?? booking.status) : "—"}
                        </td>
                        <td style={{ padding: "var(--space-3) var(--space-4)", color: "rgb(var(--text))" }}>
                          {(booking.vehicle_id && vehicleName[booking.vehicle_id]) || "—"}
                        </td>
                        <td style={{ padding: "var(--space-3) var(--space-4)", color: "rgb(var(--text))", whiteSpace: "nowrap" }}>
                          {formatDate(booking.pickup_at, locale)}
                        </td>
                        <td style={{ padding: "var(--space-3) var(--space-4)", color: "rgb(var(--text))", whiteSpace: "nowrap" }}>
                          {formatDate(booking.return_at, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </div>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: "var(--space-4)", alignItems: "start" }}>
            <div style={{ display: "contents" }}>
              {/* Returning-guest discount */}
              {/* Hidden while the company has the returning-guest discount switched off (quick tidy 2026-12-31). */}
              {discount !== "off" && (
              <section style={card} data-testid="customer-discount" data-state={discount}>
                <h2 style={h2}>{t("profile.discount.title")}</h2>
                <p style={{ margin: 0, fontSize: "14px", color: discount === "active" ? "rgb(var(--success))" : "rgb(var(--text))" }}>{discountText[discount]}</p>
                {usedTimes > 0 && <p style={{ ...muted, margin: 0 }}>{t("profile.discount.usedTimes", { n: usedTimes })}</p>}
              </section>
              )}

              {/* Review + feedback */}
              {(customer.google_review_url || feedback.length > 0 || reviewRequests > 0) && (
              <section style={card} data-testid="customer-review">
                <h2 style={h2}>{t("profile.reviewTitle")}</h2>
                {customer.google_review_url ? (
                  <a href={customer.google_review_url} target="_blank" rel="noopener noreferrer nofollow" data-testid="customer-review-link" {...hint(th('cuReviewOpen'))} style={{ fontSize: "14px" }}>
                    {t("profile.reviewOpen")} ↗
                  </a>
                ) : (
                  <p style={{ ...muted, margin: 0 }}>{t("profile.reviewNone")}</p>
                )}
                <p style={{ ...muted, margin: 0 }}>{t("profile.reviewRequests", { n: reviewRequests })}</p>
                <div data-testid="customer-feedback" data-count={feedback.length} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <strong style={{ fontSize: "14px" }}>{t("profile.feedbackTitle")}</strong>
                  {feedback.length === 0 ? (
                    <p style={{ ...muted, margin: 0 }}>{t("profile.feedbackNone")}</p>
                  ) : feedback.map((f) => (
                    <blockquote key={f.id} style={{ margin: 0, padding: "var(--space-2) var(--space-3)", borderLeft: "3px solid rgb(var(--border))", fontSize: "14px" }}>
                      <div style={{ whiteSpace: "pre-wrap" }}>{f.message}</div>
                      <div style={{ ...muted, marginTop: 4, display: "flex", gap: "var(--space-2)", alignItems: "center", flexWrap: "wrap" }}>
                        <span>{f.booking_code} · {formatDate(f.created_at, locale)}</span>
                        {canManage && (
                          <form action={deleteFeedback} style={{ margin: 0 }}>
                            <input type="hidden" name="feedback_id" value={f.id} />
                            <ConfirmSubmitButton
                              confirmText={t("profile.feedbackDeleteConfirm")}
                              testId={`customer-feedback-delete-${f.id}`}
                              style={{ background: "none", border: "none", padding: 0, color: "rgb(var(--danger))", cursor: "pointer", fontSize: "13px", textDecoration: "underline" }}
                            >
                              {t("profile.feedbackDelete")}
                            </ConfirmSubmitButton>
                          </form>
                        )}
                      </div>
                    </blockquote>
                  ))}
                </div>
              </section>
              )}
            </div>
          </div>

          {/* Details from the latest renter form (hidden until they have filled one in: quick tidy 2026-12-31) */}
          {renter && (
          <section style={card} data-testid="customer-details" data-has={renter ? "true" : "false"}>
            <h2 style={h2}>{t("profile.details.title")}</h2>
            {renter && renterBooking ? (
              <>
                <p style={{ ...muted, margin: 0 }}>
                  {t("profile.details.from")}{" "}
                  <Link {...hint(th('opsViewBooking'))} href={`/${locale}/staff/bookings/${renterBooking.id}`}>{renterBooking.booking_number ?? renterBooking.id.slice(0, 8)}</Link>
                </p>
                {detailRows.length > 0 ? (
                  <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "var(--space-1) var(--space-4)", fontSize: "14px" }}>
                    {detailRows.map(([k, l, v]) => (
                      <div key={k} style={{ display: "contents" }}>
                        <dt style={{ color: "rgb(var(--muted))" }}>{l}</dt>
                        <dd style={{ margin: 0 }} data-testid={`customer-detail-${k}`}>{v}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p style={{ ...muted, margin: 0 }}>{t("profile.details.empty")}</p>
                )}
              </>
            ) : (
              <p style={{ ...muted, margin: 0 }}>{t("profile.details.none")}</p>
            )}
          </section>
          )}

          {/* Contact, review link, notes: folded, like the booking page's edit fields (density audit) */}
          <details open={!!saveError} data-testid="customer-edit" style={card}>
            <summary data-testid="customer-edit-toggle" style={{ cursor: "pointer", fontWeight: 600, fontSize: "16px" }}>
              {t("profile.editTitle")}
            </summary>
            {/* Contact, review link, notes */}
            <form action={saveContactInfo} style={{ ...card, border: 0, padding: "var(--space-3) 0 0" }} data-testid="customer-contact">
              <div style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 200px" }}>
                  <label htmlFor="customer_first_name" style={label}>{t("profile.firstName")}</label>
                  <input id="customer_first_name" name="first_name" maxLength={200} defaultValue={customer.first_name ?? splitName(customer.full_name).first} className="input" data-testid="customer-first-name" style={{ width: "100%" }} />
                </div>
                <div style={{ flex: "1 1 200px" }}>
                  <label htmlFor="customer_last_name" style={label}>{t("profile.lastName")}</label>
                  <input id="customer_last_name" name="last_name" maxLength={200} defaultValue={customer.last_name ?? splitName(customer.full_name).last} className="input" data-testid="customer-last-name" style={{ width: "100%" }} />
                </div>
              </div>
              <div style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 200px" }}>
                  <label htmlFor="customer_email" style={label}>{t("email")}</label>
                  <input id="customer_email" name="email" type="email" defaultValue={customer.email ?? ""} className="input" style={{ width: "100%" }} />
                </div>
                <div style={{ flex: "1 1 160px" }}>
                  <label htmlFor="customer_phone" style={label}>{t("phone")}</label>
                  <input id="customer_phone" name="phone" type="tel" defaultValue={customer.phone ?? ""} className="input" style={{ width: "100%" }} />
                </div>
              </div>
              <div>
                <label htmlFor="google_review_url" style={label}>{t("profile.reviewLabel")}</label>
                <input id="google_review_url" name="google_review_url" type="url" inputMode="url" maxLength={500}
                  placeholder="https://" defaultValue={customer.google_review_url ?? ""} className="input"
                  data-testid="customer-review-input" style={{ width: "100%" }} />
                <p style={{ ...muted, margin: "4px 0 0" }}>{t("profile.reviewHelper")}</p>
              </div>
              <div>
                <label htmlFor="staff_notes" style={label}>{t("profile.notesLabel")}</label>
                <textarea id="staff_notes" name="staff_notes" rows={3} maxLength={2000} defaultValue={customer.staff_notes ?? ""}
                  className="input" data-testid="customer-notes" placeholder={t("profile.notesPlaceholder")}
                  style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }} />
              </div>
              <button type="submit" className="btn btn-primary" data-testid="customer-save" style={{ alignSelf: "flex-start" }}>{t("saveContact")}</button>
            </form>

          </details>

          {/* Merge a duplicate / delete (migration 179), managers only */}
          {canManage && (
            <details data-testid="customer-merge-section" style={card}>
              <summary data-testid="customer-merge-toggle" {...hint(th('cuMergeToggle'))} style={{ cursor: "pointer", fontWeight: 600, fontSize: "16px" }}>{t("profile.merge.title")}</summary>
              <MergeDeleteClient locale={locale} companyId={companyId} customerId={customer.id} name={name} bookings={bookings.length} />
            </details>
          )}

        </div>
      </div>
      </div>
    </PageContainer>
  );
}
