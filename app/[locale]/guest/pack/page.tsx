import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestBookingArgs, guestQuery } from "@/lib/guest/guestAccess";
import { tripPack, hasPackContent, PACK_SELECT } from "@/lib/guest/tripPack";
import { guestTextFiller } from "@/lib/guest/guestTextFill";
import PrintButton from "@/components/guest/PrintButton";
import { getTranslations } from "next-intl/server";
import GuestCancelledNotice from "@/components/guest/GuestCancelledNotice";
import Link from "next/link";
import { guestCompanyContacts } from "@/lib/guest/companyContacts";

// Guest portal PR 6a: the trip pack. Everything the company wrote for this trip on one page, laid
// out for printing or "Save as PDF", so guests have it without signal. No service-worker cache.
// Any valid guest link (the content is the same for co-drivers); the key-box instructions come
// from get_guest_reports() and so only reach the main link, on return day. Empty sections hide.

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

interface GuestBooking {
  company_id: string | null;
  company_name: string | null;
  pickup_at: string | null;
  return_at: string | null;
  status?: string | null;
}

interface Emergency {
  emergency_accident_phone_primary: string | null;
  emergency_accident_phone_secondary: string | null;
  emergency_breakdown_phone_primary: string | null;
  emergency_breakdown_phone_secondary: string | null;
}

