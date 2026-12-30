"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { supportSwitch, type SupportStatus } from "@/lib/staff/supportSwitch";
import { hint } from '@/lib/ui/hint'

// Support access (migration 232): the Support page for CamperFlow support people. Lists only the
// companies that let support in right now (support_list_companies checks the caller is on the
// support list). Open moves the login into that company; everyone else sees "not for you".

type Row = { company_id: string; name: string; until: string; created_at: string; setup_done: number; setup_total: number };

export default function SupportPage() {
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("support");
  const tHint = useTranslations('hints');
  const supabase = useMemo(() => createClient(), []);
  const [status, setStatus] = useState<SupportStatus | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: st } = await supabase.rpc("support_status");
      if (!alive) return;
      const s = (st as SupportStatus | null) ?? { is_agent: false };
      setStatus(s);
      if (s.is_agent) {
        const { data } = await supabase.rpc("support_list_companies");
        if (alive) setRows((data as Row[] | null) ?? []);
      }
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [supabase]);

  const fmt = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });

  const go = async (to: { open: string } | { leave: true }, key: string) => {
    setBusy(key); setError(null);
    const r = await supportSwitch(supabase, to);
    if (!r.ok) {
      setBusy(null);
      setError(r.error === "unsynced" ? t("unsynced") : r.error === "no_access" ? t("noAccess") : t("failed"));
      return;
    }
    window.location.href = "open" in to ? `/${locale}/staff/setup/call` : `/${locale}/staff/support`;
  };

  return (
    <PageContainer maxWidth="1000px">
      <div className="surface page-surface" data-testid="support-page">
        <h1 style={{ fontSize: "24px", marginBottom: "var(--space-2)" }}>{t("title")}</h1>
        {loading ? (
          <p className="helper-text">{t("loading")}</p>
        ) : !status?.is_agent ? (
          <p className="helper-text" data-testid="support-not-agent">{t("notAgent")}</p>
        ) : (
          <>
            <p className="helper-text" style={{ marginBottom: "var(--space-4)" }}>{t("intro")}</p>
            {status.in_company_id && (
              <div style={{ marginBottom: "var(--space-4)", display: "flex", gap: "var(--space-3)", alignItems: "center", flexWrap: "wrap" }}>
                <span>{t("banner.inside", { company: status.in_company_name ?? "" })}</span>
                <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => go({ leave: true }, "leave")} data-testid="support-page-leave" {...hint(tHint('supportPageLeave'))}>
                  {t("banner.leave")}
                </button>
              </div>
            )}
            {error && <p role="alert" style={{ color: "rgb(var(--error))", marginBottom: "var(--space-3)" }}>{error}</p>}
            {rows.length === 0 ? (
              <p className="helper-text" data-testid="support-empty">{t("empty")}</p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "var(--space-2)" }} data-testid="support-list">
                {rows.map((r) => (
                  <li key={r.company_id} data-testid="support-company" style={{ display: "flex", gap: "var(--space-3)", alignItems: "center", flexWrap: "wrap",
                    padding: "var(--space-3)", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)" }}>
                    <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                      <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{r.name}</div>
                      <div className="helper-text" style={{ fontSize: 13 }}>{t("until", { date: fmt(r.until) })} · {t("since", { date: fmt(r.created_at) })}</div>
                      {/* How far the company's setup is (the onboarding call checklist's main checks). */}
                      <div data-testid="support-setup" data-done={r.setup_done} data-total={r.setup_total} style={{ marginTop: 6, display: "flex", gap: "var(--space-2)", alignItems: "center", fontSize: 13 }}>
                        <div aria-hidden style={{ width: 120, height: 6, borderRadius: 3, background: "rgb(var(--border))", flexShrink: 0 }}>
                          <div style={{ width: `${r.setup_total ? Math.round((r.setup_done / r.setup_total) * 100) : 0}%`, height: "100%", borderRadius: 3, background: "rgb(var(--success))" }} />
                        </div>
                        <span>{t("setup", { pct: r.setup_total ? Math.round((r.setup_done / r.setup_total) * 100) : 0, done: r.setup_done, total: r.setup_total })}</span>
                      </div>
                    </div>
                    {status.in_company_id === r.company_id ? (
                      <span className="helper-text">{t("youAreHere")}</span>
                    ) : (
                      <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => go({ open: r.company_id }, r.company_id)} data-testid="support-open" {...hint(tHint('supportOpen'))}>
                        {busy === r.company_id ? t("opening") : t("open")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </PageContainer>
  );
}
