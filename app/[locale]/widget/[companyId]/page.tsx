export const dynamic = "force-dynamic";

import { createClient, createServiceClient } from "@/lib/supabase/server";
import { CLOSED_LABEL } from "@/lib/booking/closedDays";
import { getTranslations } from "next-intl/server";
import WidgetClient from "@/components/widget/WidgetClient";
import WidgetAutoHeight from "@/components/widget/WidgetAutoHeight";
import VoucherOrderForm, { type VoucherOptions } from "@/components/widget/VoucherOrderForm";
import { parseDatePreselect } from "@/lib/widget/events";
import { sameDayChangeover, blockEndToDay } from "@/lib/widget/availability";
import type { PricingData } from "@/lib/booking/pricing";
import type { RequestOptions, RequestTerms } from "@/lib/booking/requestOptions";
import { toInstantConfig } from "@/lib/booking/instant";
import { toWidgetLocations } from "@/lib/locations/locations";
import type { WidgetVehicle, WidgetBookingSlot, WidgetBlockSlot } from "@/components/widget/WidgetTimeline";

interface PageProps {
  params: Promise<{ locale: string; companyId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// ── Per-embed settings (widget embed options) ─────────────────────────────────
// ?vehicles=<id>,<id>  only these of the company's widget vehicles (never adds others)
// ?color=<hex>         accent colour for this embed (6-digit hex, with or without #)
// ?header=0|1          hide or show the header for this embed
// ?from=YYYY-MM-DD&to=YYYY-MM-DD  preselected dates (ignored unless valid; see parseDatePreselect)
// ?mode=search         search embed: dates first, then the vans free for them (176)
// ?test=<token>        staff "Test your widget" link: requests marked TEST, not emailed (176)
// ?view=voucher        the gift voucher order form (182), when the company sells vouchers in the widget
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function embedOptions(sp: Record<string, string | string[] | undefined>) {
  const vehicles = first(sp.vehicles).split(",").map((x) => x.trim()).filter((x) => UUID_RE.test(x)).slice(0, 50);
  const color = /^#?[0-9a-f]{6}$/i.test(first(sp.color)) ? `#${first(sp.color).replace(/^#/, "")}` : null;
  const header = first(sp.header) === "0" ? false : first(sp.header) === "1" ? true : null;
  const rebook = first(sp.rebook).trim(); // returning-guest offer code (checked in the database)
  const dates = parseDatePreselect(first(sp.from).trim(), first(sp.to).trim());
  const mode = first(sp.mode) === "search" ? "search" as const : "calendar" as const;
  const test = first(sp.test).trim();
  const stay = first(sp.stay).trim(); // personal short-stay link (migration 213, checked in the database)
  return { vehicles, color, header, rebook, dates, mode, test: UUID_RE.test(test) ? test : "", stay: UUID_RE.test(stay) ? stay : "" };
}

interface VehicleRow { id: string; name: string; registration: string; }
interface BookingRow { vehicle_id: string; pickup_at: string; return_at: string; }
interface BlockRow  { vehicle_id: string; start_at: string; end_at: string; label?: string | null; source_type?: string | null; }

// ── Color helpers ─────────────────────────────────────────────────────────────

function hexToRgb(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return "54 143 139";
  return `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}`;
}

function darken(hex: string, amt: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return hex;
  const clamp = (n: number) => Math.max(0, Math.min(255, n));
  return `#${[parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
    .map(c => clamp(c + amt).toString(16).padStart(2, "0"))
    .join("")}`;
}

// WCAG contrast helpers: the widget picks readable ink from the company's brand colour.
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: number[], b: number[]): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function rgbList(hex: string): number[] {
  return hexToRgb(hex).split(' ').map(Number);
}
// Brand colour darkened just enough to read as text on white (4.5:1).
function brandTextRgb(hex: string): string {
  let c = rgbList(hex);
  for (let i = 0; i < 40 && contrast(c, [255, 255, 255]) < 4.5; i++) c = c.map((v) => Math.max(0, Math.round(v * 0.93)));
  return c.join(' ');
}
// Text on a brand-coloured fill: white when it reads, else near-black.
function onBrandRgb(hex: string): string {
  const c = rgbList(hex);
  return contrast(c, [255, 255, 255]) >= contrast(c, [17, 17, 17]) ? '255 255 255' : '17 17 17';
}

// The guest's chosen days are green (Kevin 2026-12-25), unless the company's own colour (used for
// "Booked") is itself green: then dark slate, so chosen and booked never look alike.
function selectRgb(hex: string): string {
  const [r, g, b] = rgbList(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.15) return '21 128 61'; // grey-ish brand: green is fine
  const h = max === r ? (60 * ((g - b) / d) + 360) % 360 : max === g ? 60 * ((b - r) / d) + 120 : 60 * ((r - g) / d) + 240;
  return h >= 85 && h <= 165 ? '15 23 42' : '21 128 61';
}

function buildThemeCss(primary: string, secondary: string): string {
  return `
    :root {
      --wt-brand: ${hexToRgb(primary)};
      --wt-brand-hover: ${hexToRgb(darken(primary, -15))};
      --wt-brand-secondary: ${hexToRgb(secondary)};
      --wt-brand-text: ${brandTextRgb(primary)};
      --wt-on-brand: ${onBrandRgb(primary)};
      --wt-muted: 85 85 85;
      --wt-text: 40 40 40;
      --wt-surface: 255 255 255;
      --wt-border: 220 220 220;
      --wt-select: ${selectRgb(primary)};
    }
    /* The "stay longer" arrow after the shortest stay: a gentle nudge to the right. */
    .wt-nudge { transform: translateY(-50%); animation: wt-nudge 1.4s ease-in-out infinite; }
    @keyframes wt-nudge { 0%, 100% { transform: translate(0, -50%); } 50% { transform: translate(3px, -50%); } }
    @media (prefers-reduced-motion: reduce) { .wt-nudge { animation: none; } }
  `;
}

// ── Unavailable state ─────────────────────────────────────────────────────────

function Unavailable({ name, message }: { name?: string | null; message: string }) {
  return (
    <div style={{
      fontFamily: "system-ui, -apple-system, sans-serif",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      minHeight: "200px",
      padding: "32px",
      textAlign: "center",
    }}>
      <div>
        {name && <div style={{ fontWeight: 600, marginBottom: 8, color: "#333", fontSize: 16 }}>{name}</div>}
        <div style={{ fontSize: 14, color: "#666" }}>{message}</div>
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default async function WidgetPage({ params, searchParams }: PageProps) {
  const { companyId, locale } = await params;
  const sp = await searchParams;
  const embed = embedOptions(sp);
  const voucherView = first(sp.view) === "voucher";
  // Links between the booking view and the voucher form keep the other embed settings.
  const viewHref = (view: string | null) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (k !== "view" && k !== "back" && typeof v === "string") q.set(k, v);
    if (view) q.set("view", view);
    // EpicVans 2026-12-27: the widget's own gift link marks where it came from, so the voucher form
    // offers "Back to booking" only then (a website page that opens view=voucher directly has no way back).
    if (view === "voucher") q.set("back", "1");
    const s = q.toString();
    return `/${locale}/widget/${companyId}${s ? `?${s}` : ""}`;
  };
  const t = await getTranslations({ locale, namespace: "widget" });

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(companyId)) {
    return <Unavailable message={t("unavailable")} />;
  }

  const supabase = createServiceClient();

  // company_settings holds widget flags, timezone, and header config.
  // companies holds the live brand colours and name (written by the staff Company page).
  const [{ data: rawSettings }, { data: rawCompany }] = await Promise.all([
    supabase
      .from("company_settings")
      .select("company_timezone, widget_public_enabled, widget_vehicle_ids, widget_show_header, widget_header_title, widget_header_subtitle, booking_requests_enabled, final_payment_urgent_days, pickup_time, dropoff_time")
      .eq("id", companyId)
      .maybeSingle(),
    supabase
      .from("companies")
      .select("name, primary_color, secondary_color")
      .eq("id", companyId)
      .maybeSingle(),
  ]);

  const settings = rawSettings as {
    company_timezone: string | null;
    widget_public_enabled: boolean;
    widget_vehicle_ids: string[] | null;
    widget_show_header: boolean | null;
    widget_header_title: string | null;
    widget_header_subtitle: string | null;
    booking_requests_enabled: boolean | null;
    final_payment_urgent_days: number | null;
    pickup_time: string | null;
    dropoff_time: string | null;
  } | null;

  const companyRow = rawCompany as {
    name: string | null;
    primary_color: string | null;
    secondary_color: string | null;
  } | null;

  if (!settings?.widget_public_enabled) {
    return <Unavailable name={companyRow?.name} message={t("unavailable")} />;
  }

  // Speed (Kevin 2026-12-24): everything that needs only the company is asked for at the same time
  // (it used to be about 14 calls one after another); only the bookings wait for the vans and window.
  let vQuery = supabase
    .from("vehicles")
    .select("id, name, registration")
    .eq("company_id", companyId)
    .eq("lifecycle_status", "active")
    .order("name");

  if (settings.widget_vehicle_ids?.length) {
    vQuery = vQuery.in("id", settings.widget_vehicle_ids);
  }

  const publicClient = await createClient();
  const requestsOn = !!settings.booking_requests_enabled;
  const none = Promise.resolve({ data: null as unknown });
  const [
    { data: vehicleRows }, { data: stayRaw }, { data: rulesRaw }, { data: pricingRaw }, { data: discountsRaw },
    { data: optionsRaw }, { data: termsRaw }, { data: privacyRaw }, { data: offerRaw }, { data: voucherRaw },
    { data: locationsRaw }, { data: testOk }, { data: instantRaw },
  ] = await Promise.all([
    vQuery,
    // Short-stay link (migration 213).
    embed.stay && requestsOn ? publicClient.rpc("get_stay_offer", { p_company_id: companyId, p_token: embed.stay }) : none,
    // Booking window (176).
    publicClient.rpc("get_widget_rules", { p_company_id: companyId }),
    // Prices (096): null unless the company switched widget prices on.
    publicClient.rpc("get_widget_pricing", { p_company_id: companyId }),
    // Company discounts (172): used only when prices are shown.
    publicClient.rpc("get_widget_discounts", { p_company_id: companyId }),
    // Booking requests (098): NULL = the company doesn't take requests (enquiry form).
    requestsOn ? publicClient.rpc("get_widget_request_options", { p_company_id: companyId }) : none,
    // T&C (105) and privacy-policy link (198).
    requestsOn ? publicClient.rpc("get_widget_terms", { p_company_id: companyId, p_locale: locale }) : none,
    requestsOn ? publicClient.rpc("get_widget_privacy_url", { p_company_id: companyId, p_locale: locale }) : none,
    // Returning-guest discount (125): invalid codes are ignored.
    requestsOn && UUID_RE.test(embed.rebook) ? publicClient.rpc("get_rebook_offer", { p_company_id: companyId, p_rebook_code: embed.rebook }) : none,
    // Gift vouchers (182).
    publicClient.rpc("get_widget_voucher_options", { p_company_id: companyId }),
    // Locations (194).
    publicClient.rpc("get_widget_locations", { p_company_id: companyId }),
    // Test your widget (176).
    embed.test && requestsOn ? publicClient.rpc("check_widget_test", { p_company_id: companyId, p_token: embed.test }) : none,
    // Instant booking (189).
    requestsOn ? publicClient.rpc("get_widget_instant", { p_company_id: companyId }) : none,
  ]);

  const allVehicles: VehicleRow[] = (vehicleRows ?? []) as VehicleRow[];
  // Short-stay link (migration 213): an open link shows only its van (even one not listed in the
  // widget) with its dates fixed. Unknown, used, cancelled or expired links are ignored.
  let stayOffer: NonNullable<RequestOptions["stayOffer"]> | null = null;
  let stayVehicle: VehicleRow | null = null;
  if (embed.stay && requestsOn) {
    const o = stayRaw as { vehicle_id?: string; vehicle_name?: string; pickup_date?: string; return_date?: string; unit_price?: number | null } | null;
    if (o?.vehicle_id && o.pickup_date && o.return_date) {
      stayVehicle = allVehicles.find((v) => v.id === o.vehicle_id) ?? { id: o.vehicle_id, name: o.vehicle_name ?? "", registration: "" };
      stayOffer = { token: embed.stay, vehicleId: o.vehicle_id, pickupDate: o.pickup_date, returnDate: o.return_date,
        unitPrice: o.unit_price == null ? null : Number(o.unit_price) };
    }
  }
  // Per-embed choice: narrows the company's widget vehicles; unknown ids are ignored, and if none
  // of them match, the company's normal list is shown.
  const picked = embed.vehicles.length ? allVehicles.filter((v) => embed.vehicles.includes(v.id)) : [];
  const vehicles: VehicleRow[] = stayVehicle ? [stayVehicle] : picked.length ? picked : allVehicles;
  const vehicleIds = vehicles.map(v => v.id);

  // Booking window (176): how many months ahead guests can browse and book (company setting,
  // default 18). Bookings and blocks are loaded for the whole window.
  const rules = rulesRaw as { booking_months?: number; min_stay_rule?: string } | null;
  const bookingMonths = Math.min(36, Math.max(1, Number(rules?.booking_months) || 18));
  const minStayRule = rules?.min_stay_rule === "longest" ? "longest" as const : "pickup" as const;
  const now = new Date();
  const windowEnd = new Date(now.getTime() + (bookingMonths * 31 + 1) * 86_400_000);

  const [{ data: bookingRows }, { data: blockRows }] = vehicleIds.length
    ? await Promise.all([
        supabase
          .from("bookings")
          .select("vehicle_id, pickup_at, return_at")
          .eq("company_id", companyId)
          .in("vehicle_id", vehicleIds)
          .not("status", "eq", "cancelled")
          .not("return_at", "is", null)
          .gte("return_at", now.toISOString())
          .lte("pickup_at", windowEnd.toISOString()),
        supabase
          .from("vehicle_blocks")
          .select("vehicle_id, start_at, end_at, label, source_type")
          .eq("company_id", companyId)
          .in("vehicle_id", vehicleIds)
          .gte("end_at", now.toISOString())
          .lte("start_at", windowEnd.toISOString()),
      ])
    : [{ data: [] as BookingRow[] }, { data: [] as BlockRow[] }];

  let pricing = (pricingRaw ?? null) as PricingData | null;
  if (pricing) pricing = { ...pricing, minStayRule };
  if (pricing && stayOffer) pricing = { ...pricing, stayOffer: { vehicleId: stayOffer.vehicleId, pickupDate: stayOffer.pickupDate, returnDate: stayOffer.returnDate, unitPrice: stayOffer.unitPrice } };
  // Company discounts (migration 172): active ones and the company's date; the calculator picks the
  // biggest that fits. Empty unless prices are shown and the Online booking add-on is on.
  if (pricing) {
    const d = discountsRaw as { today?: string; has_codes?: boolean; discounts?: PricingData["discounts"]; stack?: PricingData["stack"] } | null;
    if (d?.today) pricing = { ...pricing, today: d.today, hasCodes: !!d.has_codes, stack: d.stack ?? null, discounts: (d.discounts ?? []).map((x) => ({ ...x, value: Number(x.value) })) };
  }

  let requestOptions: RequestOptions | null = null;
  if (requestsOn) {
    requestOptions = (optionsRaw ?? null) as RequestOptions | null;
    if (requestOptions) {
      requestOptions = { ...requestOptions, stayOffer, terms: (termsRaw ?? null) as RequestTerms | null, privacy_url: typeof privacyRaw === "string" && privacyRaw.startsWith("https://") ? privacyRaw : null, pay_in_full_days: settings.final_payment_urgent_days ?? null };
    }
  }

  // Returning-guest discount (migration 125): ?rebook=<code> from the guest's trip page.
  let rebookPercent: number | null = null;
  if (requestOptions && UUID_RE.test(embed.rebook)) {
    const offer = offerRaw as { percent?: number } | null;
    if (offer?.percent) {
      rebookPercent = Number(offer.percent);
      const rebook = { code: embed.rebook, percent: rebookPercent };
      requestOptions = { ...requestOptions, rebook };
      if (pricing) pricing = { ...pricing, rebook };
    }
  }

  // Gift vouchers (migration 182): NULL unless the company sells vouchers in the widget.
  // 224: the terms in the guest's language when translated, else as the company wrote them.
  const voucherI18n = (voucherRaw as { terms_i18n?: Record<string, string> | null } | null)?.terms_i18n ?? null;
  const voucherOptions: VoucherOptions | null = voucherRaw
    ? { ...(voucherRaw as VoucherOptions), min: Number((voucherRaw as VoucherOptions).min), months: Number((voucherRaw as VoucherOptions).months),
        presets: Array.isArray((voucherRaw as VoucherOptions).presets) ? (voucherRaw as VoucherOptions).presets!.map(Number) : null,
        terms: (typeof voucherI18n?.[locale] === 'string' ? voucherI18n[locale].trim() : '') || (voucherRaw as VoucherOptions).terms }
    : null;
  if (voucherOptions && requestOptions) requestOptions = { ...requestOptions, vouchers: true };

  // Locations (migration 194): pickup and return site pickers, only with 2 or more active sites.
  const locations = toWidgetLocations(locationsRaw);

  const tlVehicles: WidgetVehicle[] = vehicles.map(v => ({ id: v.id, name: v.name }));

  // Test your widget (176): only a valid, unexpired staff link turns test mode on.
  let testToken: string | null = null;
  if (embed.test && requestOptions && testOk === true) testToken = embed.test;

  // Instant booking (migration 189): "Book now" with a deposit, only where prices are shown (the
  // deposit is part of the price) and never through a staff test link (no real payments there).
  if (requestOptions && pricing && !testToken && !stayOffer) {
    const instant = toInstantConfig(instantRaw);
    if (instant) requestOptions = { ...requestOptions, instant };
  }
  const instantState = first(sp.instant) === "paid" ? "paid" : first(sp.instant) === "cancelled" ? "cancelled" : null;

  const tlBookings: WidgetBookingSlot[] = (bookingRows ?? []).map((b) => ({
    vehicleId: (b as BookingRow).vehicle_id,
    pickupAt:  (b as BookingRow).pickup_at,
    returnAt:  (b as BookingRow).return_at,
  }));

  // Dates held by booking requests show as booked (midday, like a handover).
  for (const h of requestOptions?.held ?? []) {
    tlBookings.push({ vehicleId: h.vehicle_id, pickupAt: `${h.pickup_date}T12:00:00Z`, returnAt: `${h.return_date}T12:00:00Z` });
  }

  const tlBlocks: WidgetBlockSlot[] = (blockRows ?? []).map((bl) => ({
    vehicleId: (bl as BlockRow).vehicle_id,
    startAt:   (bl as BlockRow).start_at,
    // 237: a block takes every day it touches, as the request check counts it.
    endAt:     blockEndToDay((bl as BlockRow).end_at, settings.company_timezone ?? "UTC"),
    // Closed season (Pricing → Season calendar → Closed): shown as "Closed", not "Unavailable".
    closed:    (bl as BlockRow).label === CLOSED_LABEL && ((bl as BlockRow).source_type ?? "manual") === "manual",
  }));

  // Brand colours from `companies`; timezone and widget config from `company_settings`.
  const primary    = embed.color ?? companyRow?.primary_color ?? "#368F8B";
  const secondary  = companyRow?.secondary_color ?? "#BC8235";
  const timezone   = settings.company_timezone   ?? "UTC";
  const showHeader = embed.header ?? settings.widget_show_header ?? true;
  const headerTitle    = settings.widget_header_title    ?? t("defaultTitle");
  const headerSubtitle = settings.widget_header_subtitle ?? t("defaultSubtitle");

  const formVehicles = vehicles.map(v => ({ id: v.id, name: v.name, registration: v.registration }));

  return (
    <WidgetAutoHeight>
      <style dangerouslySetInnerHTML={{ __html: buildThemeCss(primary, secondary) }} />
      <div style={{
        fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
        padding: "20px 16px",
        maxWidth: "1200px",
        margin: "0 auto",
        color: "#282828",
        boxSizing: "border-box",
      }}>

        {/* Header — conditionally shown */}
        {showHeader && (
          <div data-testid="widget-header" style={{
            marginBottom: 24,
            paddingLeft: 14,
            borderLeft: `3px solid rgb(var(--wt-brand))`,
          }}>
            <div style={{ fontSize: 20, fontWeight: 700, color: "rgb(var(--wt-text))", lineHeight: 1.2 }}>
              {headerTitle}
            </div>
            {headerSubtitle && (
              <div style={{ fontSize: 13, color: "#666", marginTop: 4 }}>
                {headerSubtitle}
              </div>
            )}
          </div>
        )}

        {/* Instant booking (189): back from Stripe Checkout (opened in its own tab). */}
        {instantState && (
          <div data-testid="widget-instant-result" data-state={instantState} role="status" style={{
            marginBottom: 16, padding: "12px 14px", borderRadius: 8, fontSize: 14, lineHeight: 1.5,
            background: instantState === "paid" ? "rgb(22 163 74 / 0.1)" : "rgb(var(--wt-brand) / 0.08)", color: "rgb(var(--wt-text))",
          }}>
            <div style={{ fontWeight: 600 }}>{t(instantState === "paid" ? "instant.paidTitle" : "instant.cancelledTitle")}</div>
            <div>{t(instantState === "paid" ? "instant.paidText" : "instant.cancelledText")}</div>
          </div>
        )}

        {rebookPercent != null && (
          <div data-testid="widget-rebook" data-percent={rebookPercent} role="status" style={{
            marginBottom: 16, padding: "10px 14px", borderRadius: 8, fontSize: 14,
            background: "rgb(var(--wt-brand) / 0.1)", color: "rgb(var(--wt-text))",
          }}>
            {t("rebookBanner", { percent: rebookPercent })}
          </div>
        )}

        {testToken && (
          <div data-testid="widget-test-banner" role="status" style={{
            marginBottom: 16, padding: "10px 14px", borderRadius: 8, fontSize: 14, fontWeight: 600,
            background: "#fef3c7", color: "#92400e", border: "1px solid #f59e0b",
          }}>
            {t("testBanner")}
          </div>
        )}

        {voucherOptions && voucherView ? (
          <VoucherOrderForm companyId={companyId} options={voucherOptions} bookingHref={first(sp.back) === "1" ? viewHref(null) : null} />
        ) : (
        /* Calendar (single vehicle) or Timeline (multiple vehicles) + enquiry form */
        <WidgetClient
          tlVehicles={tlVehicles}
          tlBookings={tlBookings}
          tlBlocks={tlBlocks}
          companyTimezone={timezone}
          companyId={companyId}
          formVehicles={formVehicles}
          primaryColor={primary}
          pricing={pricing}
          requestOptions={requestOptions}
          initialDates={stayOffer ? { from: stayOffer.pickupDate, to: stayOffer.returnDate } : embed.dates}
          bookingMonths={bookingMonths}
          mode={stayOffer ? "calendar" : embed.mode}
          testToken={testToken}
          locations={locations}
          voucherHref={voucherOptions ? viewHref("voucher") : null}
          sameDayChangeover={sameDayChangeover(settings.pickup_time, settings.dropoff_time)}
        />
        )}

        {/* Footer */}
        <div style={{
          marginTop: 28,
          paddingTop: 12,
          borderTop: "1px solid #e5e5e5",
          fontSize: 11,
          color: "#666",
          textAlign: "center",
        }}>
          {t("poweredBy")}
        </div>
      </div>
    </WidgetAutoHeight>
  );
}
