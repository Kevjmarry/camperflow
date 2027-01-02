"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { hint } from "@/lib/ui/hint";
import { createClient } from "@/lib/supabase/client";
import { loadPricingData } from "@/lib/booking/loadPricing";
import { quote, formatMoney, localName, chargeBookable, type PricingData } from "@/lib/booking/pricing";
import { registerDateMarks, type DayMark } from "@/lib/ui/dateMarks";

// Usability audit PR 5 (Kevin 2026-12-31): "is a van free on these dates, and what does it cost?"
// answered in one place. Free vans come from the company's own bookings and closed dates (RLS +
// company_id); prices from the one calculator (lib/booking/pricing.ts) the widget and Requests use.

// Kevin 2027-01-02: asked on the phone or in person, staff must be able to say what the total holds
// (VAT and the fees on every booking) and what the other costs are (km, deposit, packages, extras).
// Everything comes from the same calculator; nothing here is saved.
interface Van { id: string; name: string; registration_plate: string | null; deposit_amount?: number | string | null }
interface Cost { name: string; price: string; note?: string }
interface Detail { lines: Cost[]; total: string; fees: string[]; km: string | null; deposit: string | null; packages: Cost[]; extras: Cost[] }
interface Row { van: Van; state: "free" | "booked" | "closed"; price: string | null; note: string | null; detail: Detail | null }

