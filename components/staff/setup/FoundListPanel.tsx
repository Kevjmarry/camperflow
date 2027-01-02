"use client";

// Epic setup items 20 + 32b: "Found in your documents" / "Import from your website" for one list
// (FAQ, extras or prices). Calls /api/staff/documents/lists, then every found row can be edited,
// ticked ✓ (keep) or crossed ✗ (leave out); "Add the checked rows" hands the ✓ rows to the page,
// which saves them its usual way. Nothing is saved by this panel itself.

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { hint } from '@/lib/ui/hint'

export type FoundKind = "faq" | "extras" | "prices" | "vans";
export type FieldSpec = { key: string; label: string; type?: "text" | "number" | "textarea" | "select"; options?: { value: string; label: string }[] };
type Row = Record<string, unknown> & { quote?: string; file?: string };
type Mark = "ok" | "no" | null;

type Props = {
  kind: FoundKind;
  fields: FieldSpec[];
  /** FAQ only: offer "Import from website" with this address prefilled. */
  urlSource?: { initial: string };
  /** Adds what the page needs to each found row (e.g. the matched van for a price). */
  prepare?: (row: Row) => Row;
  onAccept: (rows: Row[]) => Promise<string | null> | string | null;
  disabled?: boolean;
  extraHelp?: ReactNode;
};

