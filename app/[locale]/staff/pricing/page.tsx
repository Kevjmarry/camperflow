"use client";

import { useState, useEffect, FormEvent } from "react";
import { useConfirm } from "@/components/ui/useConfirm";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import BackLink from "@/components/staff/BackLink";
import { createClient } from "@/lib/supabase/client";
import { useTheme, type ExtraCatalogItem } from "@/contexts/ThemeContext";
import { locales, type Locale } from "@/i18n";
import ChargesSection, { ExtraPrice, ExtraSummary, extraPriceGroup, useCharges } from "./ChargesSection";
import DepositKmSection from "./DepositKmSection";
import RebookDiscountSettings from "@/components/staff/RebookDiscountSettings";
import DiscountsSection from "@/components/staff/DiscountsSection";
import DiscountStackSettings from "@/components/staff/DiscountStackSettings";
import CancellationScaleSettings from "@/components/staff/CancellationScaleSettings";
import VouchersSection from "@/components/staff/VouchersSection";
import ExtrasCatalogSection from "./ExtrasCatalogSection";
import FoundListPanel from "@/components/staff/setup/FoundListPanel";
import StarterItemsPicker from "@/components/staff/pricing/StarterItemsPicker";
import SeasonCalendar from "./SeasonCalendar";
import { useCompanyAddon } from "@/components/staff/useCompanyAddon";
import AddonLocked from "@/components/staff/billing/AddonLocked";
import { hint } from '@/lib/ui/hint'

// Booking system PR 1: rental prices per vehicle, with seasons (migration 093).

type Vehicle = { id: string; name: string; registration: string };
type SeasonRange = { start_date: string; end_date: string };
/** Migration 141: a season can have several date ranges (start_date/end_date = their span). */
type Season = { id: string; name: string; start_date: string; end_date: string; min_nights: number | null; ranges: SeasonRange[] };
type Rate = { id: string; vehicle_id: string; season_id: string | null; price: number; min_nights: number | null; km_per_day?: number | null; km_unlimited?: boolean | null };
/** Editable cell values, keyed by `${vehicleId}:${seasonId ?? "base"}`. */
/** km (migration 192): "" = as the default row / company setting, a number, or "∞" = unlimited. */
type Cell = { price: string; minNights: string; km?: string };

const UNLIMITED = "∞";
/** The km cell as stored: undefined = invalid. */
const kmStored = (shown: string | undefined): { km_per_day: number | null; km_unlimited: boolean } | undefined => {
  const v = (shown ?? "").trim().toLowerCase();
  if (!v) return { km_per_day: null, km_unlimited: false };
  if (v === UNLIMITED || v === "u" || v.startsWith("unl") || v === "inf") return { km_per_day: null, km_unlimited: true };
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5000 ? { km_per_day: n, km_unlimited: false } : undefined;
};

const CURRENCIES = ["EUR", "CHF", "GBP", "CZK", "PLN", "HUF", "SEK", "NOK", "DKK", "USD"];
type RangeForm = { start: string; end: string };
const emptySeasonForm: { id: string; name: string; ranges: RangeForm[]; minNights: string } = { id: "", name: "", ranges: [{ start: "", end: "" }], minNights: "" };

const cellKey = (vehicleId: string, seasonId: string | null) => `${vehicleId}:${seasonId ?? "base"}`;

