"use client";

import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { ExtraCatalogItem } from "@/contexts/ThemeContext";
import { locales, type Locale } from "@/i18n";
import { fillTranslations, hasOtherLanguages, pickSource } from "@/lib/i18n/autoTranslate";
import TranslationStatus from "@/components/staff/TranslationStatus";
import ExtraPhotoEditor from "@/components/staff/ExtraPhotoEditor";
import PhotoGalleryEditor from "@/components/staff/PhotoGalleryEditor";
import { useConfirm } from "@/components/ui/useConfirm";
import { hint } from '@/lib/ui/hint'

// Booking system PR 2: fees, priced extras and packages (migration 094).
// Extras system phase 2 (migration 112): free, per passenger, VAT rate, min/max per line;
// package parts with included nights/days, extension price, per passenger and optional.

type Kind = "fee" | "extra" | "package";
type Calc = "per_booking" | "per_unit" | "percent" | "free" | "per_week";
type I18n = Partial<Record<Locale, string>>;
type DbError = { code?: string; message?: string } | null;
// Digital contracts (migration 108): the company's own short code for a charge, used by contract
// templates as {{extra.CODE…}} (lowercase letters, digits and "_", unique per company).
const CONTRACT_CODE_RE = /^[a-z][a-z0-9_]{0,29}$/;

type ChargeRow = {
  id: string; kind: Kind; catalog_extra_id: string | null; name_i18n: I18n | null; description_i18n: I18n | null;
  calc: Calc; amount: number; max_quantity: number; active: boolean; sort_order: number;
  contract_code: string | null;
  per_person: boolean; vat_rate: number | null; min_amount: number | null; max_amount: number | null;
  // Migration 192: when it applies.
  min_nights?: number | null; max_nights?: number | null; free_from_nights?: number | null;
  rule_trigger?: "weekend_holiday" | null; unlimited_km?: boolean | null;
  season_ids?: string[] | null; // migration 202: only when the pickup is in these seasons
  photo_path?: string | null;    // migration 208: a package's photo (extra-photos bucket)
};
type ItemRow = {
  package_id: string; catalog_extra_id: string; quantity: number;
  included_units: number | null; extension_amount: number | null; per_person: boolean; optional: boolean;
};
type ItemOpts = { included: string; ext: string; perPerson: boolean; optional: boolean };
const NO_OPTS: ItemOpts = { included: "", ext: "", perPerson: false, optional: false };
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
type OverrideRow = { charge_id: string; vehicle_id: string; disabled: boolean; amount: number | null };
type Vehicle = { id: string; name: string; registration: string };

type Draft = {
  id: string | null;
  kind: Kind;
  catalogExtraId: string | null;
  names: I18n;
  descs: I18n;
  calc: Calc;
  amount: string;
  maxQty: string;
  active: boolean;
  contractCode: string;
  perPerson: boolean;
  vatRate: string;
  minAmount: string;
  maxAmount: string;
  minNights: string;
  maxNights: string;
  freeFrom: string;
  weekendHoliday: boolean;
  unlimitedKm: boolean;
  seasonIds: string[];
  photoPath: string | null;                                    // packages (208); saved by the photo control itself
  items: Record<string, string>;                               // catalog id → quantity
  itemOpts: Record<string, ItemOpts>;                          // catalog id → part options
  overrides: Record<string, { off: boolean; amount: string }>; // vehicle id → override
};

type Shared = {
  companyId: string;
  isAdmin: boolean;
  vehicles: Vehicle[];
  catalog: ExtraCatalogItem[];
  defaultLang: Locale;
  uiLang: Locale;
  unitLabel: string;
  /** Rental prices per night or per day (for "€10 per day" in the one-line summaries). */
  priceUnit: "night" | "day";
  currency: string;
  errorText: (err: DbError) => string;
  /** The company's seasons (migration 202: "only in these seasons"). */
  seasons: { id: string; name: string }[];
};

export function catalogName(item: ExtraCatalogItem, lang: Locale): string {
  return item.name_i18n?.[lang]?.trim() || item.name_i18n?.en?.trim() || item.name || item.id;
}

function toDraft(row: ChargeRow | null, kind: Kind, items: ItemRow[], overrides: OverrideRow[], catalogExtraId: string | null = null): Draft {
  const own = (o: { charge_id?: string; package_id?: string }) => row && (o.charge_id ?? o.package_id) === row.id;
  return {
    id: row?.id ?? null,
    kind,
    catalogExtraId: row?.catalog_extra_id ?? catalogExtraId,
    names: { ...(row?.name_i18n ?? {}) },
    descs: { ...(row?.description_i18n ?? {}) },
    calc: row?.calc ?? "per_booking",
    // A fee never priced (starter list: switched off at 0) shows an empty price box.
    amount: row && !(row.kind === "fee" && !row.active && row.calc !== "free" && Number(row.amount) === 0) ? String(row.amount) : "",
    maxQty: row ? String(row.max_quantity) : "1",
    active: row ? row.active : kind !== "extra",
    contractCode: row?.contract_code ?? "",
    perPerson: row?.per_person ?? false,
    vatRate: row?.vat_rate == null ? "" : String(row.vat_rate),
    minAmount: row?.min_amount == null ? "" : String(row.min_amount),
    maxAmount: row?.max_amount == null ? "" : String(row.max_amount),
    minNights: row?.min_nights == null ? "" : String(row.min_nights),
    maxNights: row?.max_nights == null ? "" : String(row.max_nights),
    freeFrom: row?.free_from_nights == null ? "" : String(row.free_from_nights),
    weekendHoliday: row?.rule_trigger === "weekend_holiday",
    unlimitedKm: !!row?.unlimited_km,
    seasonIds: row?.season_ids ?? [],
    photoPath: row?.photo_path ?? null,
    items: Object.fromEntries(items.filter(own).map((i) => [i.catalog_extra_id, String(i.quantity)])),
    itemOpts: Object.fromEntries(items.filter(own).map((i) => [i.catalog_extra_id, {
      included: i.included_units == null ? "" : String(i.included_units),
      ext: i.extension_amount == null ? "" : String(i.extension_amount),
      perPerson: i.per_person, optional: i.optional,
    }])),
    overrides: Object.fromEntries(overrides.filter(own).map((o) => [o.vehicle_id, { off: o.disabled, amount: o.amount == null ? "" : String(o.amount) }])),
  };
}

