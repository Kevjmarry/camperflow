import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestBookingArgs, guestQuery, guestTokenQuery } from "@/lib/guest/guestAccess";
import type { ReactNode } from "react";
import TripTimeline, { type TripStatus } from "@/components/guest/TripTimeline";
import { packingLists } from "@/lib/guest/packing";
import { hasMileage, insuranceSummary, type TripInfo } from "@/lib/guest/tripInfo";
import MileageCard from "@/components/guest/MileageCard";
import CancellationCard from "@/components/guest/CancellationCard";
import LocationsCard from "@/components/guest/LocationsCard";
import GroupLinkCard from "@/components/guest/GroupLinkCard";
import { tripPack, hasPackContent, PACK_SELECT } from "@/lib/guest/tripPack";
import GuestPushCard from "@/components/guest/GuestPushCard";

// Guest portal PR 1: Park4night store pages (shown only when the company switches it on).
const PARK4NIGHT_IOS = "https://apps.apple.com/app/id430946556";
const PARK4NIGHT_ANDROID = "https://play.google.com/store/apps/details?id=fr.tramb.park4night";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

interface GuestBooking {
  company_id: string | null;
  company_name: string | null;
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  accent_color: string | null;
  status?: string | null; // returned by get_guest_booking
}

const STORAGE_KEY = "camperflow:last_company_theme";

function hexToRgb(hex: string): string {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return "0 0 0";
  return `${parseInt(result[1], 16)} ${parseInt(result[2], 16)} ${parseInt(result[3], 16)}`;
}

function adjustBrightness(hex: string, amount: number): string {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return hex;
  const r = Math.max(0, Math.min(255, parseInt(result[1], 16) + amount));
  const g = Math.max(0, Math.min(255, parseInt(result[2], 16) + amount));
  const b = Math.max(0, Math.min(255, parseInt(result[3], 16) + amount));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

const iconWrap = {
  width: "48px",
  height: "48px",
  borderRadius: "var(--radius-lg)",
  background: "rgb(var(--brand-light))",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const icons: Record<string, ReactNode> = {
  bookingDetails: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M8 7V3m8 4V3M5 21h14a2 2 0 002-2V7H3v12a2 2 0 002 2z" />
      </svg>
    </div>
  ),
  emergency: (
    <div style={{ ...iconWrap, background: "rgb(var(--error) / 0.1)" }}>
      <svg width="24" height="24" stroke="rgb(var(--error))" fill="none">
        <path strokeWidth="2" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
      </svg>
    </div>
  ),
  pickupInfo: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8zM23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" />
      </svg>
    </div>
  ),
  returnInfo: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M9 14l-4-4 4-4M5 10h11a4 4 0 010 8h-1" />
      </svg>
    </div>
  ),
  packing: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M6 7h12l-1 13H7L6 7zm3 0V5a3 3 0 016 0v2" />
      </svg>
    </div>
  ),
  faq: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 22C6.477 22 2 17.523 2 12S6.477 2 12 2s10 4.477 10 10-4.477 10-10 10zm0-6v.01M12 8a2 2 0 00-2 2" />
      </svg>
    </div>
  ),
  help: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 2a10 10 0 100 20A10 10 0 0012 2zm0 14v.01M12 7a3 3 0 013 3c0 1.5-1.5 2.5-2.5 3-.5.25-.5.75-.5 1" />
      </svg>
    </div>
  ),
  slots: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    </div>
  ),
  arrival: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    </div>
  ),
  insurance: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />
      </svg>
    </div>
  ),
  addons: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M12 5v14M5 12h14" />
      </svg>
    </div>
  ),
  report: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M4 21V4m0 0h11l-1.5 4L15 12H4" />
      </svg>
    </div>
  ),
  vehiclePhotos: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M3 8h3l2-3h8l2 3h3v11H3z" />
        <circle cx="12" cy="13" r="3.5" strokeWidth="2" />
      </svg>
    </div>
  ),
  selfReturn: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M15 7a2 2 0 110 4 2 2 0 010-4zm-2 3L4 19v2h3v-2h2v-2h2l2.5-2.5" />
      </svg>
    </div>
  ),
  pack: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M6 9V3h12v6M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v7H6z" />
      </svg>
    </div>
  ),
  photos: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M3 8a2 2 0 012-2h2l2-2h6l2 2h2a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V8zm9 9a4 4 0 100-8 4 4 0 000 8z" />
      </svg>
    </div>
  ),
  feedback: (
    <div style={iconWrap}>
      <svg width="24" height="24" stroke="currentColor" fill="none">
        <path strokeWidth="2" d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
      </svg>
    </div>
  ),
};

