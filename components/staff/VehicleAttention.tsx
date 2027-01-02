"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { hint } from '@/lib/ui/hint'
import { createClient } from "@/lib/supabase/client";
import { CLOSED_LABEL, rangeTimes } from "@/lib/booking/closedDays";

// Usability audit PR 5 (Kevin 2026-12-31): the van page opens with what needs doing: open problems,
// documents due, and the two things staff come here for: report a problem, close dates.
// A problem is a vehicle_issues row (own company, RLS); closed dates go through the same
// /api/staff/vehicle-blocks route the season calendar uses ("Closed", whole days, company time zone).

export interface AddedIssue { id: string; title: string; description: string | null; blocking: boolean; createdAt: string }

export default function VehicleAttention({ vehicleId, companyId, canManage, problems, documentsDue, onIssueAdded }: {
  vehicleId: string;
  companyId: string | null;
  canManage: boolean;
  problems: number;
  documentsDue: number;
  onIssueAdded: (issue: AddedIssue) => void;
}) {
  const t = useTranslations("vehicleDetail.attention");
  const th = useTranslations('hints');
  const [mode, setMode] = useState<null | "problem" | "close">(null);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const saveProblem = async () => {
    if (!companyId || !title.trim()) return;
    setBusy(true); setMsg(null);
    const supabase = createClient();
    const { data, error } = await supabase.from("vehicle_issues").insert({
      company_id: companyId, vehicle_id: vehicleId, title: title.trim().slice(0, 200),
      description: details.trim() ? details.trim().slice(0, 2000) : null,
      severity: blocking ? "high" : "low", blocking, resolved: false,
    }).select("id, created_at").single();
    setBusy(false);
    if (error || !data) { setMsg({ ok: false, text: t("problemFailed") }); return; }
    onIssueAdded({ id: (data as { id: string }).id, title: title.trim(), description: details.trim() || null, blocking, createdAt: (data as { created_at: string }).created_at });
    setTitle(""); setDetails(""); setBlocking(false); setMode(null);
    setMsg({ ok: true, text: t("problemSaved") });
  };

  const saveClosed = async () => {
    if (!companyId || !from || !to || to < from) return;
    setBusy(true); setMsg(null);
    const supabase = createClient();
    const { data } = await supabase.from("company_settings").select("company_timezone").eq("id", companyId).maybeSingle();
    const tz = (data as { company_timezone?: string | null } | null)?.company_timezone || "UTC";
    const { startAt, endAt } = rangeTimes({ start_date: from, end_date: to }, tz);
    const r = await fetch("/api/staff/vehicle-blocks", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vehicleId, blockType: "unavailable", label: CLOSED_LABEL, startAt, endAt }),
    });
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: t("closeFailed") }); return; }
    setFrom(""); setTo(""); setMode(null);
    setMsg({ ok: true, text: t("closeSaved") });
  };

  const items: { key: string; text: string; href: string }[] = [];
  if (problems > 0) items.push({ key: "problems", text: t("problems", { n: problems }), href: "#issues" });
  if (documentsDue > 0) items.push({ key: "documents", text: t("documents", { n: documentsDue }), href: "#compliance" });

  return (
    <div className="surface" data-testid="vehicle-attention" style={{ padding: "var(--space-4) var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div style={{ fontSize: "16px", fontWeight: 600, color: "rgb(var(--text))" }}>{t("title")}</div>
      {items.length === 0 ? (
        <p style={{ margin: 0, fontSize: 14, color: "rgb(var(--muted))" }} data-testid="vehicle-attention-none">{t("none")}</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: "1.2em", fontSize: 14 }}>
          {items.map((i) => (
            <li key={i.key} data-testid={`vehicle-attention-${i.key}`}><a {...hint(th(i.key === "problems" ? 'vnAttentionProblems' : 'vnAttentionDocuments'))} href={i.href} style={{ color: "rgb(var(--brand))" }}>{i.text}</a></li>
          ))}
        </ul>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
        <button type="button" className="btn btn-secondary" data-testid="vehicle-report-problem" {...hint(th('vnReportProblem'))} aria-expanded={mode === "problem"}
          onClick={() => { setMode(mode === "problem" ? null : "problem"); setMsg(null); }}>{t("reportProblem")}</button>
        {canManage && (
          <button type="button" className="btn btn-secondary" data-testid="vehicle-close-dates" {...hint(th('vnCloseDates'))} aria-expanded={mode === "close"}
            onClick={() => { setMode(mode === "close" ? null : "close"); setMsg(null); }}>{t("closeDates")}</button>
        )}
      </div>
      {mode === "problem" && (
        <form data-testid="vehicle-problem-form" style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
          onSubmit={(e) => { e.preventDefault(); void saveProblem(); }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("problemTitle")}
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} data-testid="vehicle-problem-title" />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("problemDetails")}
            <textarea className="input" rows={2} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={2000} data-testid="vehicle-problem-details" />
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <input type="checkbox" checked={blocking} onChange={(e) => setBlocking(e.target.checked)} data-testid="vehicle-problem-blocking" />
            {t("problemBlocking")}
          </label>
          <div><button type="submit" className="btn btn-primary" disabled={busy || !title.trim()} data-testid="vehicle-problem-save">{t("save")}</button></div>
        </form>
      )}
      {mode === "close" && (
        <form data-testid="vehicle-close-form" style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", alignItems: "flex-end" }}
          onSubmit={(e) => { e.preventDefault(); void saveClosed(); }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("closeFrom")}
            <input type="date" className="input" value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value); }} required data-testid="vehicle-close-from" data-date-range="vehicle-close" />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("closeTo")}
            <input type="date" className="input" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required data-testid="vehicle-close-to" data-date-range="vehicle-close" />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !from || !to || to < from} data-testid="vehicle-close-save">{t("save")}</button>
        </form>
      )}
      {msg && <p role="status" data-testid="vehicle-attention-msg" style={{ margin: 0, fontSize: 13, color: msg.ok ? "rgb(var(--success))" : "rgb(var(--error))" }}>{msg.text}</p>}
    </div>
  );
}
