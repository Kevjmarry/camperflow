"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { Locale } from "@/i18n";
import { STARTER_ITEMS, addStarterItems, alreadyHas, loadExistingNames, type StarterGroup, type StarterItem } from "@/lib/pricing/starterItems";
import { hint } from '@/lib/ui/hint'

// "Add the usual items" (Kevin 2026-12-15): the starter list of fees, included items and extras for
// companies that signed up before it existed. Shows only what the company doesn't have yet (same
// starter item or the same name in any language), all ticked; nothing is added without a click.
// Company admins only; rows are written with the staff client (RLS, company_id).

const GROUPS: StarterGroup[] = ["fee", "included", "extra"];

export default function StarterItemsPicker({ companyId, uiLang, version, onAdded }: {
  companyId: string; uiLang: Locale;
  /** Changes whenever fees or extras change, so the list re-checks what the company has. */
  version: string;
  onAdded: () => void;
}) {
  const t = useTranslations("staffPricing.starter");
  const tHint = useTranslations('hints');
  const supabase = useMemo(() => createClient(), []);
  const [missing, setMissing] = useState<StarterItem[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    loadExistingNames(supabase, companyId).then((existing) => {
      if (!alive || !existing) return;
      const list = STARTER_ITEMS.filter((i) => !alreadyHas(i, existing));
      setMissing(list);
      setTicked(new Set(list.map((i) => i.key)));
    });
    return () => { alive = false; };
  }, [supabase, companyId, version]);

  if (!missing) return null;
  if (missing.length === 0) {
    return msg?.ok ? <p role="status" data-testid="starter-msg" data-ok="true" style={{ margin: 0, fontSize: 14, color: "rgb(var(--success))" }}>{msg.text}</p> : null;
  }

  const toggle = (key: string) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const add = async () => {
    if (!ticked.size) return;
    setBusy(true); setMsg(null);
    const res = await addStarterItems(supabase, companyId, [...ticked]);
    setBusy(false);
    if (res.error) { setMsg({ ok: false, text: t("error") }); return; }
    setMsg({ ok: true, text: t("added", { n: res.added }) });
    onAdded();
  };

  return (
    <details data-testid="starter-items" data-count={missing.length}
      style={{ border: "1px dashed rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-3)" }}>
      <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 15 }} data-testid="starter-open">
        {t("title", { n: missing.length })}
      </summary>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", marginTop: "var(--space-3)" }}>
        <p style={{ margin: 0, fontSize: 13, color: "rgb(var(--muted))" }}>{t("help")}</p>
        {GROUPS.map((g) => {
          const items = missing.filter((i) => i.group === g);
          if (!items.length) return null;
          return (
            <fieldset key={g} data-testid={`starter-group-${g}`} style={{ border: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
              <legend style={{ fontSize: 14, fontWeight: 600, padding: 0, marginBottom: 4 }}>{t(`groups.${g}`)}</legend>
              {items.map((i) => (
                <label key={i.key} style={{ display: "flex", gap: "var(--space-2)", alignItems: "center", fontSize: 14, minHeight: 32 }}>
                  <input type="checkbox" checked={ticked.has(i.key)} disabled={busy} data-testid={`starter-item-${i.key}`}
                    onChange={() => toggle(i.key)} style={{ width: 18, height: 18, flexShrink: 0 }} />
                  <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>{i.name[uiLang] ?? i.name.en}</span>
                </label>
              ))}
            </fieldset>
          );
        })}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-3)", alignItems: "center" }}>
          <button type="button" className="btn btn-primary" disabled={busy || !ticked.size} onClick={add} data-testid="starter-add" {...hint(tHint('starterAdd'))}>
            {t("add", { n: ticked.size })}
          </button>
          {msg && <span role="status" data-testid="starter-msg" data-ok={msg.ok ? "true" : "false"}
            style={{ fontSize: 14, color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</span>}
        </div>
      </div>
    </details>
  );
}