export default async function GuestPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const t = await getTranslations({ locale, namespace: "guestDashboard" });

  if (!code) {
    return (
      <div
        className="surface"
        style={{ padding: "var(--space-8)", maxWidth: "600px", margin: "0 auto" }}
      >
        <h1 style={{ marginBottom: "var(--space-4)" }}>{t("noCodeTitle")}</h1>
        <p style={{ color: "rgb(var(--muted))" }}>{t("noCodeMessage")}</p>
      </div>
    );
  }

  const supabase = await createClient();
  const { data: booking } = await supabase
    .rpc("get_guest_booking", guestBookingArgs(code, token))
    .maybeSingle<GuestBooking>();

  // TEMP DEBUG — remove once logo issue is confirmed fixed
  console.log("[GuestPage] RPC branding result:", {
    code,
    company_id: booking?.company_id,
    company_name: booking?.company_name,
    logo_url: booking?.logo_url,
  });

  if (!booking) {
    return (
      <div style={{ maxWidth: "600px", margin: "0 auto" }}>
        <div style={{ marginBottom: "var(--space-4)" }}>
          <Link
            href={`/${locale}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--space-2)",
              fontSize: "14px",
              fontWeight: "500",
              color: "rgb(var(--text-secondary))",
              textDecoration: "none",
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
              <path d="M10 12L6 8L10 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {t("back")}
          </Link>
        </div>
        <div className="surface" style={{ padding: "var(--space-8)" }}>
          <h1 style={{ marginBottom: "var(--space-4)" }}>{t("notFoundTitle")}</h1>
          <p style={{ color: "rgb(var(--muted))" }}>
            {t("notFoundMessage")}{" "}
            <span style={{ fontFamily: "monospace", fontWeight: "600", color: "rgb(var(--text))" }}>{code}</span>{" "}
            {t("notFoundMessageEnd")}
          </p>
          <p style={{ marginTop: "var(--space-4)", fontSize: "13px", color: "rgb(var(--muted))" }}>
            {t("notFoundHint")}
          </p>
        </div>
      </div>
    );
  }

  const hasTheme =
    !!booking?.company_id &&
    !!booking?.company_name &&
    !!booking?.primary_color &&
    !!booking?.secondary_color &&
    !!booking?.accent_color;

  const themeObj = hasTheme
    ? {
        id: booking!.company_id as string,
        name: booking!.company_name as string,
        logo_url: booking!.logo_url ?? null,
        primary_color: booking!.primary_color as string,
        secondary_color: booking!.secondary_color as string,
        accent_color: booking!.accent_color as string,
      }
    : null;

  const themeStyleTag = themeObj
    ? `
:root{
  --brand:${hexToRgb(themeObj.primary_color)};
  --brand-hover:${hexToRgb(adjustBrightness(themeObj.primary_color, -20))};
  --brand-light:${hexToRgb(adjustBrightness(themeObj.primary_color, 200))};
  --brand-2:${hexToRgb(themeObj.secondary_color)};
  --accent:${hexToRgb(themeObj.accent_color)};
}
`
    : "";

  const themeScript = themeObj
    ? `
try{
  var _t=${JSON.stringify(themeObj).replace(/</g, '\\u003c')};
  localStorage.setItem(${JSON.stringify(STORAGE_KEY)},JSON.stringify(_t));
  var _r=document.documentElement;
  _r.style.setProperty("--brand","${hexToRgb(themeObj.primary_color)}");
  _r.style.setProperty("--brand-hover","${hexToRgb(adjustBrightness(themeObj.primary_color, -20))}");
  _r.style.setProperty("--brand-light","${hexToRgb(adjustBrightness(themeObj.primary_color, 200))}");
  _r.style.setProperty("--brand-2","${hexToRgb(themeObj.secondary_color)}");
  _r.style.setProperty("--accent","${hexToRgb(themeObj.accent_color)}");
}catch(_e){}
`
    : "";

  // Guest portal PR 1: trip timeline (token-checked, migration 110) and the packing list.
  const tp = await getTranslations({ locale, namespace: "guestPortal" });
  // Guest portal PR 4 (migration 122): the "Pickup and return time" card when the company has slots.
  // Guest portal PR 5 (migration 123): problem / out-of-hours return / lost & found, when open.
  // Guest portal PR 6a: trip pack (company content) and trip photos (migration 124) cards.
  // Guest portal PR 6b (migration 125): "book again" offer after a finished trip.
  // Guest portal PRs 2 and 3 (migrations 120, 121): trip info, and the "Add extras" card when offered.
  const [{ data: tripRaw }, { data: contentRaw }, { data: slotsRaw }, { data: reportsRaw }, { data: photosRaw }, { data: rebookRaw }, { data: addonsRaw }, { data: infoRaw }, { data: paysRaw }] = await Promise.all([
    supabase.rpc("get_guest_trip_status", { p_code: code, p_token: token ?? "00000000-0000-0000-0000-000000000000" }),
    booking.company_id
      ? supabase.from("company_settings").select(`${PACK_SELECT}, company_timezone`).eq("id", booking.company_id).maybeSingle()
      : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_slots", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_reports", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_trip_photos", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_rebook", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_addon_options", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    supabase.rpc("get_guest_trip_info", { p_code: code, p_token: token ?? "00000000-0000-0000-0000-000000000000" }),
    token ? supabase.rpc("get_guest_payments", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
  ]);
  const rebook = rebookRaw as { available?: boolean; company_id?: string; percent?: number; valid_until?: string; used?: boolean; rebook_code?: string } | null;
  const photos = photosRaw as { enabled?: boolean; open?: boolean; photos?: unknown[] } | null;
  const showPhotos = !!photos && ((photos.enabled && photos.open) || (photos.photos?.length ?? 0) > 0);
  const hasPack = hasPackContent(tripPack(contentRaw as Record<string, unknown> | null, locale));
  const reports = reportsRaw as { problem_open?: boolean; lost_open?: boolean; self_return_open?: boolean; pickup_photos_open?: boolean; return_photos_open?: boolean; reports?: unknown[] } | null;
  const showReport = !!reports && (reports.problem_open || reports.lost_open || (reports.reports?.length ?? 0) > 0);
  const slotsEnabled = (slotsRaw as { enabled?: boolean } | null)?.enabled === true;
  const addonsEnabled = (addonsRaw as { enabled?: boolean } | null)?.enabled === true;
  const info = (infoRaw ?? null) as TripInfo | null;
  const isOwner = info?.access === "owner";
  const hasInsurance = insuranceSummary(contentRaw as Parameters<typeof insuranceSummary>[0], locale).length > 0;
  const tripStatus = tripRaw as (TripStatus & { park4night: boolean }) | null;
  // "Balance invoice sent" only while the balance is still open: not once it is paid (demo audit 2026-12-28).
  const balanceRows = (((paysRaw as { payments?: { kind?: string; status?: string }[] } | null)?.payments) ?? []).filter((p) => p.kind === "balance" || p.kind === "full");
  const balancePaid = balanceRows.length > 0 && balanceRows.every((p) => p.status === "paid");
  const trip = tripStatus && balancePaid ? { ...tripStatus, invoice_sent: false } : tripStatus;
  const packing = packingLists(contentRaw as Parameters<typeof packingLists>[0], locale);
  const hasPacking = packing.inVan.length > 0 || packing.bring.length > 0;

  const cards: { key: string; functional: boolean; href: string }[] = [
    { key: "bookingDetails", functional: true, href: `/${locale}/guest/bookings/${code}${guestTokenQuery(token)}` },
    ...(slotsEnabled ? [{ key: "slots", functional: true, href: `/${locale}/guest/slots?${guestQuery(code, token)}` }] : []),
    ...(reports?.pickup_photos_open || reports?.return_photos_open ? [{ key: "vehiclePhotos", functional: true, href: `/${locale}/guest/report?${guestQuery(code, token)}#vehicle-photos` }] : []),
    ...(reports?.self_return_open ? [{ key: "selfReturn", functional: true, href: `/${locale}/guest/report?${guestQuery(code, token)}#self-return` }] : []),
    ...(showReport ? [{ key: "report", functional: true, href: `/${locale}/guest/report?${guestQuery(code, token)}` }] : []),
    { key: "pickupInfo",     functional: true, href: `/${locale}/guest/pickup?${guestQuery(code, token)}` },
    { key: "returnInfo",     functional: true, href: `/${locale}/guest/return?${guestQuery(code, token)}` },
    ...(addonsEnabled ? [{ key: "addons", functional: true, href: `/${locale}/guest/addons?${guestQuery(code, token)}` }] : []),
    ...(isOwner && info?.arrival_enabled ? [{ key: "arrival", functional: true, href: `/${locale}/guest/arrival?${guestQuery(code, token)}` }] : []),
    ...(hasPacking ? [{ key: "packing", functional: true, href: `/${locale}/guest/packing?${guestQuery(code, token)}` }] : []),
    { key: "faq",            functional: true, href: `/${locale}/guest/faq?${guestQuery(code, token)}` },
    ...(hasPack ? [{ key: "pack", functional: true, href: `/${locale}/guest/pack?${guestQuery(code, token)}` }] : []),
    ...(showPhotos ? [{ key: "photos", functional: true, href: `/${locale}/guest/photos?${guestQuery(code, token)}` }] : []),
    { key: "help",           functional: true, href: `/${locale}/guest/help?${guestQuery(code, token)}` },
    { key: "emergency",      functional: true, href: `/${locale}/guest/emergency?${guestQuery(code, token)}` },
    ...(hasInsurance ? [{ key: "insurance", functional: true, href: `/${locale}/guest/emergency?${guestQuery(code, token)}#insurance` }] : []),
  ];

  return (
    <div className="gp-wrap" data-testid="guest-dashboard" data-access={info?.access ?? ""}>
      <style>{`
        .gp-wrap { max-width: 900px; margin: 0 auto; }
        .gp-strip { padding: var(--space-3) var(--space-4); margin-bottom: var(--space-5); gap: var(--space-3); }
        .gp-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-3); }
        .gp-card { padding: var(--space-4); min-width: 0; overflow-wrap: break-word; hyphens: auto; }
        @media (min-width: 480px) {
          .gp-grid { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
        }
        @media (min-width: 768px) {
          .gp-strip { padding: var(--space-4) var(--space-6); margin-bottom: var(--space-8); gap: var(--space-6); }
          .gp-grid { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--space-4); }
          .gp-card { padding: var(--space-6); }
        }
      `}</style>
      {themeObj && (
        <>
          <style dangerouslySetInnerHTML={{ __html: themeStyleTag }} />
          <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        </>
      )}

      <div className="surface page-surface">

      {/* Header */}
      <div style={{ marginBottom: "var(--space-5)" }}>
        <h1 style={{ color: "rgb(var(--text))" }}>{t("title")}</h1>
        <p style={{ marginTop: "var(--space-2)", color: "rgb(var(--muted))" }}>{t("subtitle")}</p>
      </div>

      {/* Booking summary strip */}
      <div
        className="surface gp-strip"
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <div>
          <p
            style={{
              fontSize: "12px",
              fontWeight: "500",
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              color: "rgb(var(--text-secondary))",
              marginBottom: "var(--space-1)",
            }}
          >
            {t("summaryCode")}
          </p>
          <p style={{ fontFamily: "monospace", fontWeight: "600", fontSize: "18px", color: "rgb(var(--text))" }}>
            {code}
          </p>
        </div>
        <span
          style={{
            background: "rgb(var(--brand-light))",
            color: "rgb(var(--brand))",
            padding: "var(--space-2) var(--space-4)",
            borderRadius: "var(--radius-xl)",
            fontSize: "14px",
            fontWeight: "500",
          }}
        >
          {info?.access === "group" ? tp("groupLink.badge") : t("guestAccess")}
        </span>
        {/* No calendar entry for a cancelled booking (the .ics link answers 404 for it). */}
        {booking.status !== "cancelled" && (
          <a
            href={`/api/guest/calendar?${guestQuery(code, token)}&lang=${locale}`}
            data-testid="guest-add-calendar"
            className="btn btn-secondary"
            style={{ marginLeft: "auto" }}
          >
            {tp("calendar.button")}
          </a>
        )}
      </div>

      {/* Audit 2026-12-27: a cancelled booking says so; no trip steps or actions to take. */}
      {booking.status === "cancelled" && (
        <div className="surface" data-testid="guest-cancelled-banner" role="status"
          style={{ padding: "var(--space-4)", marginBottom: "var(--space-4)", borderLeft: "4px solid rgb(var(--danger))", color: "rgb(var(--text))" }}>
          {t("cancelledBanner")}
        </div>
      )}

      {trip && booking.status !== "cancelled" && (
        <TripTimeline
          status={trip}
          labels={{
            title: tp("timeline.title"),
            next: tp("timeline.next"),
            invoiceSent: tp("timeline.invoiceSent"),
            steps: {
              booked: tp("timeline.steps.booked"),
              checkedIn: tp("timeline.steps.checkedIn"),
              contractSigned: tp("timeline.steps.contractSigned"),
              pickedUp: tp("timeline.steps.pickedUp"),
              returned: tp("timeline.steps.returned"),
            },
          }}
        />
      )}

      {/* Push notifications PR 4: trip reminders on this device (main guest link only). */}
      {token && booking.status !== "cancelled" && <GuestPushCard code={code} token={token} locale={locale} />}

      {/* Card grid */}
      {booking.status !== "cancelled" && <div className="gp-grid">
        {cards.map(({ key, functional, href }) => {
          if (functional) {
            return (
              <Link
                key={key}
                href={href}
                data-testid={`guest-card-${key}`}
                className="surface gp-card"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--space-3)",
                  textDecoration: "none",
                  cursor: "pointer",
                }}
              >
                {icons[key]}
                <div>
                  <h3 style={{ fontSize: "18px", marginBottom: "var(--space-1)", color: "rgb(var(--text))" }}>
                    {t(`cards.${key}`)}
                  </h3>
                </div>
              </Link>
            );
          }

          return (
            <div
              key={key}
              className="surface gp-card"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-3)",
                opacity: 0.5,
                cursor: "not-allowed",
                position: "relative",
              }}
            >
              <span
                style={{
                  position: "absolute",
                  top: "var(--space-3)",
                  right: "var(--space-3)",
                  background: "rgb(var(--warning) / 0.15)",
                  color: "rgb(var(--warning))",
                  fontSize: "11px",
                  fontWeight: "600",
                  padding: "2px 8px",
                  borderRadius: "var(--radius-xl)",
                }}
              >
                {t("comingSoon")}
              </span>
              {icons[key]}
              <div>
                <h3 style={{ fontSize: "18px", marginBottom: "var(--space-1)", color: "rgb(var(--text))" }}>
                  {t(`cards.${key}`)}
                </h3>
              </div>
            </div>
          );
        })}
      </div>}

      {rebook?.available && (
        <section className="surface" data-testid="guest-rebook" data-used={rebook.used ? "true" : "false"} style={{ padding: "var(--space-4)", marginTop: "var(--space-5)" }}>
          <h3 style={{ fontSize: "18px", marginBottom: "var(--space-1)" }}>{tp("rebook.title", { percent: Number(rebook.percent) })}</h3>
          <p style={{ color: "rgb(var(--muted))", fontSize: "14px", marginBottom: "var(--space-3)" }}>
            {rebook.used
              ? tp("rebook.used")
              : tp("rebook.text", { date: new Date(rebook.valid_until ?? "").toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone: ((contentRaw as { company_timezone?: string | null } | null)?.company_timezone) || "UTC" }) })}
          </p>
          {!rebook.used && (
            <a className="btn btn-primary" data-testid="guest-rebook-link"
              href={`/${locale}/widget/${rebook.company_id}?rebook=${rebook.rebook_code}`} target="_blank" rel="noopener noreferrer">
              {tp("rebook.button")}
            </a>
          )}
        </section>
      )}

      {trip?.park4night && (
        <section className="surface" data-testid="guest-park4night" style={{ padding: "var(--space-4)", marginTop: "var(--space-5)" }}>
          <h3 style={{ fontSize: "18px", marginBottom: "var(--space-1)" }}>{tp("park4night.title")}</h3>
          <p style={{ color: "rgb(var(--muted))", fontSize: "14px", marginBottom: "var(--space-3)" }}>{tp("park4night.text")}</p>
          <div style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap" }}>
            <a className="btn btn-secondary" href={PARK4NIGHT_IOS} target="_blank" rel="noopener noreferrer" data-testid="park4night-ios">App Store</a>
            <a className="btn btn-secondary" href={PARK4NIGHT_ANDROID} target="_blank" rel="noopener noreferrer" data-testid="park4night-android">Google Play</a>
          </div>
        </section>
      )}

      {info && hasMileage(info.mileage) && <MileageCard mileage={info.mileage} locale={locale} />}
      {info?.locations && <LocationsCard locations={info.locations} locale={locale} />}
      {info?.cancellation && info.cancellation.length > 0 && <CancellationCard tiers={info.cancellation} locale={locale} currency={info.mileage?.currency || "EUR"} />}

      {isOwner && token && <GroupLinkCard code={code} token={token} locale={locale} initialToken={info?.group_token ?? null} />}

      </div>
    </div>
  );
}