const trimI18n = (v: I18n): I18n | null => {
  const out: I18n = {};
  for (const l of locales) if (v[l]?.trim()) out[l] = v[l]!.trim();
  return Object.keys(out).length ? out : null;
};

// ── One editable fee / extra / package ───────────────────────────────────────

/** Lets the extra's own card save its price with one Save (Extras & fees redesign). */
export type PriceSaver = { check: () => boolean; save: (catalogExtraId?: string) => Promise<boolean> };

const fmtMoney = (n: number, lang: string, currency: string) => {
  try { return new Intl.NumberFormat(lang, { style: "currency", currency }).format(n); } catch { return `${n.toFixed(2)} ${currency}`; }
};

/** One line that says what a fee or extra costs, e.g. "€10.00 per day · max €70.00 per booking". */
function describe(d: Draft, t: ReturnType<typeof useTranslations>, shared: Shared): string {
  if (d.kind === "extra" && !d.id) return t("summary.noPrice");
  if (d.kind === "fee" && !d.active && d.calc !== "free" && d.amount.trim() === "") return t("summary.noPrice");
  const money = (v: string) => fmtMoney(Number(v), shared.uiLang, shared.currency);
  const parts: string[] = [];
  if (d.calc === "free") parts.push(t("summary.free"));
  else if (d.calc === "percent") parts.push(t("summary.percent", { amount: Number(d.amount) }));
  else if (d.calc === "per_unit") parts.push(t(shared.priceUnit === "day" ? "summary.perDay" : "summary.perNight", { amount: money(d.amount) }));
  else if (d.calc === "per_week") parts.push(t("summary.perWeek", { amount: money(d.amount) }));
  else parts.push(t("summary.perBooking", { amount: money(d.amount) }));
  if (d.calc !== "free" && d.calc !== "percent" && d.perPerson) parts.push(t("summary.perPerson"));
  if (d.calc !== "free" && d.minAmount.trim() !== "") parts.push(t("summary.min", { amount: money(d.minAmount) }));
  if (d.calc !== "free" && d.maxAmount.trim() !== "") parts.push(t("summary.max", { amount: money(d.maxAmount) }));
  if (d.kind === "extra" && Number(d.maxQty) > 1) parts.push(t("summary.upTo", { n: Number(d.maxQty) }));
  // Migration 192: when it applies.
  if (d.weekendHoliday) parts.push(t("summary.weekendHoliday"));
  if (d.minNights.trim() && d.maxNights.trim()) parts.push(t("summary.nightsRange", { min: Number(d.minNights), max: Number(d.maxNights) }));
  else if (d.minNights.trim()) parts.push(t("summary.nightsFrom", { n: Number(d.minNights) }));
  else if (d.maxNights.trim()) parts.push(t("summary.nightsUpTo", { n: Number(d.maxNights) }));
  if (d.kind === "extra" && d.freeFrom.trim()) parts.push(t("summary.freeFrom", { n: Number(d.freeFrom) }));
  if (d.kind === "extra" && d.unlimitedKm) parts.push(t("summary.unlimitedKm"));
  const inSeasons = shared.seasons.filter((x) => d.seasonIds.includes(x.id)).map((x) => x.name);
  if (inSeasons.length) parts.push(t("summary.seasons", { names: inSeasons.join(", ") }));
  const changed = Object.values(d.overrides).filter((o) => o.off || o.amount.trim() !== "").length;
  if (changed) parts.push(t("summary.perVehicle", { n: changed }));
  if (!d.active) parts.push(d.kind === "extra" ? t("summary.notOffered") : t("summary.inactive"));
  return parts.join(" · ");
}

