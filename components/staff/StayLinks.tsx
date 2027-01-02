"use client";

import { useEffect, useMemo, useState } from "react";
import { appNow, appNowMs } from '@/lib/time/appNow'
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { locales } from "@/i18n";
import { quote, formatMoney, type PricingData } from "@/lib/booking/pricing";
import WhatsAppLink from "@/components/WhatsAppLink";
import { hint } from '@/lib/ui/hint'

// Personal short-stay links (migration 213): one guest may request one van for set dates below the
// minimum stay, at the normal price or a price per night/day the manager sets. One use, 7 days by
// default. Everyone sees the list; managers create and cancel links (RLS checks the company).

interface StayLinkRow {
  id: string; vehicle_id: string; pickup_date: string; return_date: string; unit_price: number | null;
  guest_name: string | null; token: string; expires_at: string; cancelled_at: string | null; used_at: string | null; created_at: string;
}

const DAY = 86_400_000;
// The staff member's own calendar day (was the UTC day: yesterday could be picked before 01:00).
const todayIso = () => appNow().toLocaleDateString('en-CA');

export function stayLinkUrl(origin: string, lang: string, companyId: string, token: string) {
  return `${origin}/${lang}/widget/${companyId}?stay=${token}`;
}

export default function StayLinks({ companyId, isAdmin, vehicles, pricing, locale }: {
  companyId: string; isAdmin: boolean; locale: string;
  vehicles: { id: string; name: string; registration: string | null }[];
  pricing: PricingData | null;
}) {
  const t = useTranslations("staffRequests.stayLinks");
  const tHint = useTranslations('hints');
  const supabase = createClient();
  const [rows, setRows] = useState<StayLinkRow[]>([]);
  const [open, setOpen] = useState(false);
  const [vehicleId, setVehicleId] = useState("");
  const [pickup, setPickup] = useState("");
  const [ret, setRet] = useState("");
  const [guest, setGuest] = useState("");
  const [lang, setLang] = useState(locale);
  const [days, setDays] = useState("7");
  const [price, setPrice] = useState("");
  const [priceTouched, setPriceTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = async () => {
    const { data } = await supabase.from("stay_offers")
      .select("id, vehicle_id, pickup_date, return_date, unit_price, guest_name, token, expires_at, cancelled_at, used_at, created_at")
      .eq("company_id", companyId).order("created_at", { ascending: false }).limit(20);
    setRows((data ?? []) as StayLinkRow[]);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per company
  useEffect(() => { void load(); }, [companyId]);

  const perDay = pricing?.unit === "day";
  const money = (n: number) => (pricing ? formatMoney(n, pricing.currency, locale) : String(n));
  const vanName = (id: string) => vehicles.find((v) => v.id === id)?.name ?? "–";
  const nights = pickup && ret ? Math.round((Date.parse(ret) - Date.parse(pickup)) / DAY) : 0;

  // The normal price for the van and dates (season prices, no minimum stay), per night or day.
  const normal = useMemo(() => {
    if (!pricing || !vehicleId || nights < 1) return null;
    const q = quote({ ...pricing, discounts: [], stayOffer: { vehicleId, pickupDate: pickup, returnDate: ret, unitPrice: null } },
      { vehicleId, pickupDate: pickup, returnDate: ret });
    if (!q.ok) return null;
    // Minimum stay the van normally needs for this pickup date.
    const min = quote({ ...pricing, discounts: [] }, { vehicleId, pickupDate: pickup, returnDate: ret });
    return { unit: Math.round((q.rental / q.units) * 100) / 100, min: !min.ok && min.reason === "min_stay" ? min.minNights ?? null : null };
  }, [pricing, vehicleId, pickup, ret, nights]);
  useEffect(() => { if (!priceTouched) setPrice(normal ? String(normal.unit) : ""); }, [normal, priceTouched]);

  const status = (r: StayLinkRow): "used" | "cancelled" | "expired" | "open" =>
    r.used_at ? "used" : r.cancelled_at ? "cancelled" : Date.parse(r.expires_at) <= appNowMs() ? "expired" : "open";

  const create = async () => {
    setMsg(null);
    if (!vehicleId || !pickup || !ret || nights < 1) { setMsg({ ok: false, text: t("errors.dates") }); return; }
    const p = price.trim() === "" ? null : Number(price.replace(",", "."));
    if (p !== null && (!Number.isFinite(p) || p < 0 || p > 100000)) { setMsg({ ok: false, text: t("errors.price") }); return; }
    const d = Math.min(90, Math.max(1, Math.round(Number(days) || 7)));
    // Same as the normal price = no own price (the link then follows later price changes).
    const unitPrice = p !== null && normal && Math.abs(p - normal.unit) < 0.005 ? null : p;
    setBusy(true);
    const { data, error } = await supabase.from("stay_offers").insert({
      company_id: companyId, vehicle_id: vehicleId, pickup_date: pickup, return_date: ret, unit_price: unitPrice,
      guest_name: guest.trim().slice(0, 120) || null, expires_at: new Date(Date.now() + d * DAY).toISOString(),
    }).select("token").single();
    setBusy(false);
    if (error || !data) { setMsg({ ok: false, text: t("errors.failed") }); return; }
    setMade(stayLinkUrl(window.location.origin, lang, companyId, data.token as string));
    setMsg({ ok: true, text: t("created") });
    void load();
  };

  const cancel = async (id: string) => {
    const { error } = await supabase.from("stay_offers").update({ cancelled_at: new Date().toISOString() })
      .eq("company_id", companyId).eq("id", id);
    if (!error) void load();
  };

  const copy = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setCopied(url); } catch { setCopied(null); }
  };
  const shareText = (url: string) => t("shareText", { url });
  const linkFor = (r: StayLinkRow) => stayLinkUrl(typeof window === "undefined" ? "" : window.location.origin, lang, companyId, r.token);

  const reset = () => {
    setOpen(false); setMade(null); setMsg(null); setVehicleId(""); setPickup(""); setRet(""); setGuest(""); setDays("7");
    setPrice(""); setPriceTouched(false);
  };

  const label: React.CSSProperties = { display: "grid", gap: 4, fontSize: 14 };
  return (
    <section data-testid="stay-links" style={{ display: "grid", gap: "var(--space-3)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: 18, margin: 0 }}>{t("title")}</h2>
          <p className="helper-text" style={{ margin: 0 }}>{t("helper")}</p>
        </div>
        {isAdmin && !open && (
          <button type="button" className="btn btn-secondary" data-testid="stay-new" onClick={() => setOpen(true)}>{t("new")}</button>
        )}
      </div>

      {open && (
        <div data-testid="stay-form" className="surface" style={{ padding: "var(--space-3)", display: "grid", gap: "var(--space-3)" }}>
          {made ? (
            <div style={{ display: "grid", gap: "var(--space-2)" }}>
              <input className="input" readOnly value={made} data-testid="stay-made-url" onFocus={(e) => e.target.select()} />
              <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
                <button {...hint(tHint('stayLinkCopy'))} type="button" className="btn btn-primary" data-testid="stay-copy" onClick={() => void copy(made)}>
                  {copied === made ? t("copied") : t("copy")}
                </button>
                <WhatsAppLink href={`https://wa.me/?text=${encodeURIComponent(shareText(made))}`} testId="stay-whatsapp">{t("whatsapp")}</WhatsAppLink>
                <a className="btn btn-secondary" data-testid="stay-email" {...hint(tHint('bkStayEmail'))}
                  href={`mailto:?subject=${encodeURIComponent(t("emailSubject"))}&body=${encodeURIComponent(shareText(made))}`}>{t("email")}</a>
                <button type="button" className="btn btn-secondary" data-testid="stay-done" {...hint(tHint('bkStayDone'))} onClick={reset}>{t("done")}</button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "grid", gap: "var(--space-3)", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
                <label style={label}>{t("vehicle")}
                  <select className="input" data-testid="stay-vehicle" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                    <option value="">{t("pickVehicle")}</option>
                    {vehicles.map((v) => <option key={v.id} value={v.id}>{v.name}{v.registration ? ` (${v.registration})` : ""}</option>)}
                  </select>
                </label>
                <label style={label}>{t("pickup")}
                  <input className="input" type="date" data-testid="stay-pickup" data-date-range="stay-link" min={todayIso()} value={pickup}
                    onChange={(e) => { setPickup(e.target.value); if (ret && e.target.value >= ret) setRet(""); }} />
                </label>
                <label style={label}>{t("return")}
                  <input className="input" type="date" data-testid="stay-return" data-date-range="stay-link" min={pickup || todayIso()} value={ret} onChange={(e) => setRet(e.target.value)} />
                </label>
                <label style={label}>{t(perDay ? "priceDay" : "priceNight")}
                  <input className="input" inputMode="decimal" data-testid="stay-price" value={price}
                    onChange={(e) => { setPrice(e.target.value); setPriceTouched(true); }} />
                </label>
                <label style={label}>{t("guest")}
                  <input className="input" data-testid="stay-guest" maxLength={120} value={guest} onChange={(e) => setGuest(e.target.value)} />
                </label>
                <label style={label}>{t("language")}
                  <select className="input" data-testid="stay-lang" value={lang} onChange={(e) => setLang(e.target.value)}>
                    {locales.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
                  </select>
                </label>
                <label style={label}>{t("days")}
                  <input className="input" type="number" min={1} max={90} data-testid="stay-days" value={days} onChange={(e) => setDays(e.target.value)} />
                </label>
              </div>
              {normal && (
                <p className="helper-text" data-testid="stay-normal" style={{ margin: 0 }}>
                  {t(perDay ? "normalDay" : "normalNight", { price: money(normal.unit) })}
                  {normal.min ? ` ${t(perDay ? "minDays" : "minNights", { n: perDay ? normal.min + 1 : normal.min })}` : ""}
                </p>
              )}
              <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-primary" data-testid="stay-create" {...hint(tHint('stayLinkCreate'))} disabled={busy} onClick={() => void create()}>{t("create")}</button>
                <button type="button" className="btn btn-secondary" onClick={reset}>{t("cancelForm")}</button>
              </div>
            </>
          )}
          {msg && <p role="status" data-testid="stay-msg" style={{ margin: 0, fontSize: 14, color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</p>}
        </div>
      )}

      {rows.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--space-2)" }}>
          {rows.map((r) => {
            const s = status(r);
            return (
              <li key={r.id} data-testid={`stay-row-${r.id}`} data-status={s}
                style={{ display: "flex", gap: "var(--space-2)", alignItems: "center", flexWrap: "wrap", fontSize: 14, padding: "6px 0", borderBottom: "1px solid rgb(var(--border))" }}>
                <span style={{ flex: "1 1 240px" }}>
                  <strong>{vanName(r.vehicle_id)}</strong> · {r.pickup_date} → {r.return_date}
                  {r.unit_price != null ? ` · ${t(perDay ? "perDay" : "perNight", { price: money(Number(r.unit_price)) })}` : ` · ${t("normalPrice")}`}
                  {r.guest_name ? ` · ${r.guest_name}` : ""}
                </span>
                <span className="badge" data-testid="stay-status">{t(`status.${s}`)}</span>
                {s === "open" && (
                  <button {...hint(tHint('stayLinkCopy'))} type="button" className="btn btn-secondary" data-testid="stay-row-copy" onClick={() => void copy(linkFor(r))}>
                    {copied === linkFor(r) ? t("copied") : t("copy")}
                  </button>
                )}
                {s === "open" && isAdmin && (
                  <button type="button" className="btn btn-secondary" data-testid="stay-row-cancel" {...hint(tHint('stayLinkCancel'))} onClick={() => void cancel(r.id)}>{t("cancel")}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
