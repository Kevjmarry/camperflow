"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import type { ExtraCatalogItem } from "@/contexts/ThemeContext";
import { locales, type Locale } from "@/i18n";

// Booking system PR 2: fees, priced extras and packages (migration 094).

type Kind = "fee" | "extra" | "package";
type Calc = "per_booking" | "per_unit" | "percent";
type I18n = Partial<Record<Locale, string>>;
type DbError = { code?: string; message?: string } | null;
// Digital contracts (migration 108): the company's own short code for a charge, used by contract
// templates as {{extra.CODE…}} (lowercase letters, digits and "_", unique per company).
const CONTRACT_CODE_RE = /^[a-z][a-z0-9_]{0,29}$/;

type ChargeRow = {
  id: string; kind: Kind; catalog_extra_id: string | null; name_i18n: I18n | null; description_i18n: I18n | null;
  calc: Calc; amount: number; max_quantity: number; active: boolean; sort_order: number;
  contract_code: string | null;
};
type ItemRow = { package_id: string; catalog_extra_id: string; quantity: number };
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
  items: Record<string, string>;                               // catalog id → quantity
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
  currency: string;
  errorText: (err: DbError) => string;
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
    amount: row ? String(row.amount) : "",
    maxQty: row ? String(row.max_quantity) : "1",
    active: row ? row.active : kind !== "extra",
    contractCode: row?.contract_code ?? "",
    items: Object.fromEntries(items.filter(own).map((i) => [i.catalog_extra_id, String(i.quantity)])),
    overrides: Object.fromEntries(overrides.filter(own).map((o) => [o.vehicle_id, { off: o.disabled, amount: o.amount == null ? "" : String(o.amount) }])),
  };
}

const trimI18n = (v: I18n): I18n | null => {
  const out: I18n = {};
  for (const l of locales) if (v[l]?.trim()) out[l] = v[l]!.trim();
  return Object.keys(out).length ? out : null;
};

// ── One editable fee / extra / package ───────────────────────────────────────

