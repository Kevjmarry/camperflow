"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { hint } from '@/lib/ui/hint'
import { createClient } from "@/lib/supabase/client";
import MileageSettings from "@/components/staff/MileageSettings";

// Extras & fees redesign, box 5: the deposit (set in Company settings → Payments, shown here so
// nobody adds it again as a fee) and the kilometres. Read-only for the deposit; scoped to the company.

type Deposit = { method: "none" | "handover" | "transfer"; amount: number | null; vansOwn: number; returnDays: number | null; returnWorking: boolean };

export default function DepositKmSection({ companyId, currency, isAdmin, locale, uiLang, card, cardHead, cardBody, h2, helper }: {
  companyId: string; currency: string; isAdmin: boolean; locale: string; uiLang: string;
  card: React.CSSProperties; cardHead: React.CSSProperties; cardBody: React.CSSProperties; h2: React.CSSProperties; helper: React.CSSProperties;
}) {
  const t = useTranslations("staffPricing.depositKm");
  const th = useTranslations('hints');
  const supabase = useMemo(() => createClient(), []);
  const [dep, setDep] = useState<Deposit | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      supabase.from("company_settings").select("deposit_method, deposit_amount, deposit_return_days, deposit_return_working_days").eq("id", companyId).maybeSingle(),
      supabase.from("vehicles").select("id", { count: "exact", head: true }).eq("company_id", companyId).not("deposit_amount", "is", null),
    ]).then(([s, v]) => {
      if (!alive) return;
      const r = s.data as { deposit_method: Deposit["method"] | null; deposit_amount: number | null; deposit_return_days: number | null; deposit_return_working_days: boolean | null } | null;
      setDep({
        method: r?.deposit_method ?? "none", amount: r?.deposit_amount == null ? null : Number(r.deposit_amount), vansOwn: v.count ?? 0,
        returnDays: r?.deposit_return_days ?? null, returnWorking: r?.deposit_return_working_days !== false,
      });
    });
    return () => { alive = false; };
  }, [supabase, companyId]);

  const money = (n: number) => {
    try { return new Intl.NumberFormat(uiLang, { style: "currency", currency }).format(n); } catch { return `${n} ${currency}`; }
  };
  const depositText = !dep ? "…"
    : dep.method === "none" || dep.amount == null ? t("depositNone")
    : t(dep.method === "transfer" ? "depositTransfer" : "depositHandover", { amount: money(dep.amount) });

  return (
    <section style={card} id="deposit-km" data-testid="deposit-km">
      <div style={cardHead}>
        <h2 style={h2}>{t("title")}</h2>
        <p style={helper}>{t("helper")}</p>
      </div>
      <div style={cardBody}>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <h3 style={{ fontSize: "15px", fontWeight: 600, margin: 0 }}>{t("deposit")}</h3>
          <p style={{ margin: 0, fontSize: "14px" }} data-testid="deposit-km-deposit" data-loaded={dep ? "true" : "false"} data-method={dep?.method}>{depositText}</p>
          {dep && dep.method !== "none" && (
            <p style={{ margin: 0, fontSize: "14px" }} data-testid="deposit-km-return">
              {dep.returnDays == null ? t("returnNotSet") : t(dep.returnWorking ? "returnWorking" : "returnDays", { n: dep.returnDays })}
            </p>
          )}
          {dep && (
            <p style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }} data-testid="deposit-km-vans">
              {dep.vansOwn > 0 ? t("vansOwn", { n: dep.vansOwn }) : t("vansNone")}{" "}
              <a href={`/${locale}/staff/vehicles`} data-testid="deposit-km-vans-link" {...hint(th('stVansLink'))}>{t("vansLink")}</a>
            </p>
          )}
          <a href={`/${locale}/staff/company#deposit-settings`} data-testid="deposit-km-change" style={{ fontSize: "14px" }}>{t("change")}</a>
        </div>
        <MileageSettings companyId={companyId} currency={currency} isAdmin={isAdmin} bare />
      </div>
    </section>
  );
}
