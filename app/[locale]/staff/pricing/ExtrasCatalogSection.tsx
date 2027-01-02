"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { ExtraCatalogItem } from "@/contexts/ThemeContext";
import { locales, type Locale } from "@/i18n";
import { fillTranslations, hasOtherLanguages, pickSource, type I18nText } from "@/lib/i18n/autoTranslate";
import TranslationStatus from "@/components/staff/TranslationStatus";
import ExtraStockEditor from "@/components/staff/ExtraStockEditor";
import ExtraPhotoEditor from "@/components/staff/ExtraPhotoEditor";
import PhotoGalleryEditor from "@/components/staff/PhotoGalleryEditor";
import type { PriceSaver } from "./ChargesSection";
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Extras system phase 1 (migration 112): the company's extras catalogue and its categories.
// Replaces the JSON list on the Company page; prices stay in the Extras section below (ChargesSection).
// Staff read, managers write (RLS); every query is also scoped by company_id.
// Phase 6 (migration 119): a photo per extra, "needs" / "not with" rules, "needs approval".

type I18n = Partial<Record<Locale, string>>;
type DbError = { code?: string; message?: string } | null;
type ItemType = "tracked" | "counted" | "consumable" | "service" | "upgrade";
type SelectableBy = "both" | "guest" | "staff";

const ITEM_TYPES: ItemType[] = ["counted", "tracked", "consumable", "service", "upgrade"];
const SELECTABLE: SelectableBy[] = ["both", "guest", "staff"];

type Category = { id: string; name_i18n: I18n; sort_order: number };
type ExtraRow = {
  id: string; category_id: string | null; name: string; name_i18n: I18n; description_i18n: I18n | null;
  item_type: ItemType; components: I18n[]; selectable_by: SelectableBy; required: boolean;
  default_selected: boolean; on_checklist: boolean; active: boolean; sort_order: number;
  photo_path: string | null; requires: string[]; excludes: string[]; needs_approval: boolean;
};

type Props = {
  companyId: string;
  isAdmin: boolean;
  defaultLang: Locale;
  uiLang: Locale;
  errorText: (err: DbError) => string;
  onCatalogChanged: (catalog: ExtraCatalogItem[]) => void;
  /** The price part of an extra's card (ChargesSection.ExtraPrice); the card's Save saves it too. */
  priceFor?: (extraId: string | null, register: (saver: PriceSaver) => void, preset?: "free" | "per_booking") => React.ReactNode;
  /** The price in one line, shown while the card is closed (ChargesSection.ExtraSummary). */
  summaryFor?: (extraId: string) => React.ReactNode;
  /** Free / paid / not priced yet, to list the extras in that order. */
  groupOf?: (extraId: string) => "free" | "paid" | "unpriced";
  card: React.CSSProperties; cardHead: React.CSSProperties; cardBody: React.CSSProperties;
  h2: React.CSSProperties; helper: React.CSSProperties;
};

const trimI18n = (v: I18n): I18n => {
  const out: I18n = {};
  for (const l of locales) if (v[l]?.trim()) out[l] = v[l]!.trim();
  return out;
};
const nameOf = (v: I18n | null | undefined, lang: Locale, fallback = "") => v?.[lang]?.trim() || v?.en?.trim() || fallback;

const box: React.CSSProperties = { border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-3)" };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(180px, 100%), 1fr))", gap: "var(--space-3)" };
const summary: React.CSSProperties = { cursor: "pointer", fontSize: "14px", color: "rgb(var(--muted))" };
const check: React.CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px" };

// ── One extra ────────────────────────────────────────────────────────────────