// Density audit: three tabs, chosen by the address hash so links (and the setup checklist) land
// on the right one. #extras… / #fees / #charges / #packages / #mileage / #found-extras → extras,
// #rules / #pricing-general → rules, #found-prices → prices, #discounts / #rebook → discounts (migration 172), #prices / #vehicle-prices → prices,
// #vouchers → vouchers (migration 181),
// anything else → seasons (first tab).
type PricingTab = "seasons" | "prices" | "extras" | "discounts" | "vouchers" | "rules";
const PRICING_TABS: PricingTab[] = ["seasons", "prices", "extras", "discounts", "vouchers", "rules"];
function tabFromHash(hash: string): PricingTab {
  const h = hash.replace(/^#/, "");
  // "found-*" = the "Found in your documents" boxes (links from Your documents and the setup guide).
  if (/^(extras|fees|charges|packages|found-extras|deposit-km|mileage)/.test(h)) return "extras";
  if (/^found-prices/.test(h)) return "prices";
  if (/^(discounts|discount-stack|rebook)/.test(h)) return "discounts";
  if (/^vouchers/.test(h)) return "vouchers";
  if (/^(rules|pricing-general|cancellation)/.test(h)) return "rules";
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
  const tHint = useTranslations('hints');
  const [confirmDialog, askConfirm] = useConfirm();

  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);

  const [priceUnit, setPriceUnit] = useState<"night" | "day">("night");
  const [currency, setCurrency] = useState("EUR");
  const [companyTz, setCompanyTz] = useState("UTC");
  const [showPrices, setShowPrices] = useState(false);
  const [companyKm, setCompanyKm] = useState<number | null>(null);
  const [generalMsg, setGeneralMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [unitMsg, setUnitMsg] = useState<{ ok: boolean; text: string } | null>(null);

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
    // An in-app link (settings search) sets the #hash only after the first render: read it again.
    if (window.location.hash) onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const openTab = (k: PricingTab) => {
    setTab(k);
    try { window.history.replaceState(null, "", `#${k}`); } catch { /* ignore */ }
  };
  const [pricesMsg, setPricesMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const chargesData = useCharges(company?.id);
  const tf = useTranslations("foundLists");
  // Items 20: extras found in the documents are created here; the catalogue then reloads (new key).
  const [catalogKey, setCatalogKey] = useState(0);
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
      supabase.from("company_settings").select("booking_price_unit, booking_currency, extras_catalog, default_guest_language, widget_show_prices, mileage_km_per_day, company_timezone").eq("id", company.id).maybeSingle(),
      supabase.from("vehicles").select("id, name, registration").eq("company_id", company.id).eq("lifecycle_status", "active").order("name"),
      supabase.from("rate_seasons").select("id, name, start_date, end_date, min_nights").eq("company_id", company.id).order("start_date"),
      supabase.from("vehicle_rates").select("id, vehicle_id, season_id, price, min_nights, km_per_day, km_unlimited").eq("company_id", company.id),
      supabase.from("rate_season_ranges").select("season_id, start_date, end_date").eq("company_id", company.id).order("start_date"),
    ]);
    const settings = settingsRes.data as {
      booking_price_unit?: "night" | "day"; booking_currency?: string; widget_show_prices?: boolean; mileage_km_per_day?: number | null;
      extras_catalog?: ExtraCatalogItem[] | null; default_guest_language?: string | null; company_timezone?: string | null;
    } | null;
    if (settings) {
      setCompanyTz(settings.company_timezone || "UTC");
      setPriceUnit(settings.booking_price_unit ?? "night");
      setCurrency(settings.booking_currency ?? "EUR");
      setShowPrices(settings.widget_show_prices === true);
      setCompanyKm(settings.mileage_km_per_day ?? null);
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
        minNights: r.min_nights == null ? "" : String((settings?.booking_price_unit ?? "night") === "day" ? r.min_nights + 1 : r.min_nights),
        km: r.km_unlimited ? UNLIMITED : r.km_per_day == null ? "" : String(r.km_per_day),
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
      .update({ booking_currency: currency, widget_show_prices: showPrices })
      .eq("id", company.id);
    // 238: the currency can't change while payment requests or vouchers use the current one.
    setGeneralMsg(error ? { ok: false, text: String(error.message ?? "").includes("currency_locked") ? t("errors.currencyLocked") : errorText(error) } : { ok: true, text: t("saved") });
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
      p_min_nights: null, // item 25: the minimum stay is set per van on the Prices tab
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
    if (!company?.id || !(await askConfirm(t("seasons.confirmDelete", { name: s.name }), { danger: true }))) return;
    setBusy(true); setSeasonMsg(null);
    const { error } = await supabase.from("rate_seasons").delete().eq("id", s.id).eq("company_id", company.id);
    setSeasonMsg(error ? { ok: false, text: errorText(error) } : { ok: true, text: t("seasons.deleted") });
    if (!error) await load();
    setBusy(false);
  };

  // ── Vehicle prices ─────────────────────────────────────────────────────────

  const setCell = (key: string, patch: Partial<Cell>) =>
    setCells((prev) => ({ ...prev, [key]: { ...(prev[key] ?? { price: "", minNights: "", km: "" }), ...patch } }));

  // Item 25/26 (Kevin 2026-12-13): a minimum stay per van per season; in per-day pricing staff
  // type days (stored as nights: days − 1, the widget shows nights + 1 again).
  const minStored = (shown: string): number | null => {
    if (!shown.trim()) return null;
    const n = Math.round(Number(shown));
    return priceUnit === "day" ? Math.max(1, n - 1) : Math.max(1, n);
  };

  // Seasons that cover every day of the next 12 months leave no "outside seasons" dates: the default
  // row is hidden and its price is the van's lowest season price (pricing.ts still falls back to it).
  const allYearCovered = (() => {
    if (!seasons.length) return false;
    const ranges = seasons.flatMap((x) => (x.ranges.length ? x.ranges : [x]));
    const day = new Date(); day.setUTCHours(0, 0, 0, 0);
    for (let i = 0; i < 366; i++) {
      const iso = new Date(day.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      if (!ranges.some((rg) => rg.start_date <= iso && iso <= rg.end_date)) return false;
    }
    return true;
  })();
  const lowestSeasonPrice = (vehicleId: string) => {
    const prices = seasons.map((x) => Number(cells[cellKey(vehicleId, x.id)]?.price || NaN)).filter((n) => Number.isFinite(n) && n >= 0);
    return prices.length ? Math.min(...prices) : null;
  };

  const copyToAll = (from: Vehicle) => {
    setCells((prev) => {
      const next = { ...prev };
      for (const v of vehicles) {
        if (v.id === from.id) continue;
        for (const seasonId of [null, ...seasons.map((x) => x.id)]) {
          const src = prev[cellKey(from.id, seasonId)];
          next[cellKey(v.id, seasonId)] = { price: src?.price ?? "", minNights: src?.minNights ?? "", km: src?.km ?? "" };
        }
      }
      return next;
    });
    setPricesMsg({ ok: true, text: t("prices.copied", { name: from.name }) });
  };

  const savePrices = async () => {
    if (!company?.id) return;
    setPricesMsg(null);
    // A minimum needs a price row: say so instead of saving it nowhere.
    for (const v of vehicles) {
      for (const x of seasons) {
        const c = cells[cellKey(v.id, x.id)];
        if (c?.minNights.trim() && !c.price.trim()) {
          setPricesMsg({ ok: false, text: t("errors.minNeedsPrice", { vehicle: v.name, season: x.name }) });
          document.getElementById(`price-${cellKey(v.id, x.id)}`)?.focus();
          return;
        }
        if (c?.km?.trim() && !c.price.trim()) {
          setPricesMsg({ ok: false, text: t("errors.kmNeedsPrice", { vehicle: v.name, season: x.name }) });
          document.getElementById(`price-${cellKey(v.id, x.id)}`)?.focus();
          return;
        }
      }
    }
    // km (migration 192): a whole number of km per day, ∞ or empty.
    for (const v of vehicles) {
      for (const seasonId of [null, ...seasons.map((x) => x.id)]) {
        const key = cellKey(v.id, seasonId);
        if (kmStored(cells[key]?.km) === undefined) {
          setPricesMsg({ ok: false, text: t("errors.kmInvalid", { vehicle: v.name }) });
          document.getElementById(`km-${key}`)?.focus();
          return;
        }
      }
    }
    setBusy(true);
    const existing = new Map(rates.map((rt) => [cellKey(rt.vehicle_id, rt.season_id), rt]));
    const ops: PromiseLike<{ error: { code?: string; message?: string } | null }>[] = [];

    for (const v of vehicles) {
      for (const seasonId of [null, ...seasons.map((x) => x.id)]) {
        const key = cellKey(v.id, seasonId);
        const cell = cells[key];
        const old = existing.get(key);
        let priceStr = cell?.price.trim() ?? "";
        let minNights = minStored(cell?.minNights ?? "");
        if (seasonId === null && allYearCovered) {
          const low = lowestSeasonPrice(v.id);
          priceStr = low === null ? priceStr : String(low);
          minNights = null;
        }
        if (!priceStr) {
          if (old) ops.push(supabase.from("vehicle_rates").delete().eq("id", old.id).eq("company_id", company.id));
          continue;
        }
        const price = Number(priceStr);
        const km = kmStored(cell?.km)!;
        if (old && Number(old.price) === price && (old.min_nights ?? null) === minNights
          && (old.km_per_day ?? null) === km.km_per_day && !!old.km_unlimited === km.km_unlimited) continue;
        if (old) {
          ops.push(supabase.from("vehicle_rates").update({ price, min_nights: minNights, ...km }).eq("id", old.id).eq("company_id", company.id));
        } else {
          ops.push(supabase.from("vehicle_rates").insert({
            company_id: company.id, vehicle_id: v.id, season_id: seasonId, price, min_nights: minNights, ...km,
          }));
        }
      }
    }

    const results = await Promise.all(ops);
    const failed = results.find((res) => res.error);
    setPricesMsg(failed ? { ok: false, text: errorText(failed.error) } : { ok: true, text: t("saved") });
    await load();
    setBusy(false);
  };

  // "How do you charge?" is asked first, above the tabs; it saves at once.
  const saveUnit = async (u: "night" | "day") => {
    if (!company?.id || u === priceUnit) return;
    const before = priceUnit;
    setPriceUnit(u); setUnitMsg(null);
    const { error } = await supabase.from("company_settings").update({ booking_price_unit: u }).eq("id", company.id);
    if (error) { setPriceUnit(before); setUnitMsg({ ok: false, text: errorText(error) }); return; }
    setUnitMsg({ ok: true, text: t("unit.saved") });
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
      {confirmDialog}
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

            <section data-testid="price-unit" aria-labelledby="price-unit-title" style={{ ...card, padding: "var(--space-4) var(--space-5)" }}>
              <h2 id="price-unit-title" style={h2}>{t("unit.title")}</h2>
              <p style={helper}>{t("unit.help")}</p>
              <div role="radiogroup" aria-labelledby="price-unit-title" style={{ display: "flex", gap: "var(--space-5)", flexWrap: "wrap", marginTop: "var(--space-3)" }}>
                {(["night", "day"] as const).map((u) => (
                  <label key={u} style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", fontSize: "14px" }}>
                    <input type="radio" name="price_unit" value={u} checked={priceUnit === u}
                      onChange={() => void saveUnit(u)} disabled={disabled} data-testid={`price-unit-${u}`} />
                    <span><strong>{u === "night" ? t("general.perNight") : t("general.perDay")}</strong> · {t(`unit.${u}Example`)}</span>
                  </label>
                ))}
              </div>
              <Message msg={unitMsg} testId="price-unit-msg" />
            </section>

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
                <SeasonCalendar seasons={seasons} canEdit={isAdmin} onSaved={load} timeZone={companyTz}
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
                          </div>
                        </div>
                        {isAdmin && (
                          <div style={{ display: "flex", gap: "var(--space-2)" }}>
                            <button type="button" className="btn btn-secondary" disabled={busy}
                              onClick={() => setSeasonForm({ id: s.id, name: s.name, ranges: (s.ranges.length ? s.ranges : [s]).map((r) => ({ start: r.start_date, end: r.end_date })), minNights: s.min_nights ? String(s.min_nights) : "" })}>
                              {t("edit")}
                            </button>
                            <button {...hint(tHint('seasonDelete'))} type="button" className="btn btn-secondary" disabled={busy} onClick={() => deleteSeason(s)}>{t("delete")}</button>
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
                    <p data-testid="season-min-moved" style={{ gridColumn: "1 / -1", margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>{t("seasons.minMoved")}</p>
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
                  {seasons.length === 0 ? t("prices.noSeasonsYet") : t("prices.seasonRows", { n: seasons.length })}{" "}
                  <button type="button" data-testid="prices-open-seasons" onClick={() => openTab("seasons")}
                    style={{ background: "none", border: "none", padding: 0, color: "rgb(var(--primary))", cursor: "pointer", textDecoration: "underline", font: "inherit" }}>
                    {seasons.length === 0 ? t("prices.createSeason") : t("prices.editSeasons")}
                  </button>
                </p>
                {vehicles.length > 0 && allYearCovered && (
                  <p data-testid="prices-all-year" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("prices.allYear")}</p>
                )}
                {/* Item 20: prices found in the company's documents fill the cells below; Save prices keeps them. */}
                {isAdmin && vehicles.length > 0 && (
                  <FoundListPanel kind="prices" disabled={disabled}
                    fields={[
                      { key: "vehicle_id", label: tf("fields.vehicle"), type: "select", options: [{ value: "*", label: tf("fields.allVans") }, ...vehicles.map((v) => ({ value: v.id, label: v.name }))] },
                      { key: "season_id", label: tf("fields.season"), type: "select", options: [{ value: "base", label: allYearCovered ? t("prices.allDates") : t("prices.outside") }, ...seasons.map((x) => ({ value: x.id, label: x.name }))] },
                      { key: "price", label: tf("fields.price"), type: "number" },
                      { key: "min_stay", label: priceUnit === "day" ? t("prices.minDays") : tf("fields.minNights"), type: "number" },
                    ]}
                    prepare={(r) => {
                      const low = (s: unknown) => String(s ?? "").toLowerCase().trim();
                      const van = vehicles.find((v) => low(r.vehicle) && (low(v.name).includes(low(r.vehicle)) || low(r.vehicle).includes(low(v.name))));
                      const season = seasons.find((x) => low(r.season) && (low(x.name).includes(low(r.season)) || low(r.season).includes(low(x.name))));
                      return { ...r, vehicle_id: van?.id ?? "*", season_id: season?.id ?? "base", season_hint: [r.season, r.dates].filter(Boolean).join(" ") };
                    }}
                    onAccept={(rows) => {
                      for (const r of rows) {
                        const price = Number(r.price);
                        if (!(price > 0)) return tf("errors.price");
                        const seasonId = r.season_id === "base" ? null : String(r.season_id);
                        if (seasonId === null && allYearCovered) continue; // the default row is automatic then
                        const targets = r.vehicle_id === "*" ? vehicles.map((v) => v.id) : [String(r.vehicle_id)];
                        for (const vid of targets) {
                          setCell(cellKey(vid, seasonId), { price: String(price), ...(r.min_stay == null || r.min_stay === "" ? {} : { minNights: String(r.min_stay) }) });
                        }
                      }
                      return null;
                    }}
                    extraHelp={<span className="helper-text" style={{ margin: 0 }}>{tf("pricesThenSave")}</span>}
                  />
                )}
                {/* Item 26 (Kevin 2026-12-13): one card per van, a row per season with price and minimum stay. */}
                <div data-testid="vehicle-prices-cards" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(320px, 100%), 1fr))", gap: "var(--space-4)" }}>
                  {vehicles.map((v) => {
                    const baseKey = cellKey(v.id, null);
                    const basePrice = cells[baseKey]?.price ?? "";
                    const priceInput = (key: string, testId: string, label: string, placeholder?: string) => (
                      <input id={`price-${key}`} data-testid={testId} type="number" min={0} step="0.01" inputMode="decimal" className="input"
                        aria-label={label} placeholder={placeholder} style={{ width: "100%" }}
                        value={cells[key]?.price ?? ""} disabled={disabled}
                        onChange={(e) => setCell(key, { price: e.target.value })} />
                    );
                    const minInput = (key: string, testId: string, label: string, placeholder?: string) => (
                      <input id={`min-${key}`} data-testid={testId} type="number" min={1} step={1} inputMode="numeric" className="input"
                        aria-label={label} placeholder={placeholder} style={{ width: "100%" }}
                        value={cells[key]?.minNights ?? ""} disabled={disabled}
                        onChange={(e) => setCell(key, { minNights: e.target.value })} />
                    );
                    const kmInput = (key: string, testId: string, label: string, placeholder?: string) => (
                      <input id={`km-${key}`} data-testid={testId} type="text" inputMode="numeric" className="input"
                        aria-label={label} placeholder={placeholder} style={{ width: "100%" }}
                        value={cells[key]?.km ?? ""} disabled={disabled}
                        onChange={(e) => setCell(key, { km: e.target.value })} />
                    );
                    const minLabel = priceUnit === "day" ? t("prices.minDays") : t("prices.minNights");
                    const kmLabel = t("prices.kmPerDay");
                    // The km placeholder: what an empty cell means (the van's default row, then the company setting).
                    const kmFallback = cells[baseKey]?.km?.trim() || (companyKm != null ? String(companyKm) : UNLIMITED);
                    const row: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "var(--space-2)", alignItems: "center" };
                    return (
                      <div key={v.id} data-testid={`vehicle-prices-${v.id}`} style={{ border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-2)", alignItems: "baseline", flexWrap: "wrap" }}>
                          <div>
                            <strong>{v.name}</strong>
                            {v.registration && <span style={{ color: "rgb(var(--muted))", fontSize: "12px" }}> · {v.registration}</span>}
                          </div>
                          {isAdmin && vehicles.length > 1 && (
                            <button {...hint(tHint('pricesCopyAll'))} type="button" data-testid={`copy-prices-${v.id}`} onClick={() => copyToAll(v)} disabled={disabled}
                              style={{ background: "none", border: "none", padding: 0, color: "rgb(var(--brand))", cursor: "pointer", textDecoration: "underline", fontSize: "13px" }}>
                              {t("prices.copyAll")}
                            </button>
                          )}
                        </div>
                        <div style={{ ...row, fontSize: "12px", color: "rgb(var(--muted))" }}>
                          <span>{t("prices.price", { unit: unitLabel })}</span><span>{minLabel}</span><span>{kmLabel}</span>
                        </div>
                        {seasons.map((s) => {
                          const key = cellKey(v.id, s.id);
                          // Each date range once, without the year (seasons repeat every year; demo audit 2026-12-28).
                          const md = (iso: string) => new Date(`2000-${iso.slice(5)}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
                          const dates = [...new Set((s.ranges.length ? s.ranges : [s]).map((rg) => `${md(rg.start_date)} – ${md(rg.end_date)}`))].join(", ");
                          return (
                            <div key={s.id} style={row} data-testid={`season-row-prices-${v.id}-${s.id}`}>
                              <div style={{ fontSize: "14px", minWidth: 0, gridColumn: "1 / -1" }}>
                                <div style={{ fontWeight: 600 }}>{s.name}</div>
                                <div style={{ fontSize: "12px", color: "rgb(var(--muted))", overflowWrap: "anywhere" }}>{dates}</div>
                              </div>
                              {priceInput(key, `season-price-${v.id}-${s.id}`, `${v.name}: ${s.name}`,
                                !allYearCovered && basePrice ? t("prices.sameAsDefault", { price: basePrice }) : undefined)}
                              {minInput(key, `season-min-${v.id}-${s.id}`, `${v.name}: ${s.name}: ${minLabel}`,
                                !allYearCovered && cells[baseKey]?.minNights ? cells[baseKey].minNights : undefined)}
                              {kmInput(key, `season-km-${v.id}-${s.id}`, `${v.name}: ${s.name}: ${kmLabel}`, kmFallback)}
                            </div>
                          );
                        })}
                        {!allYearCovered && (
                          <div style={row}>
                            <div style={{ fontSize: "14px", fontWeight: 600, gridColumn: "1 / -1" }}>{seasons.length ? t("prices.outside") : t("prices.allDates")}</div>
                            {priceInput(baseKey, `base-price-${v.id}`, `${v.name}: ${t("prices.base", { unit: unitLabel })}`)}
                            {minInput(baseKey, `base-min-${v.id}`, `${v.name}: ${minLabel}`)}
                            {kmInput(baseKey, `base-km-${v.id}`, `${v.name}: ${kmLabel}`, companyKm != null ? String(companyKm) : UNLIMITED)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p style={{ ...helper, margin: 0 }} data-testid="prices-km-help">{t("prices.kmHelp")}</p>
                {isAdmin && vehicles.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={savePrices} data-testid="save-prices">{t("prices.save")}</button>
                    <Message msg={pricesMsg} testId="prices-msg" />
                  </div>
                )}
              </div>
            </section>

            </>)}

            {tab === "extras" && company?.id && (() => {
              const shared = {
                companyId: company.id, isAdmin, vehicles, catalog, defaultLang,
                uiLang: ((locales as readonly string[]).includes(locale) ? locale : "en") as Locale,
                unitLabel, priceUnit, currency, errorText,
                seasons: seasons.map((x) => ({ id: x.id, name: x.name })),
              };
              const styles = { card, cardHead, cardBody, h2, helper };
              return (<>
                {/* Extras & fees redesign (Kevin 2026-12-14): grouped by when it's charged, each item one line until Edit.
                    1 every booking (fees), 2 included free, 3 guests can add, 4 packages, 5 deposit and km. */}
                <p data-testid="extras-order" style={{ ...helper, margin: 0 }}>{t("extrasOrder")}</p>
                {/* Starter list (Kevin 2026-12-15): the usual fees, included items and extras, no prices. */}
                {isAdmin && (
                  <StarterItemsPicker companyId={company.id} uiLang={shared.uiLang}
                    version={`${catalogKey}-${catalog.length}-${chargesData.charges.length}`}
                    onAdded={() => { chargesData.reload(); setCatalogKey((k) => k + 1); }} />
                )}
                <ChargesSection {...shared} {...styles} only="fee" step="1." data={chargesData} />
                <ExtrasCatalogSection
                  key={catalogKey}
                  companyId={company.id}
                  isAdmin={isAdmin}
                  defaultLang={defaultLang}
                  uiLang={shared.uiLang}
                  errorText={errorText}
                  onCatalogChanged={setCatalog}
                  priceFor={chargesData.loaded ? (id, register, preset) => <ExtraPrice extraId={id} data={chargesData} shared={shared} register={register} preset={preset} /> : undefined}
                  summaryFor={chargesData.loaded ? (id) => <ExtraSummary extraId={id} data={chargesData} shared={shared} /> : undefined}
                  groupOf={chargesData.loaded ? (id) => extraPriceGroup(chargesData, id) : undefined}
                  {...styles}
                />
                <ChargesSection {...shared} {...styles} only="package" step="4." data={chargesData} />
                <DepositKmSection companyId={company.id} currency={currency} isAdmin={isAdmin} locale={locale} uiLang={shared.uiLang} {...styles} />
                {isAdmin && (
                  <FoundListPanel kind="extras" disabled={disabled}
                    fields={[
                      { key: "name", label: tf("fields.name") },
                      { key: "per", label: tf("fields.per"), type: "select", options: [
                        { value: "free", label: tf("per.free") }, { value: "booking", label: tf("per.booking") }, { value: "day", label: unitLabel },
                        { value: "week", label: tf("per.week") },
                      ] },
                      { key: "price", label: tf("fields.price"), type: "number" },
                      // Migration 192: stay length limits and "free from" (empty = none).
                      { key: "min_nights", label: tf("fields.minNightsFrom"), type: "number" },
                      { key: "max_nights", label: tf("fields.maxNightsTo"), type: "number" },
                      { key: "free_from_nights", label: tf("fields.freeFrom"), type: "number" },
                    ]}
                    onAccept={async (rows) => {
                      for (const r of rows) {
                        const name = String(r.name ?? "").trim().slice(0, 120);
                        const per = r.per === "free" || r.per === "day" || r.per === "week" ? r.per : "booking";
                        const nights = (v: unknown) => { const n = Number(v); return v !== "" && v != null && Number.isInteger(n) && n >= 1 && n <= 365 ? n : null; };
                        const minN = nights(r.min_nights), maxN = nights(r.max_nights);
                        const amount = per === "free" ? 0 : Number(r.price);
                        if (!name || !(amount >= 0) || (per !== "free" && !(amount > 0))) return tf("errors.price");
                        const x = await supabase.from("extras").insert({ company_id: company.id, name, name_i18n: { [defaultLang]: name } }).select("id").single();
                        if (x.error || !x.data) return errorText(x.error);
                        const c = await supabase.from("booking_charges").insert({
                          company_id: company.id, kind: "extra", catalog_extra_id: x.data.id, name_i18n: { [defaultLang]: name },
                          calc: per === "free" ? "free" : per === "day" ? "per_unit" : per === "week" ? "per_week" : "per_booking", amount, active: true,
                          min_nights: minN != null && maxN != null && minN > maxN ? null : minN,
                          max_nights: minN != null && maxN != null && minN > maxN ? null : maxN,
                          free_from_nights: nights(r.free_from_nights),
                        });
                        if (c.error) return errorText(c.error);
                      }
                      chargesData.reload();
                      setCatalogKey((k) => k + 1);
                      return null;
                    }}
                  />
                )}
              </>);
            })()}

            {tab === "rules" && (<>
            <p className="helper-text" data-testid="see-also-rental-rules" style={{ margin: 0 }}>
              {t("seeAlsoRental.text")}{" "}
              <a href={`/${locale}/staff/company#tab-rules`} style={{ color: "rgb(var(--brand))", fontWeight: 600 }}>{t("seeAlsoRental.link")}</a>
            </p>
            {/* ── General ─────────────────────────────────────────────── */}
            <section id="pricing-general" style={card}>
              <div style={cardHead}>
                <h2 style={h2}>{t("general.title")}</h2>
                <p style={helper}>{t("general.helper")}</p>
              </div>
              <form onSubmit={saveGeneral} style={cardBody}>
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

            {/* ── Cancellation scale (migration 193) ── */}
            {company?.id && <CancellationScaleSettings companyId={company.id} isAdmin={isAdmin} />}

            </>)}

            {/* ── Discounts (migration 172) + the returning-guest discount (125), each saves on its own ── */}
            {tab === "discounts" && company?.id && (<>
              <DiscountsSection companyId={company.id} isAdmin={isAdmin} currency={currency}
                vehicles={vehicles.map((v) => ({ id: v.id, name: v.name }))} onlineBooking={onlineBooking !== false} />
              <DiscountStackSettings companyId={company.id} isAdmin={isAdmin} />
              <RebookDiscountSettings companyId={company.id} isAdmin={isAdmin} />
            </>)}

            {/* ── Gift vouchers (migration 181) ── */}
            {tab === "vouchers" && company?.id && (
              <VouchersSection companyId={company.id} isAdmin={isAdmin} currency={currency} onlineBooking={onlineBooking !== false} />
            )}

          </div>
        </div>
      </div>
    </PageContainer>
  );
}
