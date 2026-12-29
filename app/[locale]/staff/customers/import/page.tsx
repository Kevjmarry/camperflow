"use client";
import { hint } from '@/lib/ui/hint'

// Import customers (CSV), migration 171. Upload → parsed and checked in the browser → preview with
// one action per row (create / update / skip / error), rows can be ticked or unticked → "Apply N
// changes" → /api/staff/customers/import (checks every row again) → result summary.
// Managers only. Same flow as Bookings → Import.

import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import BackLink from "@/components/staff/BackLink";
import { createClient } from "@/lib/supabase/client";
import {
  buildCustomerPreview, type ExistingCustomer, type PreviewResult, type PreviewRow,
} from "@/lib/customers/import/customerImport";

const COLS = "id, full_name, email, phone, company_name, notes, address, language, source_type, source_contact_id, source_created_at, marketing_opt_in";

type ApplyResult = { created: number; updated: number; unchanged: number; errors: number; results: { key: string; result: string; error?: string }[] };

export default function ImportCustomersPage() {
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("customerImport");
  const tHint = useTranslations('hints');
  const [supabase] = useState(() => createClient());
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [canManage, setCanManage] = useState<boolean | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ApplyResult | null>(null);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setCanManage(false); return; }
      const [{ data: profile }, { data: cm }] = await Promise.all([
        supabase.from("staff_profiles").select("company_id").eq("auth_user_id", user.id).maybeSingle(),
        supabase.rpc("current_staff_can_manage"),
      ]);
      setCompanyId((profile?.company_id as string | undefined) ?? null);
      setCanManage(cm === true);
    })();
  }, [supabase]);

  const loadExisting = async (): Promise<ExistingCustomer[]> => {
    const out: ExistingCustomer[] = [];
    if (!companyId) return out;
    for (let from = 0; ; from += 1000) {
      const { data, error: e } = await supabase.from("customers").select(COLS)
        .eq("company_id", companyId).order("id").range(from, from + 999);
      if (e) throw e;
      out.push(...((data ?? []) as ExistingCustomer[]));
      if (!data || data.length < 1000) break;
    }
    return out;
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(""); setResult(null); setPreview(null); setFileName(file.name);
    if (file.size > 5 * 1024 * 1024) { setError(t("errors.tooBig")); return; }
    setBusy(true);
    try {
      const [text, existing] = await Promise.all([file.text(), loadExisting()]);
      const p = buildCustomerPreview(text, existing);
      if (!p.format) { setError(t("errors.unknownFormat")); return; }
      if (p.rows.length > 2000) { setError(t("errors.tooMany")); return; }
      setPreview(p);
      setSelected(new Set(p.rows.filter((r) => r.defaultSelected).map((r) => r.key)));
    } catch {
      setError(t("errors.readFailed"));
    } finally {
      setBusy(false);
    }
  };

  // What a row does now, with the ticks staff set.
  const effective = (r: PreviewRow): PreviewRow["action"] =>
    selected.has(r.key) && r.applyAction ? r.applyAction : r.action === "error" ? "error" : "skip";

  const counts = useMemo(() => {
    const c = { total: 0, create: 0, update: 0, skip: 0, error: 0 };
    for (const r of preview?.rows ?? []) { c.total++; c[effective(r)]++; }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, selected]);
  const toApply = (preview?.rows ?? []).filter((r) => selected.has(r.key) && r.applyAction);

  const toggle = (key: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const apply = async () => {
    if (!toApply.length) return;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/staff/customers/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: toApply.map((r) => ({ key: r.key, contact: r.contact })) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { setError(t("errors.applyFailed")); return; }
      setResult(json as ApplyResult);
      setPreview(null);
    } catch {
      setError(t("errors.applyFailed"));
    } finally {
      setBusy(false);
    }
  };

  const issueText = (r: PreviewRow) => {
    const parts: string[] = [];
    if (r.reason) parts.push(t(`reason.${r.reason}`));
    if (r.mergedCount > 1) parts.push(t("merged", { n: r.mergedCount }));
    for (const w of r.warnings) parts.push(t(`warning.${w}`));
    if (r.action === "update" || (r.reason === "test" && r.matchId)) parts.push(t("fills", { fields: r.fills.map((f) => t(`field.${f}`)).join(", ") }));
    if (r.contact.marketingOptIn !== null) parts.push(r.contact.marketingOptIn ? t("optInYes") : t("optInNo"));
    return parts.join(" · ");
  };

  const chip = (k: keyof typeof counts) => (
    <span key={k} data-testid={`cimp-chip-${k}`} data-count={counts[k]}
      style={{ fontSize: "13px", padding: "4px 10px", borderRadius: 999, background: "rgb(var(--muted) / 0.12)", whiteSpace: "nowrap" }}>
      {t(`chip.${k}`, { n: counts[k] })}
    </span>
  );

  const th: React.CSSProperties = { padding: "var(--space-2)", fontWeight: 500, textAlign: "left", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "var(--space-2)", verticalAlign: "top" };

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div><BackLink href={`/${locale}/staff/customers`}>{t("back")}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0 }}>{t("title")}</h1>
            <p style={{ margin: 0, color: "rgb(var(--muted))" }}>{t("intro")}</p>

            {canManage === false && <p data-testid="cimp-managers-only" style={{ margin: 0 }}>{t("managersOnly")}</p>}

            {canManage && (
              <label className="btn btn-primary" style={{ alignSelf: "flex-start", cursor: busy ? "wait" : "pointer", minHeight: 44 }}>
                {busy ? t("working") : fileName ? t("chooseOther") : t("choose")}
                <input type="file" accept=".csv,text/csv,text/tab-separated-values,.tsv,.txt" data-testid="cimp-file"
                  onChange={onFile} disabled={busy} style={{ display: "none" }} />
              </label>
            )}

            {error && (
              <div data-testid="cimp-error" style={{ padding: "var(--space-3)", borderRadius: "var(--radius)", background: "rgb(var(--error) / 0.1)", color: "rgb(var(--error))" }}>{error}</div>
            )}

            {result && (
              <div data-testid="cimp-result" data-created={result.created} data-updated={result.updated} data-errors={result.errors}
                style={{ padding: "var(--space-3)", borderRadius: "var(--radius)", background: "rgb(var(--success) / 0.1)" }}>
                <p style={{ margin: 0, fontWeight: 600 }}>{t("result", { created: result.created, updated: result.updated, unchanged: result.unchanged, errors: result.errors })}</p>
                <Link href={`/${locale}/staff/customers`} className="btn btn-secondary" style={{ marginTop: "var(--space-2)", display: "inline-flex" }}>{t("toCustomers")}</Link>
              </div>
            )}

            {preview && (
              <>
                <p data-testid="cimp-format" data-format={preview.format} style={{ margin: 0, fontSize: "14px" }}>
                  {t(`format.${preview.format}`, { file: fileName, lines: preview.totalLines })}
                </p>
                {preview.format === "bookingmood_contacts" && (
                  <p style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>{t("smsNote")}</p>
                )}
                <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                  {(["total", "create", "update", "skip", "error"] as const).map(chip)}
                </div>
                <div style={{ overflowX: "auto", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                    <thead>
                      <tr style={{ background: "rgb(var(--muted) / 0.08)" }}>
                        <th style={th}></th>
                        <th style={th}>#</th>
                        <th style={th}>{t("col.name")}</th>
                        <th style={th}>{t("col.email")}</th>
                        <th style={th}>{t("col.phone")}</th>
                        <th style={th}>{t("col.company")}</th>
                        <th style={th}>{t("col.action")}</th>
                        <th style={th}>{t("col.issue")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r) => {
                        const act = effective(r);
                        return (
                          <tr key={r.key} data-testid={`cimp-row-${r.key}`} data-action={act} data-reason={r.reason ?? ""} data-merged={r.mergedCount}
                            data-name={r.contact.fullName} style={{ borderTop: "1px solid rgb(var(--border))", opacity: act === "skip" ? 0.6 : 1 }}>
                            <td style={td}>
                              <input type="checkbox" data-testid={`cimp-pick-${r.key}`} aria-label={t("pick", { name: r.contact.fullName || r.contact.email })}
                                checked={selected.has(r.key) && !!r.applyAction} disabled={!r.applyAction} onChange={() => toggle(r.key)}
                                style={{ width: 20, height: 20 }} />
                            </td>
                            <td style={td}>{r.lines.join(", ")}</td>
                            <td style={td}>{r.contact.fullName || "—"}</td>
                            <td style={{ ...td, wordBreak: "break-all" }}>{r.contact.email || "—"}</td>
                            <td style={{ ...td, whiteSpace: "nowrap" }}>{r.contact.phone || "—"}</td>
                            <td style={td}>{r.contact.companyName || "—"}</td>
                            <td style={{ ...td, whiteSpace: "nowrap", fontWeight: 600 }}>{t(`action.${act}`)}</td>
                            <td style={{ ...td, color: "rgb(var(--muted))" }}>{issueText(r)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <button type="button" className="btn btn-primary" data-testid="cimp-apply" {...hint(tHint('customerImportApply'))} disabled={busy || toApply.length === 0}
                  onClick={apply} style={{ alignSelf: "flex-start", minHeight: 44 }}>
                  {busy ? t("working") : t("apply", { n: toApply.length })}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