function ChargeCard({ initial, title, shared, onChanged }: {
  initial: Draft; title?: string; shared: Shared; onChanged: (removedNewKey?: boolean) => void;
}) {
  const t = useTranslations("staffPricing.charges");
  const supabase = createClient();
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { companyId, isAdmin, vehicles, catalog, defaultLang, uiLang, unitLabel, currency, errorText } = shared;
  const disabled = !isAdmin || busy;
  const otherLangs = locales.filter((l) => l !== defaultLang);
  const set = (patch: Partial<Draft>) => setD((prev) => ({ ...prev, ...patch }));

  const save = async () => {
    setMsg(null);
    const amount = Number(d.amount);
    if (d.kind !== "extra" && !d.names[defaultLang]?.trim()) { setMsg({ ok: false, text: t("errors.nameRequired", { lang: defaultLang.toUpperCase() }) }); return; }
    if (d.amount.trim() === "" || !Number.isFinite(amount) || amount < 0) { setMsg({ ok: false, text: t("errors.amount") }); return; }
    if (d.calc === "percent" && amount > 100) { setMsg({ ok: false, text: t("errors.percent") }); return; }
    if (d.kind === "extra" && !(Number(d.maxQty) >= 1)) { setMsg({ ok: false, text: t("errors.maxQty") }); return; }
    if (d.contractCode.trim() && !CONTRACT_CODE_RE.test(d.contractCode.trim())) { setMsg({ ok: false, text: t("contractCode.invalid") }); return; }

    setBusy(true);
    const row = {
      kind: d.kind,
      catalog_extra_id: d.kind === "extra" ? d.catalogExtraId : null,
      name_i18n: d.kind === "extra" ? null : trimI18n(d.names),
      description_i18n: d.kind === "package" ? trimI18n(d.descs) : null,
      calc: d.calc,
      amount,
      max_quantity: d.kind === "extra" ? Number(d.maxQty) : 1,
      active: d.active,
      contract_code: d.contractCode.trim() || null,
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
        .map(([catalog_extra_id, q]) => ({ company_id: companyId, package_id: id!, catalog_extra_id, quantity: Number(q) }));
      if (!err && items.length) ({ error: err } = await supabase.from("booking_package_items").insert(items));
    }

    if (!err && id) {
      ({ error: err } = await supabase.from("booking_charge_overrides").delete().eq("charge_id", id).eq("company_id", companyId));
      const ovs = Object.entries(d.overrides).filter(([, o]) => o.off || o.amount.trim() !== "")
        .map(([vehicle_id, o]) => ({ company_id: companyId, charge_id: id!, vehicle_id, disabled: o.off, amount: o.amount.trim() === "" ? null : Number(o.amount) }));
      if (!err && ovs.length) ({ error: err } = await supabase.from("booking_charge_overrides").insert(ovs));
    }

    setBusy(false);
    if (err) { setMsg({ ok: false, text: errorText(err) }); if (id && !d.id) set({ id }); return; }
    setMsg({ ok: true, text: t("saved") });
    const wasNew = !d.id;
    set({ id });
    if (wasNew && d.kind !== "extra") onChanged(true);
  };

  const remove = async () => {
    if (!d.id) { onChanged(true); return; }
    if (!window.confirm(t("confirmDelete"))) return;
    setBusy(true);
    const { error } = await supabase.from("booking_charges").delete().eq("id", d.id).eq("company_id", companyId);
    setBusy(false);
    if (error) { setMsg({ ok: false, text: errorText(error) }); return; }
    // Extra cards stay on screen (they follow the extras list): reset to "not offered".
    if (d.kind === "extra") setD(toDraft(null, "extra", [], [], d.catalogExtraId));
    onChanged();
  };

  const calcOptions: Calc[] = d.kind === "fee" ? ["per_booking", "per_unit", "percent"] : ["per_booking", "per_unit"];
  const calcLabel = (c: Calc) => c === "per_booking" ? t("calc.perBooking") : c === "per_unit" ? unitLabel : t("calc.percent");
  const changedVehicles = Object.values(d.overrides).filter((o) => o.off || o.amount.trim() !== "").length;
  const box: React.CSSProperties = { border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-3)" };
  const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-3)" };
  const summary: React.CSSProperties = { cursor: "pointer", fontSize: "14px", color: "rgb(var(--muted))" };

  return (
    <div style={box} data-testid={`charge-card-${d.id ?? `new-${d.kind}`}`} data-catalog-id={d.catalogExtraId ?? undefined}>
      {d.kind === "extra" ? (
        <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", fontWeight: 600 }}>
          <input type="checkbox" checked={d.active} disabled={disabled} data-testid="charge-offer" onChange={(e) => set({ active: e.target.checked })} />
          {title} <span style={{ fontWeight: 400, color: "rgb(var(--muted))" }}>· {t("offerOnline")}</span>
        </label>
      ) : (
        <>
          <div>
            <label className="label">{t("name")} ({defaultLang.toUpperCase()})</label>
            <input className="input" data-testid="charge-name" value={d.names[defaultLang] ?? ""} disabled={disabled}
              placeholder={d.kind === "fee" ? t("feePlaceholder") : t("packagePlaceholder")}
              onChange={(e) => set({ names: { ...d.names, [defaultLang]: e.target.value } })} />
          </div>
          {d.kind === "package" && (
            <div>
              <label className="label">{t("perks")} ({defaultLang.toUpperCase()})</label>
              <textarea className="input" rows={2} data-testid="charge-perks" value={d.descs[defaultLang] ?? ""} disabled={disabled}
                placeholder={t("perksPlaceholder")} style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
                onChange={(e) => set({ descs: { ...d.descs, [defaultLang]: e.target.value } })} />
            </div>
          )}
          <details>
            <summary style={summary}>{t("otherLanguages")}</summary>
            <div style={{ ...grid, marginTop: "var(--space-2)" }}>
              {otherLangs.map((l) => (
                <div key={l}>
                  <label className="label">{t("name")} ({l.toUpperCase()})</label>
                  <input className="input" value={d.names[l] ?? ""} disabled={disabled} placeholder={d.names[defaultLang] ?? ""}
                    onChange={(e) => set({ names: { ...d.names, [l]: e.target.value } })} />
                  {d.kind === "package" && (
                    <textarea className="input" rows={2} value={d.descs[l] ?? ""} disabled={disabled} placeholder={t("perks")}
                      style={{ width: "100%", marginTop: "var(--space-1)", resize: "vertical", fontFamily: "inherit" }}
                      onChange={(e) => set({ descs: { ...d.descs, [l]: e.target.value } })} />
                  )}
                </div>
              ))}
            </div>
          </details>
        </>
      )}

      <div style={grid}>
        <div>
          <label className="label">{d.calc === "percent" ? t("percentLabel") : t("amountLabel", { currency })}</label>
          <input className="input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="charge-amount" value={d.amount}
            disabled={disabled} onChange={(e) => set({ amount: e.target.value })} />
        </div>
        <div>
          <label className="label">{t("calcLabel")}</label>
          <select className="input" data-testid="charge-calc" value={d.calc} disabled={disabled} onChange={(e) => set({ calc: e.target.value as Calc })}>
            {calcOptions.map((c) => <option key={c} value={c}>{calcLabel(c)}</option>)}
          </select>
        </div>
        {d.kind === "extra" && (
          <div>
            <label className="label">{t("maxQty")}</label>
            <input className="input" type="number" min={1} step={1} inputMode="numeric" data-testid="charge-maxqty" value={d.maxQty}
              disabled={disabled} onChange={(e) => set({ maxQty: e.target.value })} />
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
          <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", alignSelf: "end", paddingBottom: "var(--space-2)" }}>
            <input type="checkbox" checked={d.active} disabled={disabled} onChange={(e) => set({ active: e.target.checked })} />
            {t("active")}
          </label>
        )}
      </div>

      {d.kind === "package" && (
        <div>
          <p className="label" style={{ margin: 0 }}>{t("includedExtras")}</p>
          {catalog.length === 0 ? (
            <p className="helper-text">{t("noCatalog")}</p>
          ) : (
            <div style={{ ...grid, marginTop: "var(--space-2)" }}>
              {catalog.map((item) => (
                <label key={item.id} style={{ fontSize: "14px" }}>
                  {catalogName(item, uiLang)}
                  <input className="input" type="number" min={0} step={1} inputMode="numeric" placeholder="0"
                    data-testid={`package-item-${item.id}`} value={d.items[item.id] ?? ""} disabled={disabled}
                    onChange={(e) => set({ items: { ...d.items, [item.id]: e.target.value } })} />
                </label>
              ))}
            </div>
          )}
        </div>
      )}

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

      {isAdmin && (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={save} data-testid="charge-save">{t("save")}</button>
          {(d.id || d.kind !== "extra") && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={remove} data-testid="charge-delete">{t("delete")}</button>
          )}
          {msg && (
            <span data-testid="charge-msg" role="status" style={{ fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</span>
          )}
        </div>
      )}
    </div>
  );
}