function ChargeCard({ initial, title, shared, onChanged, embedded, register, startOpen }: {
  initial: Draft; title?: string; shared: Shared; onChanged: (removedNewKey?: boolean, savedId?: string) => void;
  /** Inside an extra's card: no name, no own Save button; the extra's Save saves the price too. */
  embedded?: boolean; register?: (saver: PriceSaver) => void;
  /** Fees and packages show as one line until "Edit"; new ones and just-saved ones start open. */
  startOpen?: boolean;
}) {
  const t = useTranslations("staffPricing.charges");
  const supabase = createClient();
  const [d, setD] = useState<Draft>(initial);
  const [open, setOpen] = useState(!!embedded || !!startOpen || !initial.id);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { companyId, isAdmin, vehicles, catalog, defaultLang, uiLang, unitLabel, currency, errorText } = shared;
  const disabled = !isAdmin || busy;
  // Names are typed in the staff member's working language; the others are translated on save.
  const mainLang = uiLang;
  const otherLangs = locales.filter((l) => l !== mainLang);
  const [autoLangs, setAutoLangs] = useState<Locale[]>([]);
  const [trFailed, setTrFailed] = useState(false);
  const tAuto = useTranslations("autoTranslate");
  const tHint = useTranslations('hints');
  const [confirmDialog, askConfirm] = useConfirm();
  const set = (patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch }));
  // A new price on an extra is offered online as soon as it gets one.
  // So is a fee from the starter list (switched off, never priced) once it gets a price.
  const neverPriced = initial.kind === "fee" && !!initial.id && !initial.active && initial.amount === "";
  const setPrice = (patch: Partial<Draft>) => set((d.kind === "extra" && !d.id) || neverPriced ? { ...patch, active: true } : patch);

  const translateAgain = async () => {
    const src = pickSource(mainLang, defaultLang, d.names);
    if (hasOtherLanguages([d.names, d.descs], src) && !(await askConfirm(tAuto("confirmAgain", { lang: src.toUpperCase() })))) return;
    setBusy(true);
    const tr = await fillTranslations([d.names, d.descs], src, true);
    setBusy(false);
    setTrFailed(!!tr.error);
    setAutoLangs(tr.filled);
    if (!tr.error) set({ names: tr.fields[0], descs: tr.fields[1] });
  };

  // An extra without a price yet that nobody touched: nothing to save.
  const untouched = () => embedded && !d.id && d.calc !== "free" && d.amount.trim() === "" && !d.active;

  const check = (): boolean => {
    setMsg(null);
    if (untouched()) return true;
    const amount = d.calc === "free" ? 0 : Number(d.amount);
    const vat = numOrNull(d.vatRate), min = numOrNull(d.minAmount), max = numOrNull(d.maxAmount);
    const fail = (text: string) => { setMsg({ ok: false, text }); return false; };
    if (d.kind !== "extra" && !locales.some((l) => d.names[l]?.trim())) return fail(t("errors.nameRequired", { lang: mainLang.toUpperCase() }));
    // A switched-off fee may stay without a price (starter list); it is saved at 0.
    const noPriceOk = d.kind === "fee" && !d.active && d.amount.trim() === "";
    if (d.calc !== "free" && !noPriceOk && (d.amount.trim() === "" || !Number.isFinite(amount) || amount < 0)) return fail(t("errors.amount"));
    if (vat != null && !(vat >= 0 && vat <= 100)) return fail(t("errors.vat"));
    if ((min != null && !(min >= 0)) || (max != null && !(max >= 0)) || (min != null && max != null && min > max)) return fail(t("errors.minMax"));
    for (const [cid, o] of Object.entries(d.itemOpts)) {
      if (!(Number(d.items[cid]) >= 1)) continue;
      const inc = numOrNull(o.included), ext = numOrNull(o.ext);
      if ((inc != null && !(Number.isInteger(inc) && inc >= 1)) || (ext != null && !(ext >= 0))) return fail(t("errors.partOptions"));
    }
    if (d.calc === "percent" && amount > 100) return fail(t("errors.percent"));
    if (d.kind === "extra" && !(Number(d.maxQty) >= 1)) return fail(t("errors.maxQty"));
    if (d.contractCode.trim() && !CONTRACT_CODE_RE.test(d.contractCode.trim())) return fail(t("contractCode.invalid"));
    // Migration 192: nights are whole numbers 1–365, from ≤ to.
    const nightsOk = (v: string) => v.trim() === "" || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 365);
    if (![d.minNights, d.maxNights, d.freeFrom].every(nightsOk)) return fail(t("errors.nights"));
    if (d.minNights.trim() && d.maxNights.trim() && Number(d.minNights) > Number(d.maxNights)) return fail(t("errors.nights"));
    return true;
  };

  const save = async (catalogExtraId?: string): Promise<boolean> => {
    if (!check()) return false;
    if (untouched()) return true;
    const amount = d.calc === "free" || d.amount.trim() === "" ? 0 : Number(d.amount);
    const vat = numOrNull(d.vatRate), min = numOrNull(d.minAmount), max = numOrNull(d.maxAmount);

    setBusy(true);
    // Empty languages are translated automatically from the working language (or the default one).
    let names = d.names, descs = d.descs;
    setTrFailed(false); setAutoLangs([]);
    if (d.kind !== "extra" && isAdmin) {
      const tr = await fillTranslations([d.names, d.descs], pickSource(mainLang, defaultLang, d.names));
      if (tr.error) setTrFailed(true);
      else if (tr.filled.length) { names = tr.fields[0]; descs = tr.fields[1]; setAutoLangs(tr.filled); set({ names, descs }); }
    }
    const row = {
      kind: d.kind,
      catalog_extra_id: d.kind === "extra" ? (catalogExtraId ?? d.catalogExtraId) : null,
      name_i18n: d.kind === "extra" ? null : trimI18n(names),
      description_i18n: d.kind === "package" ? trimI18n(descs) : null,
      calc: d.calc,
      amount,
      max_quantity: d.kind === "extra" ? Number(d.maxQty) : 1,
      active: d.active,
      contract_code: d.contractCode.trim() || null,
      per_person: d.calc !== "percent" && d.calc !== "free" && d.perPerson,
      vat_rate: vat,
      min_amount: d.calc === "free" ? null : min,
      max_amount: d.calc === "free" ? null : max,
      min_nights: numOrNull(d.minNights),
      max_nights: numOrNull(d.maxNights),
      free_from_nights: d.kind === "extra" ? numOrNull(d.freeFrom) : null,
      rule_trigger: d.kind === "fee" && d.weekendHoliday ? "weekend_holiday" : null,
      unlimited_km: d.kind === "extra" && d.unlimitedKm,
      // Only seasons that still exist (a deleted season drops out).
      season_ids: d.seasonIds.filter((id) => shared.seasons.some((x) => x.id === id)),
    };
    let id = d.id;
    let err: DbError = null;
    if (id) {
      ({ error: err } = await supabase.from("booking_charges").update(row).eq("id", id).eq("company_id", companyId));
    } else {
      const res = await supabase.from("booking_charges").insert({ ...row, company_id: companyId }).select("id").single();
      err = res.error; id = res.data?.id ?? null;
    }

    if (!err && id && d.kind === "package") {
      ({ error: err } = await supabase.from("booking_package_items").delete().eq("package_id", id).eq("company_id", companyId));
      const items = Object.entries(d.items).filter(([, q]) => Number(q) >= 1)
        .map(([catalog_extra_id, q]) => {
          const o = d.itemOpts[catalog_extra_id] ?? NO_OPTS;
          const inc = numOrNull(o.included);
          return {
            company_id: companyId, package_id: id!, catalog_extra_id, quantity: Number(q),
            included_units: inc, extension_amount: inc == null ? null : numOrNull(o.ext), per_person: o.perPerson, optional: o.optional,
          };
        });
      if (!err && items.length) ({ error: err } = await supabase.from("booking_package_items").insert(items));
    }

    if (!err && id) {
      ({ error: err } = await supabase.from("booking_charge_overrides").delete().eq("charge_id", id).eq("company_id", companyId));
      const ovs = Object.entries(d.overrides).filter(([, o]) => o.off || o.amount.trim() !== "")
        .map(([vehicle_id, o]) => ({ company_id: companyId, charge_id: id!, vehicle_id, disabled: o.off, amount: o.amount.trim() === "" ? null : Number(o.amount) }));
      if (!err && ovs.length) ({ error: err } = await supabase.from("booking_charge_overrides").insert(ovs));
    }

    setBusy(false);
    if (err) { setMsg({ ok: false, text: errorText(err) }); if (id && !d.id) set({ id }); return false; }
    setMsg({ ok: true, text: t("saved") });
    const wasNew = !d.id;
    set({ id });
    if (embedded) onChanged();
    else if (wasNew) onChanged(true, id ?? undefined);
    return true;
  };

  useEffect(() => { register?.({ check, save }); });

  const remove = async () => {
    if (!d.id) { onChanged(true); return; }
    if (!(await askConfirm(t("confirmDelete"), { danger: true }))) return;
    setBusy(true);
    const { error } = await supabase.from("booking_charges").delete().eq("id", d.id).eq("company_id", companyId);
    setBusy(false);
    if (error) { setMsg({ ok: false, text: errorText(error) }); return; }
    onChanged();
  };

  const calcOptions: Calc[] = d.kind === "fee" ? ["per_booking", "per_unit", "per_week", "percent", "free"] : ["per_booking", "per_unit", "per_week", "free"];
  const calcLabel = (c: Calc) => c === "per_booking" ? t("calc.perBooking") : c === "per_unit" ? unitLabel : c === "per_week" ? t("calc.perWeek") : c === "free" ? t("calc.free") : t("calc.percent");
  const changedVehicles = Object.values(d.overrides).filter((o) => o.off || o.amount.trim() !== "").length;
  const box: React.CSSProperties = embedded
    ? { display: "flex", flexDirection: "column", gap: "var(--space-3)" }
    : { border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-3)" };
  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-3)" };
  const summary: React.CSSProperties = { cursor: "pointer", fontSize: "14px", color: "rgb(var(--muted))" };
  const checkRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px" };
  const testId = `charge-card-${d.id ?? `new-${d.kind}`}`;
  const shownName = d.names[uiLang]?.trim() || d.names[defaultLang]?.trim() || Object.values(d.names).find((v) => v?.trim()) || title || "";

  // Closed: one line, e.g. "Prep fee  €89.00 per booking  [Edit]".
  if (!open) {
    return (
      <div style={{ ...box, flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", padding: "var(--space-3) var(--space-4)" }}
        data-testid={testId} data-open="false">
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: "14px", fontWeight: 600 }}>{shownName}</span>
          <span data-testid="charge-summary" style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{describe(d, t, shared)}</span>
        </div>
        <button type="button" className="btn btn-secondary" data-testid="charge-edit" onClick={() => setOpen(true)}>
          {isAdmin ? t("edit") : t("view")}
        </button>
      </div>
    );
  }

  return (
    <div style={box} data-testid={testId} data-open="true" data-catalog-id={embedded ? undefined : (d.catalogExtraId ?? undefined)}>
      {confirmDialog}
      {d.kind === "extra" ? (
        <label style={{ ...checkRow, fontWeight: 600 }}>
          <input type="checkbox" checked={d.active} disabled={disabled} data-testid="charge-offer" onChange={(e) => set({ active: e.target.checked })} />
          {embedded ? t("offerOnline") : <>{title} <span style={{ fontWeight: 400, color: "rgb(var(--muted))" }}>· {t("offerOnline")}</span></>}
        </label>
      ) : (
        <>
          <div>
            <label className="label">{t("name")} ({mainLang.toUpperCase()})</label>
            <input className="input" data-testid="charge-name" value={d.names[mainLang] ?? ""} disabled={disabled}
              placeholder={d.names[defaultLang] || (d.kind === "fee" ? t("feePlaceholder") : t("packagePlaceholder"))}
              onChange={(e) => set({ names: { ...d.names, [mainLang]: e.target.value } })} />
          </div>
          {d.kind === "package" && (
            <div>
              <label className="label">{t("perks")} ({mainLang.toUpperCase()})</label>
              <textarea className="input" rows={2} data-testid="charge-perks" value={d.descs[mainLang] ?? ""} disabled={disabled}
                placeholder={d.descs[defaultLang] || t("perksPlaceholder")} style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
                onChange={(e) => set({ descs: { ...d.descs, [mainLang]: e.target.value } })} />
            </div>
          )}
          <details>
            <summary style={summary}>{t("otherLanguages")}</summary>
            <div style={{ ...grid, marginTop: "var(--space-2)" }}>
              {otherLangs.map((l) => (
                <div key={l}>
                  <label className="label">{t("name")} ({l.toUpperCase()}){autoLangs.includes(l) ? ` · ${tAuto("auto")}` : ""}</label>
                  <input className="input" data-testid={`charge-name-${l}`} value={d.names[l] ?? ""} disabled={disabled} placeholder={d.names[mainLang] ?? ""}
                    onChange={(e) => set({ names: { ...d.names, [l]: e.target.value } })} />
                  {d.kind === "package" && (
                    <textarea className="input" rows={2} value={d.descs[l] ?? ""} disabled={disabled} placeholder={t("perks")}
                      style={{ width: "100%", marginTop: "var(--space-1)", resize: "vertical", fontFamily: "inherit" }}
                      onChange={(e) => set({ descs: { ...d.descs, [l]: e.target.value } })} />
                  )}
                </div>
              ))}
            </div>
            {isAdmin && (
              <button type="button" className="btn btn-secondary" style={{ marginTop: "var(--space-2)" }} disabled={busy}
                onClick={translateAgain} data-testid="charge-translate-again" {...hint(tHint('chargeTranslateAgain'))}>{tAuto("again")}</button>
            )}
          </details>
        </>
      )}

      {/* The price in one row: how much, how it's charged, the cap, per passenger. */}
      <div style={grid}>
        <div>
          <label className="label">{t("calcLabel")}</label>
          <select className="input" data-testid="charge-calc" value={d.calc} disabled={disabled} onChange={(e) => setPrice({ calc: e.target.value as Calc })}>
            {calcOptions.map((c) => <option key={c} value={c}>{calcLabel(c)}</option>)}
          </select>
        </div>
        {d.calc !== "free" && (
          <div>
            <label className="label">{d.calc === "percent" ? t("percentLabel") : t("amountLabel", { currency })}</label>
            <input className="input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="charge-amount" value={d.amount}
              disabled={disabled} onChange={(e) => setPrice({ amount: e.target.value })} />
          </div>
        )}
        {d.calc !== "free" && (
          <div>
            <label className="label">{t("more.maxAmount", { currency })}</label>
            <input className="input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="charge-max" value={d.maxAmount}
              placeholder={t("noLimit")} disabled={disabled} onChange={(e) => set({ maxAmount: e.target.value })} />
          </div>
        )}
        {d.kind === "extra" && (
          <div>
            <label className="label">{t("maxQty")}</label>
            <input className="input" type="number" min={1} step={1} inputMode="numeric" data-testid="charge-maxqty" value={d.maxQty}
              disabled={disabled} onChange={(e) => set({ maxQty: e.target.value })} />
          </div>
        )}
        {d.calc !== "percent" && d.calc !== "free" && (
          <label style={{ ...checkRow, alignSelf: "end", paddingBottom: "var(--space-2)" }}>
            <input type="checkbox" checked={d.perPerson} disabled={disabled} data-testid="charge-per-person" onChange={(e) => set({ perPerson: e.target.checked })} />
            {t("more.perPerson")}
          </label>
        )}
      </div>

      {d.kind === "package" && d.id && (
        <div data-testid="package-photo">
          <p className="label" style={{ margin: 0 }}>{t("packagePhoto")}</p>
          <p className="helper-text" style={{ margin: "0 0 var(--space-2)" }}>{t("packagePhotoHelper")}</p>
          <ExtraPhotoEditor companyId={companyId} extraId={d.id} photoPath={d.photoPath} isAdmin={isAdmin} table="booking_charges"
            onChanged={(path) => set({ photoPath: path })} />
          <div style={{ marginTop: "var(--space-3)" }}>
            <PhotoGalleryEditor companyId={companyId} ownerId={d.id} table="booking_charges" isAdmin={isAdmin} uiLang={uiLang} />
          </div>
        </div>
      )}

      {d.kind === "package" && (
        <div>
          <p className="label" style={{ margin: 0 }}>{t("includedExtras")}</p>
          {catalog.length === 0 ? (
            <p className="helper-text">{t("noCatalog")}</p>
          ) : (
            <div style={{ ...grid, marginTop: "var(--space-2)" }}>
              {catalog.map((item) => {
                const o = d.itemOpts[item.id] ?? NO_OPTS;
                const setOpt = (patch: Partial<ItemOpts>) => set({ itemOpts: { ...d.itemOpts, [item.id]: { ...o, ...patch } } });
                const inPackage = Number(d.items[item.id]) >= 1;
                return (
                  <div key={item.id} style={{ fontSize: "14px", display: "flex", flexDirection: "column", gap: "var(--space-1)" }} data-testid={`package-part-${item.id}`}>
                    <label>
                      {catalogName(item, uiLang)}
                      <input className="input" type="number" min={0} step={1} inputMode="numeric" placeholder="0"
                        data-testid={`package-item-${item.id}`} value={d.items[item.id] ?? ""} disabled={disabled}
                        onChange={(e) => set({ items: { ...d.items, [item.id]: e.target.value } })} />
                    </label>
                    {inPackage && (
                      <>
                        <label>
                          {t("part.included")}
                          <input className="input" type="number" min={1} step={1} inputMode="numeric" placeholder={t("part.wholeRental")}
                            data-testid={`package-included-${item.id}`} value={o.included} disabled={disabled}
                            onChange={(e) => setOpt({ included: e.target.value })} />
                        </label>
                        {o.included.trim() !== "" && (
                          <label>
                            {t("part.extension", { currency, unit: unitLabel })}
                            <input className="input" type="number" min={0} step="0.01" inputMode="decimal" placeholder="0"
                              data-testid={`package-extension-${item.id}`} value={o.ext} disabled={disabled}
                              onChange={(e) => setOpt({ ext: e.target.value })} />
                          </label>
                        )}
                        <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <input type="checkbox" checked={o.perPerson} disabled={disabled} data-testid={`package-per-person-${item.id}`}
                            onChange={(e) => setOpt({ perPerson: e.target.checked })} />
                          {t("part.perPerson")}
                        </label>
                        <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <input type="checkbox" checked={o.optional} disabled={disabled} data-testid={`package-optional-${item.id}`}
                            onChange={(e) => setOpt({ optional: e.target.checked })} />
                          {t("part.optional")}
                        </label>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Migration 192: when it applies (stay length, weekend/holiday, free from, unlimited km). */}
      <details data-testid="charge-conditions" open={!!(d.minNights || d.maxNights || d.freeFrom || d.weekendHoliday || d.unlimitedKm || d.seasonIds.length) || undefined}>
        <summary style={summary}>{t("cond.title")}</summary>
        <div style={{ ...grid, marginTop: "var(--space-2)" }}>
          <div>
            <label className="label">{t("cond.minNights")}</label>
            <input className="input" type="number" min={1} max={365} step={1} inputMode="numeric" data-testid="charge-min-nights" value={d.minNights}
              placeholder="—" disabled={disabled} onChange={(e) => set({ minNights: e.target.value })} />
          </div>
          <div>
            <label className="label">{t("cond.maxNights")}</label>
            <input className="input" type="number" min={1} max={365} step={1} inputMode="numeric" data-testid="charge-max-nights" value={d.maxNights}
              placeholder="—" disabled={disabled} onChange={(e) => set({ maxNights: e.target.value })} />
          </div>
          {d.kind === "extra" && (
            <div>
              <label className="label">{t("cond.freeFrom")}</label>
              <input className="input" type="number" min={1} max={365} step={1} inputMode="numeric" data-testid="charge-free-from" value={d.freeFrom}
                placeholder="—" disabled={disabled} onChange={(e) => set({ freeFrom: e.target.value })} />
            </div>
          )}
          {d.kind === "fee" && (
            <label style={{ ...checkRow, alignSelf: "end", paddingBottom: "var(--space-2)" }}>
              <input type="checkbox" checked={d.weekendHoliday} disabled={disabled} data-testid="charge-weekend" onChange={(e) => set({ weekendHoliday: e.target.checked })} />
              {t("cond.weekendHoliday")}
            </label>
          )}
          {d.kind === "extra" && (
            <label style={{ ...checkRow, alignSelf: "end", paddingBottom: "var(--space-2)" }}>
              <input type="checkbox" checked={d.unlimitedKm} disabled={disabled} data-testid="charge-unlimited-km" onChange={(e) => set({ unlimitedKm: e.target.checked })} />
              {t("cond.unlimitedKm")}
            </label>
          )}
        </div>
        {shared.seasons.length > 0 && (
          <fieldset data-testid="charge-seasons" style={{ border: "none", padding: 0, margin: "var(--space-2) 0 0" }}>
            <legend className="label">{t("cond.seasons")}</legend>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2) var(--space-4)" }}>
              {shared.seasons.map((x) => (
                <label key={x.id} style={checkRow}>
                  <input type="checkbox" disabled={disabled} data-testid={`charge-season-${x.id}`} checked={d.seasonIds.includes(x.id)}
                    onChange={(e) => set({ seasonIds: e.target.checked ? [...d.seasonIds, x.id] : d.seasonIds.filter((id) => id !== x.id) })} />
                  {x.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p className="helper-text" style={{ margin: "var(--space-2) 0 0" }}>{t("cond.help")}</p>
      </details>

      {/* Everything most companies never need: VAT, minimum, contract code, on/off, per vehicle. */}
      <details data-testid="charge-more">
        <summary style={summary}>{t("more.title")}{changedVehicles ? ` · ${t("summary.perVehicle", { n: changedVehicles })}` : ""}</summary>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", marginTop: "var(--space-2)" }}>
          <div style={grid}>
            <div>
              <label className="label">{t("more.vatRate")}</label>
              <input className="input" type="number" min={0} max={100} step="0.01" inputMode="decimal" data-testid="charge-vat" value={d.vatRate}
                placeholder="—" disabled={disabled} onChange={(e) => set({ vatRate: e.target.value })} />
            </div>
            {d.calc !== "free" && (
              <div>
                <label className="label">{t("more.minAmount", { currency })}</label>
                <input className="input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="charge-min" value={d.minAmount}
                  placeholder="—" disabled={disabled} onChange={(e) => set({ minAmount: e.target.value })} />
              </div>
            )}
            <div>
              <label className="label">{t("contractCode.label")}</label>
              <input className="input" data-testid="charge-contract-code" value={d.contractCode} disabled={disabled} maxLength={30}
                placeholder={t("contractCode.placeholder")} autoCapitalize="none" spellCheck={false}
                onChange={(e) => set({ contractCode: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "") })} />
              <p className="helper-text" style={{ margin: 0 }}>{t("contractCode.help")}</p>
            </div>
            {d.kind !== "extra" && (
              <label style={{ ...checkRow, alignSelf: "end", paddingBottom: "var(--space-2)" }}>
                <input type="checkbox" checked={d.active} disabled={disabled} data-testid="charge-active" onChange={(e) => set({ active: e.target.checked })} />
                {t("active")}
              </label>
            )}
          </div>
          {vehicles.length > 0 && (
            <details>
              <summary style={summary}>{t("perVehicle")}{changedVehicles ? ` (${changedVehicles})` : ""}</summary>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
                {vehicles.map((v) => {
                  const o = d.overrides[v.id] ?? { off: false, amount: "" };
                  const setO = (patch: Partial<typeof o>) => set({ overrides: { ...d.overrides, [v.id]: { ...o, ...patch } } });
                  return (
                    <div key={v.id} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", fontSize: "14px" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", minWidth: "180px" }}>
                        <input type="checkbox" checked={!o.off} disabled={disabled} data-testid={`override-on-${v.id}`} onChange={(e) => setO({ off: !e.target.checked })} />
                        {v.name}
                      </label>
                      <input className="input" type="number" min={0} step="0.01" inputMode="decimal" placeholder={t("standardAmount")}
                        data-testid={`override-amount-${v.id}`} value={o.amount} disabled={disabled || o.off}
                        onChange={(e) => setO({ amount: e.target.value })} style={{ maxWidth: "160px" }} />
                    </div>
                  );
                })}
              </div>
            </details>
          )}
        </div>
      </details>

      {isAdmin && !embedded && (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { void save(); }} data-testid="charge-save">{t("save")}</button>
          {d.id && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)} data-testid="charge-close">{t("close")}</button>}
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={remove} data-testid="charge-delete" {...hint(tHint('chargeDelete'))}>{t("delete")}</button>
          {msg && (
            <span data-testid="charge-msg" role="status" style={{ fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</span>
          )}
        </div>
      )}
      {embedded && msg && !msg.ok && (
        <span data-testid="charge-msg" role="status" style={{ fontSize: "14px", color: "rgb(var(--danger))" }}>{msg.text}</span>
      )}
      {d.kind !== "extra" && <TranslationStatus testId="charge-translated" filled={autoLangs} failed={trFailed} />}
    </div>
  );
}

// ── Shared data: fees, extra prices, packages ───────────────────────────────

export type ChargesData = {
  charges: ChargeRow[]; items: ItemRow[]; overrides: OverrideRow[]; loaded: boolean; reload: () => void;
};

/** One load for the whole Extras tab: the fees and packages sections and every extra's price card. */
export function useCharges(companyId: string | undefined): ChargesData {
  const supabase = createClient();
  const [charges, setCharges] = useState<ChargeRow[]>([]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [overrides, setOverrides] = useState<OverrideRow[]>([]);
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    (async () => {
      const [c, i, o] = await Promise.all([
        supabase.from("booking_charges").select("id, kind, catalog_extra_id, name_i18n, description_i18n, calc, amount, max_quantity, active, sort_order, contract_code, per_person, vat_rate, min_amount, max_amount, min_nights, max_nights, free_from_nights, rule_trigger, unlimited_km, season_ids, photo_path").eq("company_id", companyId).order("sort_order").order("created_at"),
        supabase.from("booking_package_items").select("package_id, catalog_extra_id, quantity, included_units, extension_amount, per_person, optional").eq("company_id", companyId),
        supabase.from("booking_charge_overrides").select("charge_id, vehicle_id, disabled, amount").eq("company_id", companyId),
      ]);
      if (cancelled) return;
      setCharges((c.data ?? []) as ChargeRow[]);
      setItems((i.data ?? []) as ItemRow[]);
      setOverrides((o.data ?? []) as OverrideRow[]);
      setLoaded(true);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on company change or after a save/delete
  }, [companyId, version]);
  return { charges, items, overrides, loaded, reload: () => setVersion((v) => v + 1) };
}

/** Free (calc "free"), paid, or not priced yet (no row / not offered online): how an extra is grouped. */
export function extraPriceGroup(data: ChargesData, extraId: string): "free" | "paid" | "unpriced" {
  const row = data.charges.find((c) => c.kind === "extra" && c.catalog_extra_id === extraId);
  if (!row || !row.active) return "unpriced";
  return row.calc === "free" ? "free" : "paid";
}

/** The price part of one extra's card; the extra's own Save saves it (Extras & fees redesign). */
export function ExtraPrice({ extraId, data, shared, register, preset }: {
  extraId: string | null; data: ChargesData; shared: Shared; register: (saver: PriceSaver) => void;
  /** A new extra: "free" in the Included box, "per_booking" in the paid one. */
  preset?: "free" | "per_booking";
}) {
  const row = extraId ? data.charges.find((c) => c.kind === "extra" && c.catalog_extra_id === extraId) ?? null : null;
  const initial = toDraft(row, "extra", data.items, data.overrides, extraId);
  if (!extraId && preset) { initial.calc = preset; initial.active = preset === "free"; }
  return (
    <ChargeCard key={`extra-${extraId ?? "new"}`} embedded register={register} shared={shared} initial={initial} onChanged={() => data.reload()} />
  );
}

/** "€10.00 per day · max €70.00 per booking": an extra's price in one line, for its closed card. */
export function ExtraSummary({ extraId, data, shared }: { extraId: string; data: ChargesData; shared: Shared }) {
  const t = useTranslations("staffPricing.charges");
  const row = data.charges.find((c) => c.kind === "extra" && c.catalog_extra_id === extraId) ?? null;
  return <span data-testid="extra-summary">{describe(toDraft(row, "extra", data.items, data.overrides, extraId), t, shared)}</span>;
}

// ── Fees, extras and packages sections ──────────────────────────────────────

export default function ChargesSection(props: Shared & {
  card: React.CSSProperties; cardHead: React.CSSProperties; cardBody: React.CSSProperties; h2: React.CSSProperties; helper: React.CSSProperties;
  /** Only this part (the Extras tab shows fees first, then the extras, then packages). */
  only?: "fee" | "package";
  data: ChargesData;
  /** Heading prefix, e.g. "1." for the guided order. */
  step?: string;
}) {
  const { isAdmin, catalog, uiLang, card, cardHead, cardBody, h2, helper, only, data, step } = props;
  const t = useTranslations("staffPricing.charges");
  const tHint = useTranslations('hints');
  const [newCards, setNewCards] = useState<{ key: number; kind: Kind }[]>([]);
  // A new fee or package stays open after its first Save (it comes back under its database id).
  const [openIds, setOpenIds] = useState<string[]>([]);
  const { charges, loaded } = data;

  if (!loaded) return null;

  const reloadAfter = (newKey?: number) => (removedNewKey?: boolean, savedId?: string) => {
    if (savedId) setOpenIds((prev) => [...prev, savedId]);
    if (removedNewKey && newKey !== undefined) setNewCards((prev) => prev.filter((n) => n.key !== newKey));
    data.reload();
  };
  const items = data.items;
  const overrides = data.overrides;
  const addNew = (kind: Kind) => setNewCards((prev) => [...prev, { key: Date.now(), kind }]);

  const section = (kind: "fee" | "package") => (
    <section style={card} key={kind} id={kind === "fee" ? "fees" : "packages"}>
      <div style={cardHead}>
        <h2 style={h2}>{step ? `${step} ` : ""}{kind === "fee" ? t("fees.title") : t("packages.title")}</h2>
        <p style={helper}>{kind === "fee" ? t("fees.helper") : t("packages.helper")}</p>
      </div>
      <div style={cardBody}>
        {charges.filter((c) => c.kind === kind).map((c) => (
          <ChargeCard key={c.id} initial={toDraft(c, kind, items, overrides)} shared={props} onChanged={reloadAfter()} startOpen={openIds.includes(c.id)} />
        ))}
        {newCards.filter((n) => n.kind === kind).map((n) => (
          <ChargeCard key={`new-${n.key}`} initial={toDraft(null, kind, [], [])} shared={props} onChanged={reloadAfter(n.key)} />
        ))}
        {charges.every((c) => c.kind !== kind) && newCards.every((n) => n.kind !== kind) && (
          <p style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{kind === "fee" ? t("fees.empty") : t("packages.empty")}</p>
        )}
        {isAdmin && (
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => addNew(kind)} data-testid={`add-${kind}`}>
              {kind === "fee" ? t("fees.add") : t("packages.add")}
            </button>
          </div>
        )}
      </div>
    </section>
  );

  const activeCatalog = catalog.filter((x) => x.active);

  if (only) return section(only);

  return (
    <>
      {section("fee")}

      <section style={card}>
        <div style={cardHead}>
          <h2 style={h2}>{t("extras.title")}</h2>
          <p style={helper}>
            {t("extras.helper")}{" "}
            <a href="#extras-catalog" data-testid="extras-catalog-link" {...hint(tHint('stExtrasCatalogLink'))}>{t("extras.catalogLink")}</a>
          </p>
        </div>
        <div style={cardBody}>
          {activeCatalog.length === 0 && <p style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("noCatalog")}</p>}
          {activeCatalog.map((item) => {
            const row = charges.find((c) => c.kind === "extra" && c.catalog_extra_id === item.id) ?? null;
            return (
              <ChargeCard key={`extra-${item.id}`} title={catalogName(item, uiLang)} shared={props}
                initial={toDraft(row, "extra", items, overrides, item.id)} onChanged={reloadAfter()} />
            );
          })}
        </div>
      </section>

      {section("package")}
    </>
  );
}
