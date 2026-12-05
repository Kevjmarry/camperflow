import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestQuery, guestBookingArgs } from "@/lib/guest/guestAccess";
import TripPhotosForm from "@/components/guest/TripPhotosForm";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

// Guest portal PR 6a (migration 124): share trip photos with the company, with marketing consent,
// and withdraw that consent. Main guest link only, and only when the company switched it on.

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

interface TripPhotos {
  enabled: boolean;
  open: boolean;
  max: number;
  photos: { id: string; created_at: string; withdrawn_at: string | null }[];
}

export default async function GuestPhotosPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.photos" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code || !token) return notFound;

  const supabase = await createClient();
  const [{ data }, { data: booking }] = await Promise.all([
    supabase.rpc("get_guest_trip_photos", { p_code: code, p_token: token }),
    supabase.rpc("get_guest_booking", guestBookingArgs(code, token)).maybeSingle<{ company_name: string | null }>(),
  ]);
  const p = (data ?? null) as TripPhotos | null;
  if (!p || (!p.enabled && p.photos.length === 0)) return notFound;
  const active = p.photos.filter((x) => !x.withdrawn_at).length;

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
      <section className="surface" data-testid="guest-photos" data-shared={p.photos.length} data-active={active}
        style={{ padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
        <h1 style={{ fontSize: "24px", margin: 0 }}>{t("title")}</h1>
        <p style={{ margin: 0, color: "rgb(var(--muted))" }}>{p.open ? t("intro") : t("closed")}</p>
        {p.photos.length > 0 && (
          <p style={{ margin: 0, fontSize: 14 }} data-testid="photos-status">
            {active > 0 ? t("sharedCount", { count: active }) : t("allWithdrawn")}
          </p>
        )}
        <TripPhotosForm code={code} token={token} locale={locale} companyName={booking?.company_name || t("theCompany")}
          open={p.open} remaining={p.max - p.photos.length} shared={p.photos.length} withdrawn={active === 0} />
      </section>
    </div>
  );
}