// ── Fees, extras and packages sections ──────────────────────────────────────

export default function ChargesSection(props: Shared & { card: React.CSSProperties; cardHead: React.CSSProperties; cardBody: React.CSSProperties; h2: React.CSSProperties; helper: React.CSSProperties }) {
  const { companyId, isAdmin, catalog, uiLang, card, cardHead, cardBody, h2, helper } = props;
  const t = useTranslations("staffPricing.charges");
  const supabase = createClient();
  const [charges, setCharges] = useState<ChargeRow[]>([]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [overrides, setOverrides] = useState<OverrideRow[]>([]);
  const [newCards, setNewCards] = useState<{ key: number; kind: Kind }[]>([]);
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [c, i, o] = await Promise.all([
        supabase.from("booking_charges").select("id, kind, catalog_extra_id, name_i18n, description_i18n, calc, amount, max_quantity, active, sort_order, contract_code").eq("company_id", companyId).order("sort_order").order("created_at"),
        supabase.from("booking_package_items").select("package_id, catalog_extra_id, quantity").eq("company_id", companyId),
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

  if (!loaded) return null;

  const reloadAfter = (newKey?: number) => (removedNewKey?: boolean) => {
    if (removedNewKey && newKey !== undefined) setNewCards((prev) => prev.filter((n) => n.key !== newKey));
    setVersion((v) => v + 1);
  };
  const addNew = (kind: Kind) => setNewCards((prev) => [...prev, { key: Date.now(), kind }]);

  const section = (kind: "fee" | "package") => (
    <section style={card} key={kind}>
      <div style={cardHead}>
        <h2 style={h2}>{kind === "fee" ? t("fees.title") : t("packages.title")}</h2>
        <p style={helper}>{kind === "fee" ? t("fees.helper") : t("packages.helper")}</p>
      </div>
      <div style={cardBody}>
        {charges.filter((c) => c.kind === kind).map((c) => (
          <ChargeCard key={c.id} initial={toDraft(c, kind, items, overrides)} shared={props} onChanged={reloadAfter()} />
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

  return (
    <>
      {section("fee")}

      <section style={card}>
        <div style={cardHead}>
          <h2 style={h2}>{t("extras.title")}</h2>
          <p style={helper}>
            {t("extras.helper")}{" "}
            <Link href={`/${uiLang}/staff/company`} data-testid="extras-catalog-link">{t("extras.catalogLink")}</Link>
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