const ACTIVE = ["draft", "confirmed", "blocked", "on_rent"];
/** The calendar marks key (lib/ui/dateMarks.ts): date fields with data-date-marks of this name show free vans per day. */
export const VANS_FREE_MARKS = "vans-free";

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
  const tp = useTranslations("datePop");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ key: string; rows: Row[] } | null>(null);
  const [pricing, setPricing] = useState<PricingData | null | undefined>(undefined);
  const [times, setTimes] = useState<{ pickup: string; dropoff: string }>({ pickup: "12:00", dropoff: "10:00" });
  const [deposit, setDeposit] = useState<{ on: boolean; amount: number | null }>({ on: false, amount: null });

  useEffect(() => {
    if (!companyId) return;
    let alive = true;
    const supabase = createClient();
    Promise.all([
      loadPricingData(supabase, companyId).catch(() => null),
      supabase.from("company_settings").select("pickup_time, dropoff_time, deposit_method, deposit_amount").eq("id", companyId).maybeSingle(),
    ]).then(([p, { data }]) => {
      if (!alive) return;
      setPricing(p);
      const s = data as { pickup_time?: string | null; dropoff_time?: string | null; deposit_method?: string | null; deposit_amount?: number | string | null } | null;
      setDeposit({ on: s?.deposit_method === "handover" || s?.deposit_method === "transfer", amount: s?.deposit_amount == null ? null : Number(s.deposit_amount) });
      setTimes({ pickup: (s?.pickup_time ?? "12:00").slice(0, 5), dropoff: (s?.dropoff_time ?? "10:00").slice(0, 5) });
    });
    return () => { alive = false; };
  }, [companyId]);

  // Calendar marks (Kevin 2027-01-02): how many vans are free on each day, before dates are picked.
  // Night rule: a van is taken from its pickup day up to (not including) its return day, by the
  // company's own clock. Own company only (company_id on top of RLS).
  const tz = pricing?.rules?.timezone || undefined;
  useEffect(() => {
    if (!companyId) return;
    const localDay = (isoStr: string) => new Date(isoStr).toLocaleDateString("en-CA", tz ? { timeZone: tz } : undefined);
    return registerDateMarks(VANS_FREE_MARKS, async (fromDay, toDay) => {
      const supabase = createClient();
      const startIso = new Date(`${addDays(fromDay, -1)}T00:00:00Z`).toISOString();
      const endIso = new Date(`${addDays(toDay, 2)}T00:00:00Z`).toISOString();
      const [{ data: vans }, { data: busy }, { data: closed }] = await Promise.all([
        supabase.from("vehicles").select("id").eq("company_id", companyId).eq("lifecycle_status", "active"),
        supabase.from("bookings").select("vehicle_id, pickup_at, return_at").eq("company_id", companyId).in("status", ACTIVE)
          .not("vehicle_id", "is", null).lt("pickup_at", endIso).gt("return_at", startIso),
        supabase.from("vehicle_blocks").select("vehicle_id, start_at, end_at").eq("company_id", companyId)
          .lt("start_at", endIso).gt("end_at", startIso),
      ]);
      const ids = new Set(((vans ?? []) as { id: string }[]).map((v) => v.id));
      const spans = [
        ...((busy ?? []) as { vehicle_id: string; pickup_at: string; return_at: string }[]).map((b) => ({ id: b.vehicle_id, a: localDay(b.pickup_at), b: localDay(b.return_at) })),
        ...((closed ?? []) as { vehicle_id: string; start_at: string; end_at: string }[]).map((b) => ({ id: b.vehicle_id, a: localDay(b.start_at), b: localDay(b.end_at) })),
      ].filter((s) => ids.has(s.id));
      const out: Record<string, DayMark> = {};
      const today = localToday();
      for (let d = fromDay; d <= toDay; d = addDays(d, 1)) {
        if (d < today) continue;
        const taken = new Set(spans.filter((s) => s.a <= d && (d < s.b || d === s.a)).map((s) => s.id));
        const n = ids.size - taken.size;
        out[d] = { tone: n <= 0 ? "none" : n === 1 && ids.size > 1 ? "low" : "free", label: n <= 0 ? tp("noneFree") : tp("vansFree", { n }) };
      }
      return out;
    });
  }, [companyId, tz, tp]);

  useEffect(() => {
    if (!companyId || !from || !to || to <= from || pricing === undefined) return;
    let alive = true;
    const key = `${from}|${to}`;
    const supabase = createClient();
    // The window a new booking on these dates would take: company pickup time → return time.
    const startIso = new Date(`${from}T${times.pickup}`).toISOString();
    const endIso = new Date(`${to}T${times.dropoff}`).toISOString();
    Promise.all([
      supabase.from("vehicles").select("id, name, registration_plate, deposit_amount").eq("company_id", companyId)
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
        let detail: Detail | null = null;
        if (pricing) {
          const input = { vehicleId: van.id, pickupDate: from, returnDate: to };
          const q = quote(pricing, input);
          if (q.ok) {
            price = formatMoney(q.total, q.currency, locale);
            const money = (n: number) => formatMoney(n, q.currency, locale);
            const fees = q.lines.filter((l) => l.kind === "fee").map((l) => localName(l.name, locale)).filter(Boolean);
            const lines: Cost[] = q.lines.map((l) => ({
              name: l.kind === "rental" ? (q.unit === "day" ? t("rentalDays", { n: q.units }) : t("rentalNights", { n: q.units }))
                : l.kind === "discount" ? t("discount") : l.kind === "one_way" ? t("oneWay") : localName(l.name, locale),
              price: money(l.amount),
            }));
            const km = !q.km ? null : q.km.unlimited ? t("kmUnlimited")
              : q.km.extraKmPrice != null ? t("kmIncluded", { km: q.km.allowance ?? 0, price: money(q.km.extraKmPrice) })
              : t("kmIncludedOnly", { km: q.km.allowance ?? 0 });
            const depAmount = van.deposit_amount != null ? Number(van.deposit_amount) : deposit.amount;
            const packages: Cost[] = [];
            const extras: Cost[] = [];
            for (const c of pricing.charges) {
              if (c.kind === "fee" || !chargeBookable(pricing, c, van.id, from, to)) continue;
              if (c.kind === "package") {
                const qp = quote(pricing, { ...input, packageId: c.id });
                if (!qp.ok) continue;
                const own = qp.lines.filter((l) => (l.kind === "package" || l.kind === "extension") && l.chargeId === c.id);
                if (own.length === 0) continue;
                packages.push({ name: localName(c.name_i18n, locale), price: money(own.reduce((s, l) => s + l.amount, 0)), ...(c.per_person ? { note: t("perPerson") } : {}) });
              } else if (c.catalog_extra_id) {
                const qe = quote(pricing, { ...input, extras: { [c.catalog_extra_id]: 1 } });
                const line = qe.ok ? qe.lines.find((l) => l.kind === "extra" && l.chargeId === c.id) : undefined;
                if (!line) continue;
                const notes = [
                  c.per_person ? t("perPerson") : null,
                  line.amount > 0 && c.free_from_nights != null ? t("freeFrom", { n: c.free_from_nights }) : null,
                ].filter(Boolean);
                extras.push({ name: localName(c.name_i18n, locale), price: line.amount > 0 ? money(line.amount) : t("free"), ...(notes.length ? { note: notes.join(" · ") } : {}) });
              }
            }
            detail = { lines, total: price, fees, km, deposit: deposit.on && depAmount != null && depAmount > 0 ? money(depAmount) : null, packages, extras };
          }
          else if (q.reason === "min_stay") note = t("minStay", { n: q.minNights ?? 0 });
          else note = t("noPrice");
        } else note = t("noPrice");
        return { van, state, price, note, detail };
      });
      setResult({ key, rows: out });
    });
    return () => { alive = false; };
  }, [companyId, from, to, pricing, times, deposit, locale, t]);

  const valid = !!from && !!to && to > from;
  const rows = valid && result?.key === `${from}|${to}` ? result.rows : null;
  const loading = valid && !rows;
  const free = rows?.filter((r) => r.state === "free") ?? [];
  const taken = rows?.filter((r) => r.state !== "free") ?? [];
  // The fees that are in every listed total, by name, so staff can say exactly what the price holds.
  const feeNames = Array.from(new Set(free.flatMap((r) => r.detail?.fees ?? []))); // any fee that is in a listed total for these dates
  const anyPrice = free.some((r) => r.price);
  const costList = (items: Cost[], testId: string) => (
    <ul data-testid={testId} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
      {items.map((c, i) => (
        <li key={i} style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-3)" }}>
          <span style={{ overflowWrap: "anywhere" }}>{c.name}{c.note ? <span style={{ color: "rgb(var(--text-secondary))" }}> · {c.note}</span> : null}</span>
          <span style={{ whiteSpace: "nowrap" }}>{c.price}</span>
        </li>
      ))}
    </ul>
  );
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
            <input type="date" className="input" value={from} min={localToday()} data-testid="check-dates-from" data-date-range="check-dates" data-date-marks={VANS_FREE_MARKS}
              onChange={(e) => { const v = e.target.value; setFrom(v); if (v && (!to || to <= v)) setTo(addDays(v, 3)); }} />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
            {t("to")}
            <input type="date" className="input" value={to} min={from ? addDays(from, 1) : undefined} data-testid="check-dates-to" data-date-range="check-dates" data-date-marks={VANS_FREE_MARKS}
              onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        {from && to && to <= from && <p className="helper-text" style={{ margin: 0 }}>{t("badDates")}</p>}
        {loading && !rows && <p className="helper-text" style={{ margin: 0 }}>{t("loading")}</p>}
        {rows && (
          <>
            <p style={{ margin: 0, fontSize: 14 }} data-testid="check-dates-count">{t("count", { free: free.length, all: rows.length })}</p>
            {anyPrice && (
              <p className="helper-text" style={{ margin: 0 }} data-testid="check-dates-vat">
                {feeNames.length > 0 ? t("vatFees", { fees: feeNames.join(", ") }) : t("vatOnly")}
              </p>
            )}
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
                    {r.detail && (
                      <details data-testid="check-dates-more" style={{ flexBasis: "100%", fontSize: 13 }}>
                        <summary data-testid="check-dates-more-summary" style={{ cursor: "pointer", color: "rgb(var(--text-secondary))", listStyle: "revert" }}>{t("more")}</summary>
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
                          {costList(r.detail.lines, "check-dates-lines")}
                          <div data-testid="check-dates-total" style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-3)", fontWeight: 600, borderTop: "1px solid rgb(var(--border))", paddingTop: 4 }}>
                            <span>{t("total")}</span><span style={{ whiteSpace: "nowrap" }}>{r.detail.total}</span>
                          </div>
                          {r.detail.km && <div data-testid="check-dates-km"><strong>{t("km")}:</strong> {r.detail.km}</div>}
                          {r.detail.deposit && <div data-testid="check-dates-deposit"><strong>{t("deposit")}:</strong> {r.detail.deposit} <span style={{ color: "rgb(var(--text-secondary))" }}>· {t("depositNote")}</span></div>}
                          {r.detail.packages.length > 0 && (
                            <div><strong>{t("packages")}</strong>{costList(r.detail.packages, "check-dates-packages")}</div>
                          )}
                          {r.detail.extras.length > 0 && (
                            <div><strong>{t("extras")}</strong>{costList(r.detail.extras, "check-dates-extras")}</div>
                          )}
                        </div>
                      </details>
                    )}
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
