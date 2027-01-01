"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { useTheme } from "@/contexts/ThemeContext";
import VouchersSection from "@/components/staff/VouchersSection";
import { useCompanyAddon } from "@/components/staff/useCompanyAddon";

// Usability audit PR 5 (Kevin 2026-12-31): gift vouchers are money, not prices, so they leave the
// Pricing tabs for a page of their own (old /staff/pricing#vouchers links land here).
// Same VouchersSection as before; company-scoped reads and writes under RLS.

export default function VouchersPage() {
  const { locale } = useParams<{ locale: string }>();
  const router = useRouter();
  const t = useTranslations("staffVouchersPage");
  const { company } = useTheme();
  const onlineBooking = useCompanyAddon("online_booking");
  const [isAdmin, setIsAdmin] = useState(false);
  const [currency, setCurrency] = useState<string | null>(null);

  useEffect(() => {
    if (!company?.id) return;
    let alive = true;
    const supabase = createClient();
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace(`/${locale}/staff/login`); return; }
      const [{ data: profile }, { data: settings }] = await Promise.all([
        supabase.from("staff_profiles").select("role, can_manage").eq("auth_user_id", user.id).maybeSingle(),
        supabase.from("company_settings").select("booking_currency").eq("id", company.id).maybeSingle(),
      ]);
      if (!alive) return;
      setIsAdmin(profile?.role === "admin" || profile?.can_manage === true);
      setCurrency((settings as { booking_currency?: string | null } | null)?.booking_currency ?? "EUR");
    })();
    return () => { alive = false; };
  }, [company?.id, locale, router]);

  return (
    <PageContainer maxWidth="1400px">
      <div className="surface page-surface" data-testid="vouchers-page" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "28px", color: "rgb(var(--text))" }}>{t("title")}</h1>
          <p style={{ margin: "var(--space-2) 0 0", color: "rgb(var(--muted))" }}>{t("subtitle")}</p>
        </div>
        {company?.id && currency && (
          <VouchersSection companyId={company.id} isAdmin={isAdmin} currency={currency} onlineBooking={onlineBooking !== false} />
        )}
      </div>
    </PageContainer>
  );
}
