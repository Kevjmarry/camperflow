"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { hint } from "@/lib/ui/hint";
import { createClient } from "@/lib/supabase/client";
import { loadPricingData } from "@/lib/booking/loadPricing";
import { quote, formatMoney, type PricingData } from "@/lib/booking/pricing";

// Usability audit PR 5 (Kevin 2026-12-31): "is a van free on these dates, and what does it cost?"
// answered in one place. Free vans come from the company's own bookings and closed dates (RLS +
// company_id); prices from the one calculator (lib/booking/pricing.ts) the widget and Requests use.

interface Van { id: string; name: string; registration_plate: string | null }
interface Row { van: Van; state: "free" | "booked" | "closed"; price: string | null; note: string | null }

const ACTIVE = ["draft", "confirmed", "blocked", "on_rent"];

function addDays(d: string, n: number): string {
  const [y, m, day] = d.split("-").map(Number);
  const x = new Date(Date.UTC(y, m - 1, day + n));
  return x.toISOString().slice(0, 10);
}
function localToday(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}

export default function CheckDates({ companyId, locale, onPick, open: startOpen = false }: {
  companyId: string;
  locale: string;
  /** New booking: fill the form instead of opening a new page. */
  onPick?: (vehicleId: string, from: string, to: string) => void;
  open?: boolean;
}) {
  const t = useTranslations("staffCheckDates");
  const th = useTranslations("hints");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ key: string; rows: Row[] } | null>(null);
  const [pricing, setPricing] = useState<PricingData | null | undefined>(undefined);
  const [times, setTimes] = useState<{ pickup: string; dropoff: string }>({ pickup: "12:00", dropoff: "10:00" });

  useEffect(() => {
    if (!companyId) return;
    let alive = true;
    const supabase = createClient();
    Promise.all([
      loadPricingData(supabase, companyId).catch(() => null),
      supabase.from("company_settings").select("pickup_time, dropoff_time").eq("id", companyId).maybeSingle(),
    ]).then(([p, { data }]) => {
      if (!alive) return;
      setPricing(p);
      const s = data as { pickup_time?: string | null; dropoff_time?: string | null } | null;
      setTimes({ pickup: (s?.pickup_time ?? "12:00").slice(0, 5), dropoff: (s?.dropoff_time ?? "10:00").slice(0, 5) });
    });
    return () => { alive = false; };
  }, [companyId]);

  useEffect(() => {
    if (!companyId || !from || !to || to <= from || pricing === undefined) return;
    let alive = true;
    const key = `${from}|${to}`;
    const supabase = createClient();
    // The window a new booking on these dates would take: company pickup time → return time.
    const startIso = new Date(`${from}T${times.pickup}`).toISOString();
    const endIso = new Date(`${to}T${times.dropoff}`).toISOString();
    Promise.all([
      supabase.from("vehicles").select("id, name, registration_plate").eq("company_id", companyId)
        .eq("lifecycle_status", "active").order("name"),
      supabase.from("bookings").select("vehicle_id").eq("company_id", companyId).in("status", ACTIVE)
        .not("vehicle_id", "is", null).lt("pickup_at", endIso).gt("return_at", startIso),
      supabase.from("vehicle_blocks").select("vehicle_id").eq("company_id", companyId)
        .lt("start_at", endIso).gt("end_at", startIso),
    ]).then(([{ data: vans }, { data: busy }, { data: closed }]) => {
      if (!alive) return;
      const booked = new Set((busy ?? []).map((b) => (b as { vehicle_id: string }).vehicle_id));
      const shut = new Set((closed ?? []).map((b) => (b as { vehicle_id: string }).vehicle_id));
      const out: Row[] = ((vans ?? []) as Van[]).map((van) => {
        const state: Row["state"] = booked.has(van.id) ? "booked" : shut.has(van.id) ? "closed" : "free";
        let price: string | null = null;
        let note: string | null = null;
        if (pricing) {
          const q = quote(pricing, { vehicleId: van.id, pickupDate: from, returnDate: to });
          if (q.ok) price = formatMoney(q.total, q.currency, locale);
          else if (q.reason === "min_stay") note = t("minStay", { n: q.minNights ?? 0 });
          else note = t("noPrice");
        } else note = t("noPrice");
        return { van, state, price, note };
      });
      setResult({ key, rows: out });
    });
    return () => { alive = false; };
  }, [companyId, from, to, pricing, times, locale, t]);

  const valid = !!from && !!to && to > from;
  const rows = valid && result?.key === `${from}|${to}` ? result.rows : null;
  const loading = valid && !rows;
  const free = rows?.filter((r) => r.state === "free") ?? [];
  const taken = rows?.filter((r) => r.state !== "free") ?? [];
  const label = (v: Van) => `${v.name}${v.registration_plate ? ` (${v.registration_plate})` : ""}`;

  return (
    <details className="surface" data-testid="check-dates" open={startOpen}
      style={{ padding: "var(--space-3) var(--space-4)", borderRadius: "var(--radius)" }}>
      <summary data-testid="check-dates-summary" style={{ cursor: "pointer", fontWeight: 600, listStyle: "revert" }}>
        {t("title")} <span style={{ fontWeight: 400, color: "rgb(var(--text-secondary))", fontSize: 13 }}>· {t("hint")}</span>
      </summary>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", marginTop: "var(--space-3)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-3)", alignItems: "flex-end" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("from")}
            <input type="date" className="input" value={from} min={localToday()} data-testid="check-dates-from"
              onChange={(e) => { const v = e.target.value; setFrom(v); if (v && (!to || to <= v)) setTo(addDays(v, 3)); }} />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("to")}
            <input type="date" className="input" value={to} min={from ? addDays(from, 1) : undefined} data-testid="check-dates-to"
              onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        {from && to && to <= from && <p className="helper-text" style={{ margin: 0 }}>{t("badDates")}</p>}
        {loading && !rows && <p className="helper-text" style={{ margin: 0 }}>{t("loading")}</p>}
        {rows && (
          <>
            <p style={{ margin: 0, fontSize: 14 }} data-testid="check-dates-count">{t("count", { free: free.length, all: rows.length })}</p>
            {free.length > 0 && (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                {free.map((r) => (
                  <li key={r.van.id} data-testid={`check-dates-free-${r.van.id}`}
                    style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)", justifyContent: "space-between",
                      padding: "var(--space-2) var(--space-3)", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)" }}>
                    <span style={{ fontWeight: 500, overflowWrap: "anywhere" }}>{label(r.van)}</span>
                    <span style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                      <span data-testid="check-dates-price" style={{ fontSize: 14, color: r.price ? "rgb(var(--text))" : "rgb(var(--text-secondary))" }}>
                        {r.price ?? r.note}
                      </span>
                      {onPick ? (
                        <button type="button" className="btn btn-primary" data-testid="check-dates-book" {...hint(th("opCheckUse"))} onClick={() => onPick(r.van.id, from, to)}>
                          {t("use")}
                        </button>
                      ) : (
                        <Link className="btn btn-primary" data-testid="check-dates-book" {...hint(th("opNewBookingCell"))}
                          href={`/${locale}/staff/bookings/new?vehicleId=${r.van.id}&date=${from}&to=${to}`}>{t("book")}</Link>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {taken.length > 0 && (
              <p className="helper-text" style={{ margin: 0 }} data-testid="check-dates-busy">
                {t("taken", { vans: taken.map((r) => `${r.van.name} (${r.state === "closed" ? t("closed") : t("booked")})`).join(", ") })}
              </p>
            )}
          </>
        )}
      </div>
    </details>
  );
}
