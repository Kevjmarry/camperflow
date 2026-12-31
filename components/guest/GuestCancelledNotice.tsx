import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guestQuery } from "@/lib/guest/guestAccess";

// Migration 238: a guest sub-page (pickup, return, pack list, slots) of a cancelled booking shows
// the same notice as the main guest page instead of its instructions.
export default async function GuestCancelledNotice({ locale, code, token }: { locale: string; code: string; token: string | null }) {
  const t = await getTranslations({ locale, namespace: "guestDashboard" });
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", maxWidth: "700px", margin: "0 auto" }}>
      <div className="surface" data-testid="guest-cancelled-banner" role="status"
        style={{ padding: "var(--space-4)", borderLeft: "4px solid rgb(var(--danger))", color: "rgb(var(--text))" }}>
        {t("cancelledBanner")}
      </div>
      <Link href={`/${locale}/guest?${guestQuery(code, token)}`} data-testid="guest-cancelled-back"
        style={{ fontSize: "14px", fontWeight: 500, color: "rgb(var(--text-secondary))", textDecoration: "none" }}>
        &larr; {t("cancelledBack")}
      </Link>
    </div>
  );
}
