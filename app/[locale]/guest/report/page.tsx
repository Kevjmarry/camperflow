import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestQuery, guestBookingArgs } from "@/lib/guest/guestAccess";
import type { GuestReportsResult } from "@/lib/guest/reports";
import GuestReportForm from "@/components/guest/GuestReportForm";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

// Guest portal PR 5 (migration 123): report a problem, out-of-hours return (only when the company
// switched it on and wrote key-box instructions, on return day) and lost & found, plus the guest's
// sent reports with the company's reply. Main guest link only; otherwise "not found".

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

export default async function GuestReportPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.reports" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code || !token) return notFound;

  const supabase = await createClient();
  const [{ data }, { data: booking }] = await Promise.all([
    supabase.rpc("get_guest_reports", { p_code: code, p_token: token }),
    supabase.rpc("get_guest_booking", guestBookingArgs(code, token)).maybeSingle<{ company_id: string | null }>(),
  ]);
  const r = (data ?? null) as GuestReportsResult | null;
  if (!r) return notFound;

  const section: React.CSSProperties = { padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-3)" };
  // Sent times in the company's time zone (the server runs in UTC).
  let timeZone = "UTC";
  if (booking?.company_id) {
    const { data: s } = await supabase.from("company_settings").select("company_timezone").eq("id", booking.company_id).maybeSingle();
    timeZone = (s as { company_timezone?: string | null } | null)?.company_timezone || "UTC";
  }
  const date = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  const nothing = !r.problem_open && !r.lost_open && !r.self_return_open && !r.pickup_photos_open && !r.return_photos_open;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", maxWidth: "700px", margin: "0 auto" }}>
      <div>
        <Link
          href={`/${locale}/guest?${guestQuery(code, token)}`}
          style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", fontWeight: "500", color: "rgb(var(--text-secondary))", textDecoration: "none" }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d="M10 12L6 8L10 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {t("back")}
        </Link>
      </div>
      <div>
        <h1 style={{ fontSize: "24px", marginBottom: "var(--space-2)" }}>{t("title")}</h1>
        {r.phone && (
          <p style={{ margin: 0, color: "rgb(var(--muted))" }}>
            {t("urgentCall")}{" "}
            <a href={`tel:${r.phone.replace(/\s+/g, "")}`} data-testid="report-call">{r.phone}</a>
          </p>
        )}
      </div>

      {(["pickup_photos", "return_photos"] as const).filter((k) => r[`${k}_open`]).map((k) => (
        <section key={k} id="vehicle-photos" className="surface" data-testid={`report-${k}`} style={section}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t(`vehiclePhotos.${k}.title`)}</h2>
          <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--muted))" }}>{t(`vehiclePhotos.${k}.intro`)}</p>
          <GuestReportForm code={code} token={token} kind={k} />
        </section>
      ))}

      {r.self_return_open && (
        <section id="self-return" className="surface" data-testid="report-self-return" style={section}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t("selfReturnTitle")}</h2>
          <div data-testid="report-self-return-instructions"
            style={{ whiteSpace: "pre-wrap", padding: "var(--space-3)", borderRadius: "var(--radius)", background: "rgb(var(--brand-light))" }}>
            {r.self_return_instructions}
          </div>
          <GuestReportForm code={code} token={token} kind="self_return" />
        </section>
      )}

      {r.problem_open && (
        <section className="surface" data-testid="report-problem" style={section}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t("problemTitle")}</h2>
          <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--muted))" }}>{t("problemIntro")}</p>
          <GuestReportForm code={code} token={token} kind="problem" />
        </section>
      )}

      {r.lost_open && (
        <section className="surface" data-testid="report-lost" style={section}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t("lostTitle")}</h2>
          <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--muted))" }}>{t("lostIntro")}</p>
          <GuestReportForm code={code} token={token} kind="lost_item" />
        </section>
      )}

      {nothing && r.reports.length === 0 && (
        <p data-testid="report-nothing" className="surface" style={{ ...section, margin: 0 }}>{t("nothingNow")}</p>
      )}

      {r.reports.length > 0 && (
        <section className="surface" data-testid="report-list" style={section}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t("sentTitle")}</h2>
          {r.reports.map((rep) => (
            <div key={rep.id} data-testid="report-item" data-kind={rep.kind} data-status={rep.status}
              style={{ borderTop: "1px solid rgb(var(--border))", paddingTop: "var(--space-3)", display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <strong>{t(`kinds.${rep.kind}`)}</strong>
                <span style={{ fontSize: 13 }}>{t(`statuses.${rep.status}`)}</span>
              </div>
              <span style={{ fontSize: 13, color: "rgb(var(--muted))" }}>
                {date(rep.created_at)}{rep.photo_count > 0 ? ` · ${t("photoCount", { count: rep.photo_count })}` : ""}
              </span>
              {typeof rep.details.description === "string" && <span style={{ fontSize: 14 }}>{rep.details.description}</span>}
              {rep.staff_reply && (
                <span data-testid="report-reply" style={{ fontSize: 14, padding: "var(--space-2)", background: "rgb(var(--brand-light))", borderRadius: "var(--radius)" }}>
                  {t("reply")}: {rep.staff_reply}
                </span>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
