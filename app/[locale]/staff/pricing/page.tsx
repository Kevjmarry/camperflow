"use client";

import { useState, useEffect, FormEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import BackLink from "@/components/staff/BackLink";
import { createClient } from "@/lib/supabase/client";
import { useTheme, type ExtraCatalogItem } from "@/contexts/ThemeContext";
import { locales, type Locale } from "@/i18n";
import ChargesSection from "./ChargesSection";
import RebookDiscountSettings from "@/components/staff/RebookDiscountSettings";
import ExtrasCatalogSection from "./ExtrasCatalogSection";
import SeasonCalendar from "./SeasonCalendar";
import MileageSettings from "@/components/staff/MileageSettings";
import { useCompanyAddon } from "@/components/staff/useCompanyAddon";
import AddonLocked from "@/components/staff/billing/AddonLocked";

// Booking system PR 1: rental prices per vehicle, with seasons (migration 093).

type Vehicle = { id: string; name: string; registration: string };
type SeasonRange = { start_date: string; end_date: string };
/** Migration 141: a season can have several date ranges (start_date/end_date = their span). */
type Season = { id: string; name: string; start_date: string; end_date: string; min_nights: number | null; ranges: SeasonRange[] };
type Rate = { id: string; vehicle_id: string; season_id: string | null; price: number; min_nights: number | null };
/** Editable cell values, keyed by `${vehicleId}:${seasonId ?? "base"}`. */
type Cell = { price: string; minNights: string };

const CURRENCIES = ["EUR", "CHF", "GBP", "CZK", "PLN", "HUF", "SEK", "NOK", "DKK", "USD"];
type RangeForm = { start: string; end: string };
const emptySeasonForm: { id: string; name: string; ranges: RangeForm[]; minNights: string } = { id: "", name: "", ranges: [{ start: "", end: "" }], minNights: "" };

const cellKey = (vehicleId: string, seasonId: string | null) => `${vehicleId}:${seasonId ?? "base"}`;

// Density audit: three tabs, chosen by the address hash so links (and the setup checklist) land
// on the right one. #extras… / #fees / #charges / #packages → extras, #rules / #pricing-general /
// #mileage / #rebook → rules, #prices / #vehicle-prices → prices, anything else → seasons (first tab).
type PricingTab = "seasons" | "prices" | "extras" | "rules";
const PRICING_TABS: PricingTab[] = ["seasons", "prices", "extras", "rules"];
function tabFromHash(hash: string): PricingTab {
  const h = hash.replace(/^#/, "");
  if (/^(extras|fees|charges|packages)/.test(h)) return "extras";
  if (/^(rules|pricing-general|mileage|rebook)/.test(h)) return "rules";
  if (/^(prices|vehicle-prices)/.test(h)) return "prices";
  return "seasons";
}

function Message({ msg, testId }: { msg: { ok: boolean; text: string } | null; testId: string }) {
  if (!msg) return null;
  return (
    <p data-testid={testId} role="status" style={{ margin: 0, fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>
      {msg.text}
    </p>
  );
}

export default function PricingPage() {
  const { locale } = useParams<{ locale: string }>();
  const router = useRouter();
  const supabase = createClient();
  const { company, loading: themeLoading } = useTheme();
  const onlineBooking = useCompanyAddon("online_booking");
  const t = useTranslations("staffPricing");

  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);

  const [priceUnit, setPriceUnit] = useState<"night" | "day">("night");
  const [currency, setCurrency] = useState("EUR");
  const [showPrices, setShowPrices] = useState(false);
  const [generalMsg, setGeneralMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [catalog, setCatalog] = useState<ExtraCatalogItem[]>([]);
  const [defaultLang, setDefaultLang] = useState<Locale>("en");

  const [seasonForm, setSeasonForm] = useState(emptySeasonForm);
  const [seasonMsg, setSeasonMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<PricingTab>(() => (typeof window === "undefined" ? "seasons" : tabFromHash(window.location.hash)));
  useEffect(() => {
    const onHash = () => setTab(tabFromHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const openTab = (k: PricingTab) => {
    setTab(k);
    try { window.history.replaceState(null, "", `#${k}`); } catch { /* ignore */ }
  };
  const [pricesMsg, setPricesMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const errorText = (err: { code?: string; message?: string } | null) => {
    if (err?.code === "23P01") return t("errors.overlap");
    if (err?.code === "23514") return t("errors.invalid");
    if (err?.code === "42501") return t("errors.noPermission");
    return err?.message || t("errors.saveFailed");
  };

  // ── Auth / role ────────────────────────────────────────────────────────────

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace(`/${locale}/staff/login`); return; }
      const { data: profile } = await supabase
        .from("staff_profiles")
        .select("role, can_manage")
        .eq("auth_user_id", user.id)
        .maybeSingle();
      if (profile) setIsAdmin(profile.role === "admin" || profile.can_manage === true);
    };
    init();
  }, [supabase, locale, router]);

  // ── Load ───────────────────────────────────────────────────────────────────

  const load = async () => {
    if (!company?.id) return;
    const [settingsRes, vehiclesRes, seasonsRes, ratesRes, rangesRes] = await Promise.all([
      supabase.from("company_settings").select("booking_price_unit, booking_currency, extras_catalog, default_guest_language, widget_show_prices").eq("id", company.id).maybeSingle(),
      supabase.from("vehicles").select("id, name, registration").eq("company_id", company.id).order("name"),
      supabase.from("rate_seasons").select("id, name, start_date, end_date, min_nights").eq("company_id", company.id).order("start_date"),
      supabase.from("vehicle_rates").select("id, vehicle_id, season_id, price, min_nights").eq("company_id", company.id),
      supabase.from("rate_season_ranges").select("season_id, start_date, end_date").eq("company_id", company.id).order("start_date"),
    ]);
    const settings = settingsRes.data as {
      booking_price_unit?: "night" | "day"; booking_currency?: string; widget_show_prices?: boolean;
      extras_catalog?: ExtraCatalogItem[] | null; default_guest_language?: string | null;
    } | null;
    if (settings) {
      setPriceUnit(settings.booking_price_unit ?? "night");
      setCurrency(settings.booking_currency ?? "EUR");
      setShowPrices(settings.widget_show_prices === true);
      setCatalog(settings.extras_catalog ?? []);
      const lang = (settings.default_guest_language ?? "").toLowerCase();
      setDefaultLang((locales as readonly string[]).includes(lang) ? (lang as Locale) : "en");
    }
    const rateRows = (ratesRes.data ?? []) as Rate[];
    setVehicles((vehiclesRes.data ?? []) as Vehicle[]);
    const rangeRows = (rangesRes.data ?? []) as (SeasonRange & { season_id: string })[];
    setSeasons(((seasonsRes.data ?? []) as Omit<Season, "ranges">[]).map((x) => ({
      ...x,
      ranges: rangeRows.filter((r) => r.season_id === x.id).map(({ start_date, end_date }) => ({ start_date, end_date })),
    })));
    setRates(rateRows);
    const nextCells: Record<string, Cell> = {};
    for (const r of rateRows) {
      nextCells[cellKey(r.vehicle_id, r.season_id)] = {
        price: String(r.price),
        minNights: r.min_nights == null ? "" : String(r.min_nights),
      };
    }
    setCells(nextCells);
    setLoading(false);
  };

  useEffect(() => {
    if (company?.id) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the company changes
  }, [company?.id]);

  // ── General settings ───────────────────────────────────────────────────────

  const saveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    if (!company?.id) return;
    setBusy(true); setGeneralMsg(null);
    const { error } = await supabase
      .from("company_settings")
      .update({ booking_price_unit: priceUnit, booking_currency: currency, widget_show_prices: showPrices })
      .eq("id", company.id);
    setGeneralMsg(error ? { ok: false, text: errorText(error) } : { ok: true, text: t("saved") });
    setBusy(false);
  };

  // ── Seasons ────────────────────────────────────────────────────────────────

  const saveSeason = async (e: FormEvent) => {
    e.preventDefault();
    if (!company?.id) return;
    const f = seasonForm;
    const ranges = f.ranges.filter((r) => r.start || r.end);
    if (!f.name.trim() || ranges.length === 0 || ranges.some((r) => !r.start || !r.end)) { setSeasonMsg({ ok: false, text: t("errors.seasonRequired") }); return; }
    if (ranges.some((r) => r.end < r.start)) { setSeasonMsg({ ok: false, text: t("errors.endBeforeStart") }); return; }
    setBusy(true); setSeasonMsg(null);
    // Migration 141: the season and all its date ranges in one call (overlaps are refused).
    const { error } = await supabase.rpc("save_rate_season", {
      p_id: f.id || null,
      p_name: f.name.trim(),
      p_min_nights: f.minNights ? Number(f.minNights) : null,
      p_ranges: ranges.map((r) => ({ start_date: r.start, end_date: r.end })),
    });
    if (error) {
      setSeasonMsg({ ok: false, text: errorText(error) });
    } else {
      setSeasonMsg({ ok: true, text: t("saved") });
      setSeasonForm(emptySeasonForm);
      await load();
    }
    setBusy(false);
  };

  const deleteSeason = async (s: Season) => {
    if (!company?.id || !window.confirm(t("seasons.confirmDelete", { name: s.name }))) return;
    setBusy(true); setSeasonMsg(null);
    const { error } = await supabase.from("rate_seasons").delete().eq("id", s.id).eq("company_id", company.id);
    setSeasonMsg(error ? { ok: false, text: errorText(error) } : { ok: true, text: t("seasons.deleted") });
    if (!error) await load();
    setBusy(false);
  };

  // ── Vehicle prices ─────────────────────────────────────────────────────────

  const setCell = (key: string, patch: Partial<Cell>) =>
    setCells((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { price: "", minNights: "" }), ...patch } }));

  const savePrices = async () => {
    if (!company?.id) return;
    setBusy(true); setPricesMsg(null);
    const existing = new Map(rates.map((r) => [cellKey(r.vehicle_id, r.season_id), r]));
    const ops: PromiseLike<{ error: { code?: string; message?: string } | null }>[] = [];

    for (const v of vehicles) {
      for (const seasonId of [null, ...seasons.map((s) => s.id)]) {
        const key = cellKey(v.id, seasonId);
        const cell = cells[key];
        const old = existing.get(key);
        const priceStr = cell?.price.trim() ?? "";
        const minStr = seasonId === null ? (cell?.minNights.trim() ?? "") : "";
        if (!priceStr) {
          if (old) ops.push(supabase.from("vehicle_rates").delete().eq("id", old.id).eq("company_id", company.id));
          continue;
        }
        const price = Number(priceStr);
        const minNights = minStr ? Number(minStr) : null;
        if (old && Number(old.price) === price && (old.min_nights ?? null) === minNights) continue;
        if (old) {
          ops.push(supabase.from("vehicle_rates").update({ price, min_nights: minNights }).eq("id", old.id).eq("company_id", company.id));
        } else {
          ops.push(supabase.from("vehicle_rates").insert({
            company_id: company.id, vehicle_id: v.id, season_id: seasonId, price, min_nights: minNights,
          }));
        }
      }
    }

    const results = await Promise.all(ops);
    const failed = results.find((r) => r.error);
    setPricesMsg(failed ? { ok: false, text: errorText(failed.error) } : { ok: true, text: t("saved") });
    await load();
    setBusy(false);
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const unitLabel = priceUnit === "day" ? t("general.perDay") : t("general.perNight");
  // "+ New season" brush on the calendar: the picked days fill the season form (a new range each
  // time), then staff name the season and press Add season.
  const pickNewRange = (start: string, end: string) => {
    setSeasonForm((f) => {
      if (f.id) return { ...emptySeasonForm, ranges: [{ start, end }] };
      const kept = f.ranges.filter((r) => r.start || r.end);
      return { ...f, ranges: [...kept, { start, end }] };
    });
    const name = document.getElementById("season_name");
    name?.scrollIntoView({ block: "center", behavior: "smooth" });
    (name as HTMLInputElement | null)?.focus({ preventScroll: true });
  };

  const disabled = !isAdmin || busy;

  const card: React.CSSProperties = { border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)" };
  const cardHead: React.CSSProperties = { padding: "var(--space-5) var(--space-6)", borderBottom: "1px solid rgb(var(--border))" };
  const cardBody: React.CSSProperties = { padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-5)" };
  const h2: React.CSSProperties = { fontSize: "16px", fontWeight: 600, color: "rgb(var(--text))", margin: 0 };
  const helper: React.CSSProperties = { fontSize: "14px", color: "rgb(var(--muted))", margin: "var(--space-2) 0 0", lineHeight: 1.5 };

  if (loading && (themeLoading || company?.id)) {
    return <PageContainer maxWidth="1400px"><p style={{ color: "rgb(var(--muted))" }}>{t("loading")}</p></PageContainer>;
  }

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div><BackLink href={`/${locale}/staff`}>{t("back")}</BackLink></div>
        <div className="surface page-surface">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>

            <div>
              <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0 }}>{t("title")}</h1>
              <p style={helper}>{t("subtitle")}</p>
              <p data-testid="pricing-required-hint" style={helper}>{t("requiredHint")}</p>
              {onlineBooking === false && (
                <AddonLocked addon="online_booking" feature="pricing" variant="inline" testId="pricing-addon-off" />
              )}
              {!isAdmin && <p data-testid="pricing-readonly" style={{ ...helper, fontStyle: "italic" }}>{t("readOnly")}</p>}
            </div>

            <div role="tablist" data-testid="pricing-tabs" style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", borderBottom: "1px solid rgb(var(--border))", paddingBottom: "var(--space-3)" }}>
              {PRICING_TABS.map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`pricing-tab-${k}`}
                  onClick={() => openTab(k)} className={tab === k ? "btn btn-primary" : "btn btn-secondary"}
                  style={{ fontSize: "14px", padding: "6px 14px" }}>
                  {t(`tabs.${k}`)}
                </button>
              ))}
            </div>

            {tab === "seasons" && (<>
            {/* ── Seasons ─────────────────────────────────────────────── */}
            <section id="seasons" style={card}>
              <div style={cardHead}>
                <h2 style={h2}>{t("seasons.title")}</h2>
                <p style={helper}>{t("seasons.helper")}</p>
              </div>
              <div style={cardBody}>
                <SeasonCalendar seasons={seasons} canEdit={isAdmin} onSaved={load}
                  onNewRange={isAdmin ? pickNewRange : undefined}
                  closed={isAdmin && company?.id && vehicles.length ? { companyId: company.id, vehicles: vehicles.map((v) => ({ id: v.id, name: v.name })) } : undefined}
                  pending={seasonForm.id ? [] : seasonForm.ranges.map((r) => ({ start_date: r.start, end_date: r.end }))} />
                {seasons.length === 0 ? (
                  <p style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("seasons.empty")}</p>
                ) : (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                    {seasons.map((s) => (
                      <li key={s.id} data-testid={`season-row-${s.id}`} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", padding: "var(--space-3)", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)" }}>
                        <div style={{ fontSize: "14px" }}>
                          <strong>{s.name}</strong>
                          <div style={{ color: "rgb(var(--muted))" }}>
                            {(s.ranges.length ? s.ranges : [s]).map((r) => `${r.start_date} → ${r.end_date}`).join(", ")}
                            {s.min_nights ? ` · ${t("seasons.minNightsShort", { n: s.min_nights })}` : ""}
                          </div>
                        </div>
                        {isAdmin && (
                          <div style={{ display: "flex", gap: "var(--space-2)" }}>
                            <button type="button" className="btn btn-secondary" disabled={busy}
                              onClick={() => setSeasonForm({ id: s.id, name: s.name, ranges: (s.ranges.length ? s.ranges : [s]).map((r) => ({ start: r.start_date, end: r.end_date })), minNights: s.min_nights ? String(s.min_nights) : "" })}>
                              {t("edit")}
                            </button>
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => deleteSeason(s)}>{t("delete")}</button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {isAdmin && (
                  <form onSubmit={saveSeason} data-testid="season-form" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-3)", alignItems: "end" }}>
                    <div>
                      <label htmlFor="season_name" className="label">{t("seasons.name")}</label>
                      <input id="season_name" className="input" value={seasonForm.name} placeholder={t("seasons.namePlaceholder")}
                        onChange={(e) => setSeasonForm({ ...seasonForm, name: e.target.value })} />
                    </div>
                    {/* Date ranges (migration 141): the first keeps the ids season_start / season_end. */}
                    {seasonForm.ranges.map((r, i) => {
                      const sfx = i === 0 ? "" : `_${i}`;
                      const setRange = (patch: Partial<RangeForm>) =>
                        setSeasonForm({ ...seasonForm, ranges: seasonForm.ranges.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                      return (
                        <div key={i} data-testid={`season-range-${i}`} style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-3)", alignItems: "end" }}>
                          <div>
                            <label htmlFor={`season_start${sfx}`} className="label">{t("seasons.start")}</label>
                            <input id={`season_start${sfx}`} type="date" className="input" value={r.start}
                              onChange={(e) => setRange({ start: e.target.value })} />
                          </div>
                          <div>
                            <label htmlFor={`season_end${sfx}`} className="label">{t("seasons.end")}</label>
                            <input id={`season_end${sfx}`} type="date" className="input" value={r.end} min={r.start || undefined}
                              onChange={(e) => setRange({ end: e.target.value })} />
                          </div>
                          {seasonForm.ranges.length > 1 && (
                            <div>
                              <button type="button" className="btn btn-secondary" data-testid={`season-range-remove-${i}`}
                                onClick={() => setSeasonForm({ ...seasonForm, ranges: seasonForm.ranges.filter((_, j) => j !== i) })}>
                                {t("seasons.removeRange")}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <div style={{ gridColumn: "1 / -1" }}>
                      <button type="button" className="btn btn-secondary" data-testid="season-range-add"
                        onClick={() => setSeasonForm({ ...seasonForm, ranges: [...seasonForm.ranges, { start: "", end: "" }] })}>
                        {t("seasons.addRange")}
                      </button>
                    </div>
                    <div>
                      <label htmlFor="season_min" className="label">{t("seasons.minNights")}</label>
                      <input id="season_min" type="number" min={1} step={1} inputMode="numeric" className="input" value={seasonForm.minNights}
                        onChange={(e) => setSeasonForm({ ...seasonForm, minNights: e.target.value })} />
                    </div>
                    <div style={{ display: "flex", gap: "var(--space-2)" }}>
                      <button type="submit" className="btn btn-primary" disabled={busy} data-testid="save-season">
                        {seasonForm.id ? t("seasons.update") : t("seasons.add")}
                      </button>
                      {seasonForm.id && (
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setSeasonForm(emptySeasonForm)}>{t("cancel")}</button>
                      )}
                    </div>
                  </form>
                )}
                <Message msg={seasonMsg} testId="season-msg" />
              </div>
            </section>
            </>)}

            {tab === "prices" && (<>
            {/* ── Vehicle prices ──────────────────────────────────────── */}
            <section id="vehicle-prices" style={card}>
              <div style={cardHead}>
                <h2 style={h2}>{t("prices.title")}</h2>
                <p style={helper}>{t("prices.helper", { unit: unitLabel, currency })}</p>
              </div>
              <div style={cardBody}>
                {vehicles.length === 0 && <p style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("prices.noVehicles")}</p>}
                {/* Every season is a price column below; point to the Seasons tab while there are none. */}
                <p data-testid="prices-seasons-hint" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>
                  {seasons.length === 0 ? t("prices.noSeasonsYet") : t("prices.seasonColumns", { n: seasons.length })}{" "}
                  <button type="button" data-testid="prices-open-seasons" onClick={() => openTab("seasons")}
                    style={{ background: "none", border: "none", padding: 0, color: "rgb(var(--primary))", cursor: "pointer", textDecoration: "underline", font: "inherit" }}>
                    {seasons.length === 0 ? t("prices.createSeason") : t("prices.editSeasons")}
                  </button>
                </p>
                {vehicles.length > 0 && (
                  // Density audit: one row per vehicle, a column per season (was one card per vehicle).
                  <div style={{ overflowX: "auto" }}>
                    <table data-testid="vehicle-prices-table" style={{ borderCollapse: "collapse", width: "100%", fontSize: "14px" }}>
                      <thead>
                        <tr style={{ textAlign: "left", color: "rgb(var(--muted))", fontSize: "13px" }}>
                          <th style={{ padding: "6px 8px 6px 0", fontWeight: 500 }}>{t("prices.vehicle")}</th>
                          <th style={{ padding: "6px 8px", fontWeight: 500, whiteSpace: "nowrap" }}>{t("prices.base", { unit: unitLabel })}</th>
                          <th style={{ padding: "6px 8px", fontWeight: 500, whiteSpace: "nowrap" }}>{t("prices.minNights")}</th>
                          {seasons.map((s) => <th key={s.id} style={{ padding: "6px 8px", fontWeight: 500, whiteSpace: "nowrap" }}>{s.name}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {vehicles.map((v) => {
                          const baseKey = cellKey(v.id, null);
                          return (
                            <tr key={v.id} data-testid={`vehicle-prices-${v.id}`} style={{ borderTop: "1px solid rgb(var(--border))" }}>
                              <td style={{ padding: "8px 8px 8px 0", minWidth: "140px" }}>
                                <strong>{v.name}</strong>
                                {v.registration && <div style={{ color: "rgb(var(--muted))", fontSize: "12px" }}>{v.registration}</div>}
                              </td>
                              <td style={{ padding: "8px" }}>
                                <input id={`base-${v.id}`} data-testid={`base-price-${v.id}`} type="number" min={0} step="0.01" inputMode="decimal" className="input"
                                  aria-label={`${v.name}: ${t("prices.base", { unit: unitLabel })}`} style={{ minWidth: "90px" }}
                                  value={cells[baseKey]?.price ?? ""} disabled={disabled}
                                  onChange={(e) => setCell(baseKey, { price: e.target.value })} />
                              </td>
                              <td style={{ padding: "8px" }}>
                                <input id={`min-${v.id}`} data-testid={`base-min-${v.id}`} type="number" min={1} step={1} inputMode="numeric" className="input"
                                  aria-label={`${v.name}: ${t("prices.minNights")}`} style={{ minWidth: "70px" }}
                                  value={cells[baseKey]?.minNights ?? ""} disabled={disabled}
                                  onChange={(e) => setCell(baseKey, { minNights: e.target.value })} />
                              </td>
                              {seasons.map((s) => {
                                const key = cellKey(v.id, s.id);
                                return (
                                  <td key={s.id} style={{ padding: "8px" }}>
                                    <input id={`price-${key}`} data-testid={`season-price-${v.id}-${s.id}`} type="number" min={0} step="0.01" inputMode="decimal" className="input"
                                      aria-label={`${v.name}: ${s.name}`} placeholder={t("prices.useBase")} style={{ minWidth: "90px" }}
                                      value={cells[key]?.price ?? ""} disabled={disabled}
                                      onChange={(e) => setCell(key, { price: e.target.value })} />
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {isAdmin && vehicles.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={savePrices} data-testid="save-prices">{t("prices.save")}</button>
                    <Message msg={pricesMsg} testId="prices-msg" />
                  </div>
                )}
              </div>
            </section>

            </>)}

            {tab === "extras" && (<>
            {/* ── Extras catalogue (extras system phase 1, migration 112) ── */}
            {company?.id && (
              <ExtrasCatalogSection
                companyId={company.id}
                isAdmin={isAdmin}
                defaultLang={defaultLang}
                uiLang={(locales as readonly string[]).includes(locale) ? (locale as Locale) : "en"}
                errorText={errorText}
                onCatalogChanged={setCatalog}
                card={card}
                cardHead={cardHead}
                cardBody={cardBody}
                h2={h2}
                helper={helper}
              />
            )}

            {/* ── Fees, extras, packages (PR 2) ───────────────────────── */}
            {company?.id && (
              <ChargesSection
                companyId={company.id}
                isAdmin={isAdmin}
                vehicles={vehicles}
                catalog={catalog}
                defaultLang={defaultLang}
                uiLang={(locales as readonly string[]).includes(locale) ? (locale as Locale) : "en"}
                unitLabel={unitLabel}
                currency={currency}
                errorText={errorText}
                card={card}
                cardHead={cardHead}
                cardBody={cardBody}
                h2={h2}
                helper={helper}
              />
            )}
            </>)}

            {tab === "rules" && (<>
            {/* ── General ─────────────────────────────────────────────── */}
            <section id="pricing-general" style={card}>
              <div style={cardHead}>
                <h2 style={h2}>{t("general.title")}</h2>
                <p style={helper}>{t("general.helper")}</p>
              </div>
              <form onSubmit={saveGeneral} style={cardBody}>
                <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", gap: "var(--space-5)", flexWrap: "wrap" }}>
                  {(["night", "day"] as const).map((u) => (
                    <label key={u} style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px" }}>
                      <input type="radio" name="price_unit" value={u} checked={priceUnit === u}
                        onChange={() => setPriceUnit(u)} disabled={disabled} data-testid={`price-unit-${u}`} />
                      {u === "night" ? t("general.perNight") : t("general.perDay")}
                    </label>
                  ))}
                </fieldset>
                <div>
                  <label htmlFor="booking_currency" className="label">{t("general.currency")}</label>
                  <select id="booking_currency" className="input" value={currency} disabled={disabled}
                    onChange={(e) => setCurrency(e.target.value)} style={{ maxWidth: "200px" }}>
                    {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>{t("general.vatNote")}</p>
                </div>
                <div>
                  <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px", fontWeight: 500 }}>
                    <input type="checkbox" checked={showPrices} disabled={disabled} data-testid="show-prices"
                      onChange={(e) => setShowPrices(e.target.checked)} />
                    {t("general.showPrices")}
                  </label>
                  <p className="helper-text" style={{ marginTop: "var(--space-1)", marginLeft: "calc(16px + var(--space-2))" }}>{t("general.showPricesHelper")}</p>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap" }}>
                  <button type="submit" className="btn btn-primary" disabled={disabled} data-testid="save-general">{t("save")}</button>
                  <Message msg={generalMsg} testId="general-msg" />
                </div>
              </form>
            </section>

            {company?.id && <MileageSettings companyId={company.id} currency={currency} isAdmin={isAdmin} />}
            {/* ── Returning-guest discount (migration 125), saves on its own ── */}
            {company?.id && <RebookDiscountSettings companyId={company.id} isAdmin={isAdmin} />}
            </>)}

          </div>
        </div>
      </div>
    </PageContainer>
  );
}