export default async function GuestPackPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.pack" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code) return notFound;

  const supabase = await createClient();
  const { data: booking } = await supabase.rpc("get_guest_booking", guestBookingArgs(code, token)).maybeSingle<GuestBooking>();
  if (!booking?.company_id) return notFound;
  if (booking.status === "cancelled") return <GuestCancelledNotice locale={locale} code={code} token={token} />;

  const [{ data: settings }, { data: emergencyRaw }, { data: reportsRaw }] = await Promise.all([
    supabase.from("company_settings").select(`${PACK_SELECT}, company_timezone`).eq("id", booking.company_id).maybeSingle(),
    // Audit 2026-12-27: phones come with the booking's secret token (migration 230), no longer public.
    guestCompanyContacts(supabase, booking.company_id, code, token).then((data) => ({ data: data as Emergency | null })),
    token ? supabase.rpc("get_guest_reports", { p_code: code, p_token: token }) : Promise.resolve({ data: null }),
  ]);
  const pack = tripPack(settings as Record<string, unknown> | null, locale);
  // Item 31: live placeholders filled from the company's settings; a text left empty is dropped.
  const fill = await guestTextFiller(supabase, booking.company_id, locale, { code, token });
  pack.texts = pack.texts.map((x) => ({ ...x, text: fill(x.text) })).filter((x) => x.text.trim());
  if (!hasPackContent(pack)) return notFound;
  const keyBox = (reportsRaw as { self_return_instructions?: string | null } | null)?.self_return_instructions ?? null;
  const e = emergencyRaw;
  const phones = [
    { label: t("accident"), nums: [e?.emergency_accident_phone_primary, e?.emergency_accident_phone_secondary] },
    { label: t("breakdown"), nums: [e?.emergency_breakdown_phone_primary, e?.emergency_breakdown_phone_secondary] },
  ].map((p) => ({ ...p, nums: p.nums.filter((n): n is string => !!n && !!n.trim()) })).filter((p) => p.nums.length > 0);

  const dateLocale = locale === "de" ? "de-DE" : locale === "sk" ? "sk-SK" : locale === "pl" ? "pl-PL" : locale === "cs" ? "cs-CZ" : "en-GB";
  // Times in the company's time zone (the server runs in UTC).
  const timeZone = ((settings as { company_timezone?: string | null } | null)?.company_timezone) || "UTC";
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(dateLocale, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone }) : "–");
  const h2: React.CSSProperties = { fontSize: 18, margin: "0 0 var(--space-2)" };
  const block: React.CSSProperties = { breakInside: "avoid", pageBreakInside: "avoid" };
  const pre: React.CSSProperties = { whiteSpace: "pre-wrap", margin: 0, lineHeight: 1.55, fontSize: 14 };

  return (
    <div style={{ maxWidth: "760px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <style>{`
        @media print {
          .gp-noprint, body > header, body > nav, body > footer { display: none !important; }
          body { background: #fff !important; }
          .gp-pack { box-shadow: none !important; border: 0 !important; padding: 0 !important; }
        }
      `}</style>
      <div className="gp-noprint" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
        <Link
          href={`/${locale}/guest?${guestQuery(code, token)}`}
          style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", fontWeight: "500", color: "rgb(var(--text-secondary))", textDecoration: "none" }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d="M10 12L6 8L10 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {t("back")}
        </Link>
        <PrintButton label={t("print")} />
      </div>
      <p className="gp-noprint" style={{ margin: 0, fontSize: 14, color: "rgb(var(--muted))" }}>{t("hint")}</p>

      <article className="surface gp-pack" data-testid="guest-pack" style={{ padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
        <div>
          <h1 style={{ fontSize: 24, margin: 0 }}>{t("title", { company: booking.company_name ?? "" })}</h1>
          <p style={{ margin: "var(--space-1) 0 0", fontFamily: "monospace" }}>{code}</p>
        </div>

        <section style={block} data-testid="pack-dates">
          <h2 style={h2}>{t("dates")}</h2>
          <p style={{ ...pre, whiteSpace: "normal" }}>{t("pickup")}: {when(booking.pickup_at)}<br />{t("return")}: {when(booking.return_at)}</p>
          {(pack.phone || pack.whatsapp) && (
            <p style={{ ...pre, marginTop: "var(--space-2)" }}>
              {pack.phone && <>{t("phone")}: {pack.phone}</>}{pack.phone && pack.whatsapp ? " · " : ""}{pack.whatsapp && <>WhatsApp: {pack.whatsapp}</>}
            </p>
          )}
        </section>

        {phones.length > 0 && (
          <section style={block} data-testid="pack-emergency">
            <h2 style={h2}>{t("emergency")}</h2>
            {phones.map((p) => <p key={p.label} style={pre}>{p.label}: {p.nums.join(" / ")}</p>)}
          </section>
        )}

        {keyBox && (
          <section style={block} data-testid="pack-keybox">
            <h2 style={h2}>{t("keyBox")}</h2>
            <p style={pre}>{keyBox}</p>
          </section>
        )}

        {pack.texts.map(({ field, text }) => (
          <section key={field} style={block} data-testid={`pack-${field}`}>
            <h2 style={h2}>{t(`sections.${field}`)}</h2>
            <p style={pre}>{text}</p>
          </section>
        ))}

        {(pack.inVan.length > 0 || pack.bring.length > 0) && (
          <section style={block} data-testid="pack-packing">
            <h2 style={h2}>{t("packing")}</h2>
            {pack.inVan.length > 0 && <><strong style={{ fontSize: 14 }}>{t("inVan")}</strong><ul style={{ margin: "4px 0 8px", paddingLeft: 20, fontSize: 14 }}>{pack.inVan.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
            {pack.bring.length > 0 && <><strong style={{ fontSize: 14 }}>{t("bring")}</strong><ul style={{ margin: "4px 0 0", paddingLeft: 20, fontSize: 14 }}>{pack.bring.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
          </section>
        )}

        {pack.faq.length > 0 && (
          <section data-testid="pack-faq">
            <h2 style={h2}>{t("faq")}</h2>
            {pack.faq.map((f, i) => (
              <div key={i} style={{ ...block, marginBottom: "var(--space-3)" }}>
                <strong style={{ fontSize: 14 }}>{f.question}</strong>
                <p style={pre}>{f.answer}</p>
              </div>
            ))}
          </section>
        )}
      </article>
    </div>
  );
}