function ExtraCard({ initial, categories, others, props, onChanged, preset, justSaved }: {
  initial: ExtraRow | null; categories: Category[]; others: ExtraRow[]; props: Props;
  onChanged: (translated?: { filled: Locale[]; failed: boolean }, savedId?: string) => void;
  /** A new extra: free in the Included box, per booking in the paid one. */
  preset?: "free" | "per_booking";
  /** Saved a moment ago: its closed line says so. */
  justSaved?: boolean;
}) {
  const t = useTranslations("staffPricing.catalog");
  const supabase = createClient();
  const { companyId, isAdmin, defaultLang, uiLang, errorText, priceFor, summaryFor } = props;
  // The price part hands over its check and save, so this card's one Save button saves both.
  const saverRef = useRef<PriceSaver | null>(null);
  const register = useCallback((s: PriceSaver) => { saverRef.current = s; }, []);
  // Set once a new extra is in the database, so a second Save updates it instead of adding another.
  const [savedId, setSavedId] = useState<string | null>(initial?.id ?? null);
  const [d, setD] = useState<ExtraRow>(initial ?? {
    id: "", category_id: null, name: "", name_i18n: {}, description_i18n: {}, item_type: "counted", components: [],
    selectable_by: "both", required: false, default_selected: false, on_checklist: true, active: true, sort_order: 0,
    photo_path: null, requires: [], excludes: [], needs_approval: false,
  });
  const [componentsText, setComponentsText] = useState((initial?.components ?? []).map((c) => nameOf(c, defaultLang)).filter(Boolean).join("\n"));
  const [open, setOpen] = useState(!initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const disabled = !isAdmin || busy;
  const set = (patch: Partial<ExtraRow>) => setD((prev) => ({ ...prev, ...patch }));
  // Name and description are typed in the staff member's working language; the other
  // languages (and the parts list, typed in the default language) are translated on save.
  const mainLang = uiLang;
  const otherLangs = locales.filter((l) => l !== mainLang);
  const tAuto = useTranslations("autoTranslate");
  const tHint = useTranslations('hints');
  const [confirmDialog, askConfirm] = useConfirm();
  const [autoLangs, setAutoLangs] = useState<Locale[]>([]);
  const [trFailed, setTrFailed] = useState(false);

  const translateAgain = async () => {
    const src = pickSource(mainLang, defaultLang, d.name_i18n);
    const fields: I18nText[] = [d.name_i18n, d.description_i18n ?? {}];
    if (hasOtherLanguages(fields, src) && !(await askConfirm(tAuto("confirmAgain", { lang: src.toUpperCase() })))) return;
    setBusy(true);
    const tr = await fillTranslations(fields, src, true);
    setBusy(false);
    setTrFailed(!!tr.error);
    setAutoLangs(tr.filled);
    if (!tr.error) set({ name_i18n: tr.fields[0], description_i18n: tr.fields[1] });
  };

  const save = async () => {
    setMsg(null);
    if (!locales.some((l) => d.name_i18n[l]?.trim())) { setMsg({ ok: false, text: t("nameRequired", { lang: mainLang.toUpperCase() }) }); return; }
    // The price is checked first, so a wrong price never leaves a half-saved extra behind.
    if (saverRef.current && !saverRef.current.check()) return;
    setBusy(true);
    // Parts: one per line in the default language; translations of existing parts are kept by position.
    const lines = componentsText.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 30);
    let components: I18nText[] = lines.map((line, i) => ({ ...(d.components[i] ?? {}), [defaultLang]: line }));
    let nameI18n: I18nText = d.name_i18n, descI18n: I18nText = d.description_i18n ?? {};
    const filled = new Set<Locale>();
    let failed = false;
    if (isAdmin) {
      const tr = await fillTranslations([nameI18n, descI18n], pickSource(mainLang, defaultLang, nameI18n));
      if (tr.error) failed = true; else { [nameI18n, descI18n] = tr.fields; tr.filled.forEach((l) => filled.add(l)); }
      if (!failed && components.length) {
        const trc = await fillTranslations(components, defaultLang);
        if (trc.error) failed = true; else { components = trc.fields; trc.filled.forEach((l) => filled.add(l)); }
      }
    }
    const row = {
      category_id: d.category_id || null,
      name_i18n: trimI18n(nameI18n),
      description_i18n: Object.keys(trimI18n(descI18n)).length ? trimI18n(descI18n) : null,
      item_type: d.item_type,
      components,
      selectable_by: d.selectable_by,
      required: d.required,
      default_selected: d.default_selected,
      on_checklist: d.on_checklist,
      active: d.active,
      requires: d.requires,
      excludes: d.excludes,
      needs_approval: d.needs_approval,
    };
    let id = savedId;
    let error: DbError = null;
    if (id) {
      ({ error } = await supabase.from("extras").update(row).eq("company_id", companyId).eq("id", id));
    } else {
      const res = await supabase.from("extras").insert({ ...row, company_id: companyId, sort_order: d.sort_order }).select("id").single();
      error = res.error; id = res.data?.id ?? null;
      if (id) setSavedId(id);
    }
    if (error || !id) { setBusy(false); setMsg({ ok: false, text: errorText(error) }); return; }
    // Then its price, with the same Save.
    const priceOk = saverRef.current ? await saverRef.current.save(id) : true;
    setBusy(false);
    if (!priceOk) return; // the price part shows what went wrong
    setMsg({ ok: true, text: t("saved") });
    onChanged({ filled: locales.filter((l) => filled.has(l)), failed }, id);
  };

  const remove = async () => {
    if (!savedId) { onChanged(); return; }
    if (!(await askConfirm(t("confirmDelete"), { danger: true }))) return;
    setBusy(true);
    const { error } = await supabase.from("extras").delete().eq("company_id", companyId).eq("id", savedId);
    setBusy(false);
    if (error) { setMsg({ ok: false, text: errorText(error) }); return; }
    onChanged();
  };

  const title = nameOf(d.name_i18n, uiLang, d.name) || t("newExtra");
  const badge = (text: string, testId: string) => (
    <span data-testid={testId} style={{ fontWeight: 400, fontSize: "12px", color: "rgb(var(--muted))", border: "1px solid rgb(var(--border))", borderRadius: "999px", padding: "0 8px" }}>{text}</span>
  );
  return (
    <div style={box} data-testid={`catalog-extra-${initial?.id ?? "new"}`} data-extra-id={initial?.id} data-catalog-id={initial?.id} data-open={open ? "true" : "false"}>
      {confirmDialog}
      {/* Closed: one line, e.g. "Pet  €10.00 per day · max €70.00 per booking  [Edit]". */}
      <button type="button" onClick={() => setOpen(!open)} data-testid="catalog-extra-toggle" aria-expanded={open}
        style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-3)", fontSize: "14px", flexWrap: "wrap" }}>
        <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
            {title}
            {!d.active && badge(t("inactive"), "catalog-badge-inactive")}
            {d.selectable_by !== "both" && badge(t(`badges.${d.selectable_by}`), "catalog-badge-who")}
            {justSaved && !open && <span data-testid="catalog-saved-note" style={{ fontWeight: 400, fontSize: "13px", color: "rgb(var(--success))" }}>✓ {t("saved")}</span>}
          </span>
          {initial && summaryFor && <span style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{summaryFor(initial.id)}</span>}
        </span>
        <span className="btn btn-secondary" style={{ fontWeight: 400 }}>{open ? t("hideDetails") : (isAdmin ? t("details") : t("view"))}</span>
      </button>
      {open && (
        <>
          <div>
            <label className="label">{t("name")} ({mainLang.toUpperCase()})</label>
            <input className="input" data-testid="catalog-name" value={d.name_i18n[mainLang] ?? ""} disabled={disabled}
              placeholder={d.name_i18n[defaultLang] ?? ""}
              onChange={(e) => set({ name_i18n: { ...d.name_i18n, [mainLang]: e.target.value } })} />
          </div>
          {/* eslint-disable-next-line react-hooks/refs -- register only writes the ref from the price part's effect, never during render */}
          {priceFor ? priceFor(initial?.id ?? null, register, preset) : null}
          {/* Everything most companies never need, folded away. */}
          <details data-testid="catalog-advanced">
            <summary style={summary}>{t("advanced")}</summary>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", marginTop: "var(--space-3)" }}>
              <div style={grid}>
                <div>
                  <label className="label">{t("selectableBy")}</label>
                  <select className="input" data-testid="catalog-selectable" value={d.selectable_by} disabled={disabled}
                    onChange={(e) => set({ selectable_by: e.target.value as SelectableBy })}>
                    {SELECTABLE.map((x) => <option key={x} value={x}>{t(`selectable.${x}`)}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">{t("type")}</label>
                  <select className="input" data-testid="catalog-type" value={d.item_type} disabled={disabled}
                    onChange={(e) => set({ item_type: e.target.value as ItemType })}>
                    {ITEM_TYPES.map((x) => <option key={x} value={x}>{t(`types.${x}`)}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">{t("category")}</label>
                  <select className="input" data-testid="catalog-category" value={d.category_id ?? ""} disabled={disabled}
                    onChange={(e) => set({ category_id: e.target.value || null })}>
                    <option value="">{t("noCategory")}</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{nameOf(c.name_i18n, uiLang)}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="label">{t("description")} ({mainLang.toUpperCase()})</label>
                <textarea className="input" rows={2} data-testid="catalog-description" value={d.description_i18n?.[mainLang] ?? ""} disabled={disabled}
                  placeholder={d.description_i18n?.[defaultLang] ?? ""}
                  style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
                  onChange={(e) => set({ description_i18n: { ...(d.description_i18n ?? {}), [mainLang]: e.target.value } })} />
              </div>
              <div>
                <label className="label">{t("components")}</label>
                <textarea className="input" rows={3} data-testid="catalog-components" value={componentsText} disabled={disabled}
                  placeholder={t("componentsPlaceholder")} style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
                  onChange={(e) => setComponentsText(e.target.value)} />
                <p className="helper-text" style={{ margin: 0 }}>{t("componentsHelp")}</p>
              </div>
              <div style={{ display: "flex", gap: "var(--space-4)", flexWrap: "wrap" }}>
                <label style={check}><input type="checkbox" data-testid="catalog-required" checked={d.required} disabled={disabled} onChange={(e) => set({ required: e.target.checked })} />{t("required")}</label>
                <label style={check}><input type="checkbox" data-testid="catalog-default" checked={d.default_selected} disabled={disabled} onChange={(e) => set({ default_selected: e.target.checked })} />{t("defaultSelected")}</label>
                <label style={check}><input type="checkbox" data-testid="catalog-checklist" checked={d.on_checklist} disabled={disabled} onChange={(e) => set({ on_checklist: e.target.checked })} />{t("onChecklist")}</label>
                <label style={check}><input type="checkbox" data-testid="catalog-active" checked={d.active} disabled={disabled} onChange={(e) => set({ active: e.target.checked })} />{t("active")}</label>
                <label style={check}><input type="checkbox" data-testid="catalog-needs-approval" checked={d.needs_approval} disabled={disabled} onChange={(e) => set({ needs_approval: e.target.checked })} />{t("needsApproval")}</label>
              </div>
              {others.length > 0 && (
                <details data-testid="catalog-rules" open={d.requires.length + d.excludes.length > 0}>
                  <summary style={summary}>{t("rules.title")}{d.requires.length + d.excludes.length > 0 ? ` (${d.requires.length + d.excludes.length})` : ""}</summary>
                  <p className="helper-text" style={{ margin: "var(--space-2) 0" }}>{t("rules.help")}</p>
                  <div style={grid}>
                    {(["requires", "excludes"] as const).map((list) => (
                      <div key={list} data-testid={`catalog-${list}`} style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                        <span className="label">{t(`rules.${list}`)}</span>
                        {others.map((o) => {
                          const other = list === "requires" ? "excludes" : "requires";
                          return (
                            <label key={o.id} style={check}>
                              <input type="checkbox" data-testid={`catalog-${list}-${o.id}`} checked={d[list].includes(o.id)}
                                disabled={disabled || d[other].includes(o.id)}
                                onChange={(e) => set({ [list]: e.target.checked ? [...d[list], o.id] : d[list].filter((x) => x !== o.id) } as Partial<ExtraRow>)} />
                              {nameOf(o.name_i18n, uiLang, o.name)}
                            </label>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </details>
              )}
              {initial && (
                <ExtraPhotoEditor companyId={companyId} extraId={initial.id} photoPath={d.photo_path} isAdmin={isAdmin}
                  onChanged={(path) => set({ photo_path: path })} />
              )}
              {initial && (
                <PhotoGalleryEditor companyId={companyId} ownerId={initial.id} table="extras" isAdmin={isAdmin} uiLang={uiLang} />
              )}
              {initial && (initial.item_type === "tracked" || initial.item_type === "counted") && (
                <ExtraStockEditor companyId={companyId} extraId={initial.id} itemType={initial.item_type} isAdmin={isAdmin} />
              )}
              <details>
                <summary style={summary}>{t("otherLanguages")}</summary>
                <div style={{ ...grid, marginTop: "var(--space-2)" }}>
                  {otherLangs.map((l) => (
                    <div key={l}>
                      <label className="label">{t("name")} ({l.toUpperCase()}){autoLangs.includes(l) ? ` · ${tAuto("auto")}` : ""}</label>
                      <input className="input" data-testid={`catalog-name-${l}`} value={d.name_i18n[l] ?? ""} disabled={disabled} placeholder={d.name_i18n[mainLang] ?? ""}
                        onChange={(e) => set({ name_i18n: { ...d.name_i18n, [l]: e.target.value } })} />
                      <textarea className="input" rows={2} value={d.description_i18n?.[l] ?? ""} disabled={disabled} placeholder={t("description")}
                        style={{ width: "100%", marginTop: "var(--space-1)", resize: "vertical", fontFamily: "inherit" }}
                        onChange={(e) => set({ description_i18n: { ...(d.description_i18n ?? {}), [l]: e.target.value } })} />
                    </div>
                  ))}
                </div>
                {isAdmin && (
                  <button type="button" className="btn btn-secondary" style={{ marginTop: "var(--space-2)" }} disabled={busy}
                    onClick={translateAgain} data-testid="catalog-translate-again" {...hint(tHint('extraTranslateAgain'))}>{tAuto("again")}</button>
                )}
              </details>
            </div>
          </details>
          <TranslationStatus testId="catalog-extra-translated" filled={autoLangs} failed={trFailed} />
          {isAdmin && (
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={save} data-testid="catalog-save">{t("save")}</button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={remove} data-testid="catalog-delete" {...hint(tHint('extraDelete'))}>{t("delete")}</button>
              {msg && <span data-testid="catalog-msg" role="status" style={{ fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}


// ── Categories and extras ────────────────────────────────────────────────────

export default function ExtrasCatalogSection(props: Props) {
  const { companyId, isAdmin, uiLang, defaultLang, errorText, onCatalogChanged, card, cardHead, cardBody, h2, helper, priceFor, groupOf } = props;
  const t = useTranslations("staffPricing.catalog");
  const tHint = useTranslations('hints');
  const [confirmDialogSection, askConfirmSection] = useConfirm();
  const supabase = createClient();
  const [categories, setCategories] = useState<Category[]>([]);
  const [extras, setExtras] = useState<ExtraRow[]>([]);
  const [adding, setAdding] = useState<{ key: number; preset: "free" | "per_booking" } | null>(null);
  const [justSaved, setJustSaved] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [newCategory, setNewCategory] = useState("");
  const [catMsg, setCatMsg] = useState<string | null>(null);
  const [translated, setTranslated] = useState<{ filled: Locale[]; failed: boolean }>({ filled: [], failed: false });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [c, x] = await Promise.all([
        supabase.from("extra_categories").select("id, name_i18n, sort_order").eq("company_id", companyId).order("sort_order").order("created_at"),
        supabase.from("extras").select("id, category_id, name, name_i18n, description_i18n, item_type, components, selectable_by, required, default_selected, on_checklist, active, sort_order, photo_path, requires, excludes, needs_approval")
          .eq("company_id", companyId).order("sort_order").order("created_at"),
      ]);
      if (cancelled) return;
      const rows = (x.data ?? []) as ExtraRow[];
      setCategories((c.data ?? []) as Category[]);
      setExtras(rows);
      onCatalogChanged(rows.map((r) => ({ id: r.id, name: r.name, name_i18n: { en: "", de: "", sk: "", pl: "", cs: "", ...r.name_i18n }, active: r.active })));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on company change or after a save/delete
  }, [companyId, version]);

  const reload = (tr?: { filled: Locale[]; failed: boolean }, savedId?: string) => {
    setTranslated(tr ?? { filled: [], failed: false });
    setJustSaved(savedId ?? null);
    setAdding(null); setVersion((v) => v + 1);
  };

  // Category names: typed in the working language, the other languages translated automatically.
  const translatedName = async (base: I18nText, overwrite: boolean) => {
    const tr = await fillTranslations([base], uiLang, overwrite);
    return { name: tr.error ? base : tr.fields[0], tr: { filled: tr.filled, failed: !!tr.error } };
  };

  const addCategory = async () => {
    setCatMsg(null);
    const name = newCategory.trim();
    if (!name) return;
    const { name: nameI18n, tr } = await translatedName({ [uiLang]: name }, false);
    const { error } = await supabase.from("extra_categories")
      .insert({ company_id: companyId, name_i18n: trimI18n(nameI18n), sort_order: categories.length });
    if (error) { setCatMsg(errorText(error)); return; }
    setNewCategory("");
    reload(tr);
  };
  const renameCategory = async (c: Category, name: string) => {
    if (!name.trim() || name.trim() === (nameOf(c.name_i18n, uiLang) || nameOf(c.name_i18n, defaultLang))) return;
    // A new name replaces the old translations too.
    const { name: nameI18n, tr } = await translatedName({ ...c.name_i18n, [uiLang]: name.trim() }, true);
    const { error } = await supabase.from("extra_categories")
      .update({ name_i18n: trimI18n(nameI18n) }).eq("company_id", companyId).eq("id", c.id);
    if (error) { setCatMsg(errorText(error)); return; }
    reload(tr);
  };
  const deleteCategory = async (c: Category) => {
    if (!(await askConfirmSection(t("confirmDeleteCategory"), { danger: true }))) return;
    const { error } = await supabase.from("extra_categories").delete().eq("company_id", companyId).eq("id", c.id);
    if (error) { setCatMsg(errorText(error)); return; }
    reload();
  };

  // Extras & fees redesign: box 2 = included free, box 3 = what guests pay for (extras without a price
  // yet on top, so they're not forgotten). A card that's saved remounts closed, in its new box.
  // 2026-12-26: a free item that needs approval (e.g. a station pickup) is something guests ask for,
  // not part of every rental: it sits with what guests can add, as the widget shows it.
  const groupFor = (x: ExtraRow) => {
    const g = groupOf ? groupOf(x.id) : "paid";
    return g === "free" && x.needs_approval ? "paid" : g;
  };
  const cardFor = (x: ExtraRow) => (
    <div key={x.id} data-group={groupFor(x)}>
      <ExtraCard key={`${x.id}-${version}`} initial={x} categories={categories} others={extras.filter((o) => o.id !== x.id)} props={props} onChanged={reload}
        justSaved={justSaved === x.id} />
    </div>
  );
  const list = (g: "free" | "paid" | "unpriced") => extras.filter((x) => groupFor(x) === g);
  const newCard = (preset: "free" | "per_booking") => adding && adding.preset === preset && (
    <ExtraCard key={`new-${adding.key}`} initial={null} preset={preset} categories={categories} others={extras} props={{ ...props }} onChanged={reload} />
  );
  const muted: React.CSSProperties = { margin: 0, fontSize: "14px", color: "rgb(var(--muted))" };
  const column: React.CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-3)" };

  return (
    <div id="extras-catalog" data-testid="extras-catalog" style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
      {confirmDialogSection}
      <section style={card} data-testid="extras-box-free">
        <div style={cardHead}>
          <h2 style={h2}>{t("boxFree.title")}</h2>
          <p style={helper}>{t("boxFree.helper")}</p>
        </div>
        <div style={cardBody}>
          {list("free").length === 0 && adding?.preset !== "free" && <p style={muted}>{t("boxFree.empty")}</p>}
          <div style={column}>{list("free").map(cardFor)}</div>
          {newCard("free")}
          {isAdmin && !adding && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => setAdding({ key: Date.now(), preset: "free" })} data-testid="catalog-add-free">{t("boxFree.add")}</button>
            </div>
          )}
        </div>
      </section>

      <section style={card} data-testid="extras-box-paid">
        <div style={cardHead}>
          <h2 style={h2}>{t("boxPaid.title")}</h2>
          <p style={helper}>{t("boxPaid.helper")}</p>
        </div>
        <div style={cardBody}>
          {list("unpriced").length > 0 && (
            <div style={column}>
              <div data-testid="catalog-group-unpriced">
                <h3 style={{ margin: 0, fontSize: "15px", color: "rgb(var(--warning))" }}>{t("groups.unpriced")}</h3>
                <p style={{ margin: "2px 0 0", fontSize: "13px", color: "rgb(var(--muted))" }}>{t("groups.unpricedHelp")}</p>
              </div>
              {list("unpriced").map(cardFor)}
            </div>
          )}
          {list("paid").length === 0 && adding?.preset !== "per_booking" && <p style={muted}>{t("boxPaid.empty")}</p>}
          <div style={column}>{list("paid").map(cardFor)}</div>
          {newCard("per_booking")}
          {isAdmin && !adding && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => setAdding({ key: Date.now(), preset: "per_booking" })} data-testid="catalog-add-extra">{t("addExtra")}</button>
            </div>
          )}
          {!priceFor && <p className="helper-text" style={{ margin: 0 }}>{t("pricesBelow", { lang: uiLang.toUpperCase() })}</p>}

          {/* Categories group the extras in the booking widget: optional, so folded away. */}
          <details data-testid="catalog-categories-box">
            <summary style={summary}>{t("categoriesOptional")}{categories.length ? ` (${categories.length})` : ""}</summary>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)" }} data-testid="catalog-categories">
              <p className="helper-text" style={{ margin: 0 }}>{t("categoriesHelp")}</p>
              {categories.map((c) => (
                <div key={c.id} style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }} data-testid={`catalog-category-${c.id}`}>
                  <input className="input" defaultValue={nameOf(c.name_i18n, uiLang) || nameOf(c.name_i18n, defaultLang)} disabled={!isAdmin} style={{ maxWidth: "280px" }}
                    onBlur={(e) => renameCategory(c, e.target.value)} />
                  {isAdmin && <button type="button" className="btn btn-secondary" {...hint(tHint('stCategoryDelete'))} onClick={() => deleteCategory(c)}>{t("delete")}</button>}
                </div>
              ))}
              {isAdmin && (
                <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
                  <input className="input" data-testid="catalog-new-category" value={newCategory} placeholder={t("categoryName")}
                    onChange={(e) => setNewCategory(e.target.value)} style={{ maxWidth: "280px" }} />
                  <button type="button" className="btn btn-secondary" onClick={addCategory} data-testid="catalog-add-category">{t("addCategory")}</button>
                </div>
              )}
              {catMsg && <span role="status" style={{ fontSize: "14px", color: "rgb(var(--danger))" }}>{catMsg}</span>}
            </div>
          </details>
          <TranslationStatus testId="catalog-translated" filled={translated.filled} failed={translated.failed} />
        </div>
      </section>
    </div>
  );
}
