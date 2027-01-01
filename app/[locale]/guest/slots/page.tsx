import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestQuery, guestBookingArgs } from "@/lib/guest/guestAccess";
import type { GuestSlotsResult } from "@/lib/guest/slots";
import SlotPicker from "@/components/guest/SlotPicker";
import { getTranslations } from "next-intl/server";
import GuestCancelledNotice from "@/components/guest/GuestCancelledNotice";
import Link from "next/link";

// Guest portal PR 4 (migration 122): choose the pickup and return time from the company's slots.
// Main guest link only, and only when the company has slots; otherwise "not found".

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ code?: string; token?: string }>;
}

export default async function GuestSlotsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || "").trim();
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });
  const t = await getTranslations({ locale, namespace: "guestPortal.slots" });

  const notFound = (
    <div className="surface" data-testid="guest-not-found" style={{ padding: "var(--space-8)" }}>
      <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
      <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
    </div>
  );
  if (!code || !token) return notFound;

  const supabase = await createClient();
  const { data: booking } = await supabase.rpc("get_guest_booking", guestBookingArgs(code, token)).maybeSingle<{ status: string | null }>();
  if (booking?.status === "cancelled") return <GuestCancelledNotice locale={locale} code={code} token={token} />;
  const { data } = await supabase.rpc("get_guest_slots", { p_code: code, p_token: token });
  const slots = (data ?? null) as GuestSlotsResult;
  if (!slots || !slots.enabled) return notFound;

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
        <p style={{ color: "rgb(var(--muted))", margin: 0 }}>{t("intro", { hours: slots.deadline_hours })}</p>
      </div>
      <SlotPicker code={code} token={token} kind="pickup" day={slots.pickup} phone={slots.phone} locale={locale} />
      <SlotPicker code={code} token={token} kind="return" day={slots.return} phone={slots.phone} locale={locale} />
    </div>
  );
}