export default function FoundListPanel({ kind, fields, urlSource, prepare, onAccept, disabled, extraHelp }: Props) {
  const t = useTranslations("foundLists");
  const tHint = useTranslations('hints');
  const locale = useLocale();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [url, setUrl] = useState(urlSource?.initial ?? "");

  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg(null); setRows(null);
    try {
      const res = await fetch("/api/staff/documents/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ ok: false, text: t(`errors.${["bad_url", "blocked_url", "unreachable", "too_large", "not_html", "no_documents", "not_configured"].includes(data?.error) ? data.error : "failed"}`) }); return; }
      const found = ((data?.[kind] ?? []) as Row[]).map((r) => (prepare ? prepare(r) : r));
      setRows(found);
      setMarks(found.map(() => null));
      if (found.length === 0) setMsg({ ok: false, text: t("nothing") });
    } catch {
      setMsg({ ok: false, text: t("errors.failed") });
    } finally {
      setBusy(false);
    }
  };

  const set = (i: number, key: string, value: unknown) => setRows((rs) => rs && rs.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const mark = (i: number, m: Mark) => setMarks((ms) => ms.map((x, j) => (j === i ? (x === m ? null : m) : x)));
  const checked = marks.filter((m) => m === "ok").length;

  const accept = async () => {
    if (!rows) return;
    const keep = rows.filter((_, i) => marks[i] === "ok");
    if (keep.length === 0) return;
    setBusy(true);
    const err = await onAccept(keep);
    setBusy(false);
    if (err) { setMsg({ ok: false, text: err }); return; }
    setRows((rs) => rs && rs.filter((_, i) => marks[i] !== "ok"));
    setMarks((ms) => ms.filter((m) => m !== "ok"));
    setMsg({ ok: true, text: t("added", { count: keep.length }) });
  };

  const off = disabled || busy;
  return (
    <div id={`found-${kind}`} data-testid={`found-${kind}`} style={{ scrollMarginTop: 80, border: "1px dashed rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-3)", display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      <strong style={{ fontSize: 14 }}>{t(`title.${kind}`)}</strong>
      <span className="helper-text" style={{ margin: 0 }}>{t(`help.${kind}`)}</span>
      {extraHelp}
      {/* Kevin 2026-12-14: documents are uploaded in one place, Terms & contracts. */}
      <span className="helper-text" style={{ margin: 0 }}>
        {t("docsPlace")}{" "}
        <a href={`/${locale}/staff/settings/terms#documents`} data-testid={`found-${kind}-docs-place`} style={{ color: "rgb(var(--brand))" }}>{t("docsPlaceLink")}</a>
      </span>
      <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
        <button {...hint(tHint('foundFromDocs'))} type="button" className="btn btn-secondary" disabled={off} data-testid={`found-${kind}-docs`} onClick={() => run({ source: "docs", kinds: [kind] })} style={{ fontSize: 13 }}>
          {busy ? t("reading") : t("fromDocs")}
        </button>
        {urlSource && (
          <>
            <input type="url" className="input" placeholder="https://" value={url} disabled={off} data-testid={`found-${kind}-url`}
              onChange={(e) => setUrl(e.target.value)} style={{ flex: "1 1 220px", minWidth: 0 }} />
            <button {...hint(tHint('foundFromUrl'))} type="button" className="btn btn-secondary" disabled={off || !/^https?:\/\/\S+$/i.test(url.trim())} data-testid={`found-${kind}-fetch`}
              onClick={() => run({ source: "url", url: url.trim() })} style={{ fontSize: 13 }}>
              {t("fromUrl")}
            </button>
          </>
        )}
      </div>

      {rows && rows.length > 0 && (
        <>
          <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
            <span data-testid={`found-${kind}-count`}>{t("checked", { done: checked, total: rows.length })}</span>
            <button type="button" className="btn btn-secondary" disabled={off} data-testid={`found-${kind}-accept-all`} {...hint(tHint('stFoundAcceptAll'))} onClick={() => setMarks(rows.map(() => "ok"))} style={{ fontSize: 12, padding: "2px 8px", minHeight: 28 }}>
              {t("acceptAll")}
            </button>
          </div>
          {rows.map((r, i) => (
            <div key={i} data-testid={`found-${kind}-row`} data-mark={marks[i] ?? ""}
              style={{ border: `1px solid ${marks[i] === "ok" ? "rgb(var(--success))" : marks[i] === "no" ? "rgb(var(--danger))" : "rgb(var(--border))"}`, borderRadius: "var(--radius)", padding: "var(--space-2)", display: "flex", flexDirection: "column", gap: 6, opacity: marks[i] === "no" ? 0.55 : 1 }}>
              <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                {fields.map((f) => (
                  <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 12, flex: f.type === "textarea" ? "1 1 100%" : "1 1 140px", minWidth: 0 }}>
                    {f.label}
                    {f.type === "textarea" ? (
                      <textarea className="input" rows={2} value={String(r[f.key] ?? "")} disabled={off} onChange={(e) => set(i, f.key, e.target.value)} style={{ fontFamily: "inherit", resize: "vertical" }} />
                    ) : f.type === "select" ? (
                      <select className="input" value={String(r[f.key] ?? "")} disabled={off} data-testid={`found-${kind}-${f.key}`} onChange={(e) => set(i, f.key, e.target.value)}>
                        {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    ) : (
                      <input className="input" type={f.type === "number" ? "number" : "text"} value={r[f.key] == null ? "" : String(r[f.key])} disabled={off}
                        onChange={(e) => set(i, f.key, f.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value)} />
                    )}
                  </label>
                ))}
              </div>
              {/* "Set up from your website": the van's photo from the site (copied in only when added). */}
              {kind === "vans" && typeof r.photo === "string" && /^https?:\/\//i.test(r.photo) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={r.photo} alt="" data-testid="found-vans-photo" referrerPolicy="no-referrer" loading="lazy"
                  style={{ width: 160, maxWidth: "100%", height: 100, objectFit: "cover", borderRadius: 6, border: "1px solid rgb(var(--border))" }} />
              )}
              {r.quote && <span style={{ fontSize: 12, color: "rgb(var(--muted))" }}>“{r.quote}” {r.file ? `(${r.file})` : ""}</span>}
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" disabled={off} data-testid={`found-${kind}-ok`} aria-pressed={marks[i] === "ok"} onClick={() => mark(i, "ok")}
                  style={{ border: "1px solid rgb(var(--success))", background: marks[i] === "ok" ? "rgb(var(--success))" : "transparent", color: marks[i] === "ok" ? "#fff" : "rgb(var(--success))", borderRadius: 6, padding: "2px 10px", cursor: "pointer" }}>
                  ✓ {t("keep")}
                </button>
                <button type="button" disabled={off} data-testid={`found-${kind}-no`} aria-pressed={marks[i] === "no"} onClick={() => mark(i, "no")}
                  style={{ border: "1px solid rgb(var(--danger))", background: marks[i] === "no" ? "rgb(var(--danger))" : "transparent", color: marks[i] === "no" ? "#fff" : "rgb(var(--danger))", borderRadius: 6, padding: "2px 10px", cursor: "pointer" }}>
                  ✗ {t("leaveOut")}
                </button>
              </div>
            </div>
          ))}
          <div>
            <button type="button" className="btn btn-primary" disabled={off || checked === 0} data-testid={`found-${kind}-add`} onClick={accept}>
              {t(`add.${kind}`, { count: checked })}
            </button>
          </div>
        </>
      )}
      {msg && <span role="status" data-testid={`found-${kind}-msg`} data-ok={msg.ok ? "true" : "false"} style={{ fontSize: 13, color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</span>}
    </div>
  );
}
