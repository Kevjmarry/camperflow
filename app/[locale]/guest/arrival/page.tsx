import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestQuery } from "@/lib/guest/guestAccess";
import type { TripInfo } from "@/lib/guest/tripInfo";
import ArrivalForm from "@/components/guest/ArrivalForm";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

// Guest portal PR 2 (migration 120): arrival details. Only with the main guest link and only when
// the company switched the form on; co-driver links and wrong tokens see "not found".

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

export default async function GuestArrivalPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.arrival" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code || !token) return notFound;

  const supabase = await createClient();
  const { data } = await supabase.rpc("get_guest_trip_info", { p_code: code, p_token: token });
  const info = (data ?? null) as TripInfo | null;
  if (!info || info.access !== "owner" || !info.arrival_enabled) return notFound;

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
      <section className="surface" style={{ padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div>
          <h1 style={{ fontSize: "24px", marginBottom: "var(--space-2)" }}>{t("title")}</h1>
          <p style={{ color: "rgb(var(--muted))", margin: 0 }}>{t("intro")}</p>
        </div>
        <ArrivalForm code={code} token={token} initial={info.arrival} locked={info.arrival_locked} />
      </section>
    </div>
  );
}
