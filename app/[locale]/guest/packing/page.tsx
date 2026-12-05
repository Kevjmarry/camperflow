import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestBookingArgs, guestQuery } from "@/lib/guest/guestAccess";
import { packingLists } from "@/lib/guest/packing";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

// Guest portal PR 1: packing list — what is already in the van and what to bring yourself.
// Only with the booking's secret guest token.

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

export default async function GuestPackingPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const supabase = await createClient();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.packing" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code) return notFound;

  const { data: booking } = await supabase
    .rpc("get_guest_booking", guestBookingArgs(code, token))
    .maybeSingle<{ company_id: string | null }>();
  if (!booking?.company_id) return notFound;

  const { data: settings } = await supabase
    .from("company_settings")
    .select("included_items, guest_content_i18n")
    .eq("id", booking.company_id)
    .maybeSingle();
  const { inVan, bring } = packingLists(settings, locale);

  const list = (title: string, items: string[], testId: string) =>
    items.length > 0 && (
      <section className="surface" data-testid={testId} style={{ padding: "var(--space-5)" }}>
        <h2 style={{ fontSize: "18px", marginBottom: "var(--space-3)" }}>{title}</h2>
        <ul style={{ margin: 0, paddingLeft: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          {items.map((item, i) => <li key={i}>{item}</li>)}
        </ul>
      </section>
    );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <div>
        <Link
          href={`/${locale}/guest?${guestQuery(code, token)}`}
          style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", fontWeight: "500", color: "rgb(var(--text-secondary))", textDecoration: "none" }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d="M10 12L6 8L10 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {tBooking("back")}
        </Link>
      </div>
      <div className="surface page-surface" style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
        <h1>{t("title")}</h1>
        {inVan.length === 0 && bring.length === 0 && (
          <p style={{ color: "rgb(var(--muted))" }}>{t("empty")}</p>
        )}
        {list(t("inVan"), inVan, "packing-in-van")}
        {list(t("bring"), bring, "packing-bring")}
      </div>
    </div>
  );
}
