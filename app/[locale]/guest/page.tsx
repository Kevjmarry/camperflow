import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestBookingArgs, guestQuery, guestTokenQuery } from "@/lib/guest/guestAccess";
import type { ReactNode } from "react";
import TripTimeline, { type TripStatus } from "@/components/guest/TripTimeline";
import { packingLists } from "@/lib/guest/packing";
import { hasMileage, insuranceSummary, type TripInfo } from "@/lib/guest/tripInfo";
import MileageCard from "@/components/guest/MileageCard";
import GroupLinkCard from "@/components/guest/GroupLinkCard";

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
  var _t=${JSON.stringify(themeObj)};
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
  // Guest portal PRs 2 and 3 (migrations 120, 121): trip info, and the "Add extras" card when offered.
  const [{ data: tripRaw }, { data: contentRaw }, { data: addonsRaw }, { data: infoRaw }] = await Promise.all([
    supabase.rpc("get_guest_trip_status", { p_code: code, p_token: token ?? "00000000-0000-0000-0000-000000000000" }),
    booking.company_id
      ? supabase.from("company_settings").select("included_items, guest_content_i18n").eq("id", booking.company_id).maybeSingle()
      : Promise.resolve({ data: null }),
    token ? supabase.rpc("get_guest_addon_options", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
    supabase.rpc("get_guest_trip_info", { p_code: code, p_token: token ?? "00000000-0000-0000-0000-000000000000" }),
  ]);
  const addonsEnabled = (addonsRaw as { enabled?: boolean } | null)?.enabled === true;
  const info = (infoRaw ?? null) as TripInfo | null;
  const isOwner = info?.access === "owner";
  const hasInsurance = insuranceSummary(contentRaw, locale).length > 0;
  const trip = tripRaw as (TripStatus & { park4night: boolean }) | null;
  const packing = packingLists(contentRaw, locale);
  const hasPacking = packing.inVan.length > 0 || packing.bring.length > 0;

  const cards: { key: string; functional: boolean; href: string }[] = [
    { key: "bookingDetails", functional: true, href: `/${locale}/guest/bookings/${code}${guestTokenQuery(token)}` },
    { key: "pickupInfo",     functional: true, href: `/${locale}/guest/pickup?${guestQuery(code, token)}` },
    { key: "returnInfo",     functional: true, href: `/${locale}/guest/return?${guestQuery(code, token)}` },
    ...(addonsEnabled ? [{ key: "addons", functional: true, href: `/${locale}/guest/addons?${guestQuery(code, token)}` }] : []),
    ...(isOwner && info?.arrival_enabled ? [{ key: "arrival", functional: true, href: `/${locale}/guest/arrival?${guestQuery(code, token)}` }] : []),
    ...(hasPacking ? [{ key: "packing", functional: true, href: `/${locale}/guest/packing?${guestQuery(code, token)}` }] : []),
    { key: "faq",            functional: true, href: `/${locale}/guest/faq?${guestQuery(code, token)}` },
    { key: "help",           functional: true, href: `/${locale}/guest/help?${guestQuery(code, token)}` },
    { key: "emergency",      functional: true, href: `/${locale}/guest/emergency?${guestQuery(code, token)}` },
    ...(hasInsurance ? [{ key: "insurance", functional: true, href: `/${locale}/guest/emergency?${guestQuery(code, token)}#insurance` }] : []),
  ];

  return (
    <div className="gp-wrap" data-testid="guest-dashboard" data-access={info?.access ?? ""}>
      <style>{`
        .gp-wrap { max-width: 900px; margin: 0 auto; }
        .gp-strip { padding: var(--space-3) var(--space-4); margin-bottom: var(--space-5); gap: var(--space-3); }
        .gp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); }
        .gp-card { padding: var(--space-4); }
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
        <a
          href={`/api/guest/calendar?${guestQuery(code, token)}&lang=${locale}`}
          data-testid="guest-add-calendar"
          className="btn btn-secondary"
          style={{ marginLeft: "auto" }}
        >
          {tp("calendar.button")}
        </a>
      </div>

      {trip && (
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

      {/* Card grid */}
      <div className="gp-grid">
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
      </div>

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

      {isOwner && token && <GroupLinkCard code={code} token={token} locale={locale} initialToken={info?.group_token ?? null} />}

      </div>
    </div>
  );
}
