import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { readGuestToken, guestTokenQuery } from "@/lib/guest/guestAccess";
import type { CheckinData } from "@/lib/guest/checkin";
import CheckinForm from "@/components/guest/CheckinForm";

// Online check-in (migration 106): renter and driver details, filled in from home.
// Opens only with the booking number AND its secret token (guest_get_checkin checks both).

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ token?: string }>;
}

export default async function GuestCheckinPage({ params, searchParams }: PageProps) {
  const { locale, id: codeRaw } = await params;
  const token = readGuestToken((await searchParams).token);
  const code = decodeURIComponent(codeRaw || "").trim();
  const t = await getTranslations({ locale, namespace: "guestCheckin" });
  const tBooking = await getTranslations({ locale, namespace: "guestBooking" });

  const supabase = await createClient();
  const { data: raw } = token
    ? await supabase.rpc("guest_get_checkin", { p_code: code, p_token: token })
    : { data: null };
  const checkin = (raw ?? null) as CheckinData | null;

  if (!checkin || !checkin.enabled || !token) {
    return (
      <div className="surface" style={{ padding: "var(--space-8)" }} data-testid="checkin-not-found">
        <h1 style={{ marginBottom: "var(--space-4)" }}>{tBooking("notFoundTitle")}</h1>
        <p style={{ color: "rgb(var(--muted))" }}>{tBooking("contactUs")}</p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div>
        <Link href={`/${locale}/guest/bookings/${encodeURIComponent(code)}${guestTokenQuery(token)}`}>
          ← {t("back")}
        </Link>
      </div>
      <div className="surface page-surface" style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
        <div>
          <h1 style={{ margin: 0 }}>{t("title")}</h1>
          <p style={{ color: "rgb(var(--text-secondary))", margin: "var(--space-2) 0 0" }}>{t("intro")}</p>
        </div>
        <CheckinForm code={code} token={token} initial={checkin} />
      </div>
    </div>
  );
}
