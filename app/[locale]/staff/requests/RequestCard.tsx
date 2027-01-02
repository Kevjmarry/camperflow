"use client";

import { useEffect, useState } from "react";
import { appNowMs } from '@/lib/time/appNow'
import Link from "next/link";
import { useTranslations } from "next-intl";
import { sourceLabel } from "@/lib/widget/attribution";
import { quote, seasonUnits, formatMoney, localName, type PricingData } from "@/lib/booking/pricing";
import ExtraApprovals from "@/components/staff/ExtraApprovals";
import { createClient } from "@/lib/supabase/client";
import { useConfirm } from "@/components/ui/useConfirm";
import WhatsAppLink from "@/components/WhatsAppLink";
import { whatsappLink } from "@/lib/customers/whatsapp";
import { REQUESTS_CHANGED } from "@/components/staff/usePendingRequestCount";
import { addressLine } from "@/lib/address/lookup";
import { hint } from '@/lib/ui/hint'

// Booking system PR 6: one booking request on the staff Requests page.

export interface RequestRow {
  id: string;
  vehicle_id: string;
  pickup_date: string;
  return_date: string;
  status: "pending" | "confirmed" | "declined" | "expired" | "cancelled";
  guest_name: string;
  guest_email: string;
  guest_phone: string | null;
  guest_whatsapp?: boolean | null; // 216: the guest's widget answer
  /** Migration 188: booking for a company, typed by the guest in the widget. */
  guest_company?: { name?: string; ico?: string; dic?: string; ic_dph?: string } | null;
  /** Migration 218: the guest's address (a company booking: the company's address). */
  guest_street?: string | null;
  guest_postal_code?: string | null;
  guest_city?: string | null;
  guest_country?: string | null;
  /** Migration 194: pickup and return sites, and the one-way fee for the pair. */
  pickup_site?: { name: string } | null;
  return_site?: { name: string } | null;
  one_way_fee?: number | null;
  /** Migration 189: instant booking with a card deposit. */
  instant?: boolean;
  instant_amount?: number | null;
  instant_paid_at?: string | null;
  instant_issue?: "dates_taken" | "not_pending" | "blocked_client" | "currency" | "vehicle_inactive" | null;
  message: string | null;
  locale: string;
  extras: Record<string, number>;
  package_id: string | null;
  /** Migration 112: travellers and package parts left out. */
  adults?: number | null;
  children?: number | null;
  package_skip?: string[];
  estimated_total: number | null;
  currency: string | null;
  final_price: number | null;
  staff_note: string | null;
  expires_at: string;
  decided_at: string | null;
  booking_id: string | null;
  created_at: string;
  /** Returning-guest discount the request was sent with (migration 125). */
  discount_percent?: number | null;
  discount_amount?: number | null;
  /** Company discount the request was sent with (migration 172); null for the returning-guest one. */
  discount_id?: string | null;
  discount_name?: string | null;
  /** 206: the discount's seasons; a season-limited code covers only the nights in them. */
  discount?: { season_ids: string[] | null } | null;
  /** Sent through the staff "Test your widget" link (176): not emailed, one-click delete. */
  is_test?: boolean | null;
  company_id?: string;
  rebook_booking?: { booking_number: string | null } | null;
  /** Gift voucher code sent with the request (migration 182), used on approval up to voucher_max. */
  voucher_max?: number | null;
  voucher?: { number: string } | null;
  /** Where the request came from: ad-click ids and utm values (migration 158). */
  attribution?: Record<string, string> | null;
  /** T&C the guest accepted (migration 105), embedded by the Requests page. */
  terms_acceptances?: {
    accepted_at: string;
    emailed_at: string | null;
    legal_documents: { version: number; locale: string; title: string } | null;
  }[];
}

interface Props {
  req: RequestRow;
  locale: string;
  isAdmin: boolean;
  vehicleName: string;
  extraName: (catalogId: string) => string;
  pricing: PricingData | null;
  currency: string;
  onDone: (text: string) => void;
  /** A client with this e-mail or phone is flagged "don't rent / don't contact" (migration 145). */
  flagged?: { do_not_contact_reason: string | null } | null;
  /** The guest is a friends & family client (migration 179): the booking will be a free stay. */
  family?: boolean;
  /** Sent through a personal short-stay link (migration 213): its own price per night/day, if set. */
  stay?: { unit_price: number | null } | null;
}

const nightsBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Usability PR 4: is the van still free on the request's dates? The same rule as the database's
 *  check on approval (156): an active booking on the van whose company-local dates overlap. null = unknown. */
function useVanFree(req: RequestRow, active: boolean): { free: boolean; number: string | null } | null {
  const [res, setRes] = useState<{ free: boolean; number: string | null } | null>(null);
  useEffect(() => {
    if (!active || !req.company_id) return;
    let off = false;
    const sb = createClient();
    void Promise.all([
      sb.from("company_settings").select("company_timezone").eq("id", req.company_id).maybeSingle(),
      sb.from("bookings").select("booking_number, pickup_at, return_at").eq("company_id", req.company_id).eq("vehicle_id", req.vehicle_id)
        .neq("status", "cancelled").lt("pickup_at", `${addDays(req.return_date, 2)}T00:00:00Z`).gt("return_at", `${addDays(req.pickup_date, -2)}T00:00:00Z`),
    ]).then(([cs, bk]) => {
      if (off || bk.error) return;
      const tz = (cs.data as { company_timezone?: string | null } | null)?.company_timezone || "UTC";
      const local = (iso: string) => { try { return new Date(iso).toLocaleDateString("en-CA", { timeZone: tz }); } catch { return iso.slice(0, 10); } };
      const clash = ((bk.data ?? []) as { booking_number: string | null; pickup_at: string; return_at: string }[]).find((b) => {
        const from = local(b.pickup_at);
        const to = [local(b.return_at), addDays(from, 1)].sort().pop()!;
        return from < req.return_date && to > req.pickup_date;
      });
      setRes({ free: !clash, number: clash?.booking_number ?? null });
    });
    return () => { off = true; };
  }, [active, req.company_id, req.vehicle_id, req.pickup_date, req.return_date]);
  return res;
}

export default function RequestCard({ req, locale, isAdmin, vehicleName, extraName, pricing, currency, onDone, flagged, family, stay }: Props) {
  const t = useTranslations("staffRequests");
  const th = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm();
  const src = sourceLabel(req.attribution);

  // Today's price for the same request, with the shared calculator.
  // Locations (194): the one-way fee stored with the request joins today's price.
  const q = pricing
    ? quote({ ...pricing, oneWayFee: req.one_way_fee != null ? Number(req.one_way_fee) : null,
        // 213: a personal short-stay link prices its own van and dates (no minimum, its own price).
        stayOffer: stay ? { vehicleId: req.vehicle_id, pickupDate: req.pickup_date, returnDate: req.return_date, unitPrice: stay.unit_price == null ? null : Number(stay.unit_price) } : null }, {
        vehicleId: req.vehicle_id, pickupDate: req.pickup_date, returnDate: req.return_date, extras: req.extras, packageId: req.package_id,
        adults: req.adults ?? null, children: req.children ?? null, packageSkip: req.package_skip ?? [], discountPercent: req.discount_percent ?? null,
        // A fixed-amount company discount (172) keeps its amount; a % one is in discount_percent.
        discountAmount: req.discount_id && req.discount_percent == null && req.discount_amount != null ? Number(req.discount_amount) : null,
      })
    : null;
  const extensions = q?.ok ? q.lines.filter((l) => l.kind === "extension") : [];
  // 206: a season-limited code was taken off only the nights inside its seasons.
  const discountPart = pricing && req.discount?.season_ids?.length
    ? seasonUnits(req.discount.season_ids, pricing.seasons, req.pickup_date, req.return_date, pricing.unit) : null;
  const currentTotal = q?.ok ? q.total : null;
  const suggested = currentTotal ?? (req.estimated_total != null ? Number(req.estimated_total) : null);

  const [price, setPrice] = useState(family ? "0" : suggested != null ? suggested.toFixed(2) : "");
  // Friends & family (179): ask for the deposit on this free stay? Chosen when approving.
  const [askDeposit, setAskDeposit] = useState(false);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Usability PR 4: Change (price + note) and Decline (reason) open under the one Approve button.
  const [changeOpen, setChangeOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);

  const money = (n: number | null) => (n == null ? "–" : formatMoney(Number(n), req.currency ?? currency, locale));
  const expired = req.status === "expired" || (req.status === "pending" && Date.parse(req.expires_at) <= appNowMs());
  const status = expired ? "expired" : req.status;
  const hoursLeft = Math.max(0, Math.round((Date.parse(req.expires_at) - appNowMs()) / 3_600_000));
  const packageName = req.package_id ? localName(pricing?.charges.find((c) => c.id === req.package_id)?.name_i18n, locale) : "";
  const extras = Object.entries(req.extras ?? {}).filter(([, n]) => n > 0);

  const errorText = (code: string | undefined) => {
    const known = ["no_permission", "not_pending", "expired", "dates_taken", "invalid_price", "blocked_client", "vehicle_inactive"];
    return code && known.includes(code) ? t(`errors.${code}`) : t("errors.generic");
  };

  const act = async (kind: "confirm" | "decline") => {
    if (kind === "decline" && !(await askConfirm(t("decline.confirmPrompt", { name: req.guest_name }), { danger: true }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/staff/requests/${req.id}/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "confirm" ? { price: price.trim() === "" ? null : Number(price), note, ...(family ? { deposit: askDeposit } : {}) } : { reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ ok: false, text: errorText(data.error) });
      } else {
        // Guest messages (203): the company switched this e-mail off, so the guest was not e-mailed.
        let text = data.emailed === "off"
          ? (kind === "confirm" ? t("confirm.doneNoEmail", { number: data.bookingNumber ?? "" }) : t("decline.doneNoEmail"))
          : kind === "confirm" ? t("confirm.done", { number: data.bookingNumber ?? "" }) : t("decline.done");
        // Gift voucher (migration 182): used on the new booking, or why not.
        const v = data.voucher as { status?: string; amount?: number; number?: string; error?: string } | undefined;
        if (v?.status === "used") text = `${text} ${t("voucher.used", { amount: money(v.amount ?? 0), number: v.number ?? "" })}`;
        if (v?.status === "failed") text = `${text} ${t("voucher.failed", { number: v.number ?? "" })}`;
        // Why no first payment request went out (own invoices on, no price, failed, not e-mailed).
        if (kind === "confirm" && ["own_invoice", "no_price", "failed", "not_emailed"].includes(data.paymentNote)) text = `${text} ${t(`paymentNote.${data.paymentNote}`)}`;
        // Kevin 2026-12-28: say that the first payment request went out by e-mail too.
        if (kind === "confirm" && data.paymentRequested && !data.paymentNote) text = `${text} ${t("paymentNote.sent")}`;
        window.dispatchEvent(new Event(REQUESTS_CHANGED)); // the menu badge recounts
        onDone(data.emailed === false ? `${text} ${t("emailFailed")}` : text);
      }
    } catch {
      setMsg({ ok: false, text: t("errors.generic") });
    } finally {
      setBusy(false);
    }
  };

  const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: "var(--space-3)", fontSize: "14px" };
  const muted: React.CSSProperties = { color: "rgb(var(--muted))" };
  const linkBtn: React.CSSProperties = { background: "none", border: "none", padding: "6px 0", minHeight: 36, color: "rgb(var(--brand))", textDecoration: "underline", cursor: "pointer", font: "inherit" };
  const badgeColor: Record<string, string> = { pending: "var(--warning)", confirmed: "var(--success)", declined: "var(--danger)", expired: "var(--muted)", cancelled: "var(--muted)" };
  const nights = nightsBetween(req.pickup_date, req.return_date);
  const terms = req.terms_acceptances?.[0];
  const [deleting, setDeleting] = useState(false);
  const vanFree = useVanFree(req, status === "pending");
  const minStayFail = q && !q.ok && q.reason === "min_stay" ? (q.minNights ?? null) : null;
  const shownPrice = price.trim() !== "" && Number.isFinite(Number(price)) ? Number(price) : (req.estimated_total != null ? Number(req.estimated_total) : null);
  const message = req.guest_whatsapp === true && whatsappLink(req.guest_phone)
    ? whatsappLink(req.guest_phone)!
    : `mailto:${req.guest_email}`;
  const check = (ok: boolean, testId: string, text: string) => (
    <div data-testid={testId} data-ok={ok ? "true" : "false"} style={{ display: "flex", gap: 6, fontSize: "14px", color: ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>
      <span aria-hidden>{ok ? "✓" : "✗"}</span><span style={{ color: ok ? "rgb(var(--text))" : undefined }}>{text}</span>
    </div>
  );
  const deleteTest = async () => {
    setDeleting(true);
    const { error } = await createClient().from("booking_requests").delete().eq("id", req.id).eq("company_id", req.company_id ?? "").eq("is_test", true);
    setDeleting(false);
    onDone(error ? t("test.deleteFailed") : t("test.deleted"));
  };

  return (
    <article data-testid={`request-card-${req.id}`} data-status={status} data-test={req.is_test ? "true" : "false"}
      style={{ border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      {confirmDialog}
      {req.is_test && (
        <div data-testid={`request-test-${req.id}`}
          style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap", padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--warning) / 0.5)", background: "rgb(var(--warning) / 0.1)", fontSize: "14px" }}>
          <strong style={{ flex: 1 }}>{t("test.badge")}</strong>
          {isAdmin && (
            <button type="button" className="btn btn-secondary" disabled={deleting} data-testid={`request-test-delete-${req.id}`} {...hint(th('bkReqTestDelete'))} onClick={deleteTest} style={{ minHeight: 36 }}>
              {t("test.delete")}
            </button>
          )}
        </div>
      )}
      {flagged && (
        <div data-testid={`request-dnc-${req.id}`} role="alert"
          style={{ padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--danger) / 0.4)", background: "rgb(var(--danger) / 0.08)", fontSize: "14px" }}>
          <strong style={{ color: "rgb(var(--danger))" }}>{t("dncWarning")}</strong>
          {flagged.do_not_contact_reason && <span style={{ display: "block", marginTop: 2, whiteSpace: "pre-wrap" }}>{flagged.do_not_contact_reason}</span>}
          {req.status === "pending" && <span data-testid={`request-blocked-${req.id}`} style={{ display: "block", marginTop: 4 }}>{t("blockedNoApprove")}</span>}
        </div>
      )}
      {family && (
        <div data-testid={`request-family-${req.id}`} role="note"
          style={{ padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--accent) / 0.4)", background: "rgb(var(--accent) / 0.08)", fontSize: "14px" }}>
          <strong style={{ color: "rgb(var(--accent))" }}>{t("familyNote")}</strong>
        </div>
      )}
      {req.instant && (req.instant_paid_at || req.status === "pending") && (
        <div data-testid={`request-instant-${req.id}`} data-state={req.instant_issue ? "issue" : req.instant_paid_at ? "paid" : "waiting"}
          role={req.instant_issue ? "alert" : "note"}
          style={{ padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", fontSize: "14px",
            border: `1px solid rgb(var(${req.instant_issue ? "--danger" : "--accent"}) / 0.4)`, background: `rgb(var(${req.instant_issue ? "--danger" : "--accent"}) / 0.08)` }}>
          {req.instant_issue ? (
            <>
              <strong style={{ color: "rgb(var(--danger))" }}>{t("instant.issueTitle", { amount: money(req.instant_amount ?? null) })}</strong>
              <span style={{ display: "block", marginTop: 2 }}>{t(`instant.issue.${req.instant_issue}`)} {t("instant.refund")}</span>
            </>
          ) : req.instant_paid_at ? t("instant.paid", { amount: money(req.instant_amount ?? null) }) : t("instant.waiting")}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-3)", flexWrap: "wrap", alignItems: "baseline" }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: "16px", color: "rgb(var(--text))" }}>{req.guest_name}</div>
          <div style={{ ...muted, fontSize: "13px" }}>
            <a href={`mailto:${req.guest_email}`} {...hint(th('bkMailGuest'))} style={{ textDecoration: "underline" }}>{req.guest_email}</a>{req.guest_phone ? ` · ${req.guest_phone}` : ""} · {req.locale.toUpperCase()}
          </div>
          {/* 216: WhatsApp answer from the widget: a chat button, or a note to e-mail / call instead. */}
          {req.guest_whatsapp === true && whatsappLink(req.guest_phone) && (
            <div style={{ marginTop: 4 }}>
              <WhatsAppLink href={whatsappLink(req.guest_phone)!} size="sm" testId="request-whatsapp">{t("whatsapp")}</WhatsAppLink>
            </div>
          )}
          {req.guest_whatsapp === false && (
            <div data-testid="request-no-whatsapp" style={{ ...muted, fontSize: "12px", marginTop: 2 }}>{t("noWhatsapp")}</div>
          )}
          {req.guest_company?.name && (
            <div data-testid="request-company" style={{ ...muted, fontSize: "13px" }}>
              {t("company", { name: req.guest_company.name })}
              {[req.guest_company.ico, req.guest_company.dic, req.guest_company.ic_dph].filter(Boolean).length > 0
                ? ` · ${[req.guest_company.ico, req.guest_company.dic, req.guest_company.ic_dph].filter(Boolean).join(" · ")}` : ""}
            </div>
          )}
          {req.guest_street && (
            <div data-testid="request-address" style={{ ...muted, fontSize: "13px" }}>
              {t("address", { address: addressLine({ street: req.guest_street, postal_code: req.guest_postal_code ?? "", city: req.guest_city ?? "", country: req.guest_country ?? "" }) })}
            </div>
          )}
        </div>
        <span style={{ fontSize: "12px", fontWeight: 600, color: `rgb(${badgeColor[status]})` }}>
          {t(`status.${status}`)}{status === "pending" ? ` · ${t("hoursLeft", { n: hoursLeft })}` : ""}
        </span>
      </div>

      {/* Usability PR 4: the request in two lines, then the checks that decide it. */}
      <div data-testid="request-summary" style={{ display: "flex", flexDirection: "column", gap: 2, padding: "var(--space-3)", borderRadius: "var(--radius)", background: "rgb(var(--muted) / 0.08)" }}>
        <span style={{ fontWeight: 600, fontSize: "15px" }}>
          {[req.guest_name, pricing?.unit === "day" ? t("days", { count: nights + 1 }) : t("nights", { count: nights }),
            req.adults != null ? t("summaryTravellers", { adults: req.adults, children: req.children ?? 0 }) : null].filter(Boolean).join(" · ")}
        </span>
        <span style={{ fontSize: "14px" }}>{[vehicleName, `${req.pickup_date} → ${req.return_date}`, shownPrice != null ? money(shownPrice) : null].filter(Boolean).join(" · ")}</span>
      </div>
      {status === "pending" && (vanFree || minStayFail != null || q?.ok) && (
        <div data-testid="request-checks" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {vanFree && check(vanFree.free, "request-check-free", vanFree.free ? t("checks.free") : t("checks.taken", { number: vanFree.number ?? "–" }))}
          {minStayFail != null ? check(false, "request-check-minstay", t("checks.minStayFail", { count: minStayFail }))
            : q?.ok ? check(true, "request-check-minstay", t("checks.minStayOk")) : null}
        </div>
      )}
      <div style={row}><span style={muted}>{t("vehicle")}</span><span>{vehicleName}</span></div>
      <div style={row}>
        <span style={muted}>{t("dates")}</span>
        <span>{req.pickup_date} → {req.return_date} ({pricing?.unit === "day" ? t("days", { count: nights + 1 }) : t("nights", { count: nights })})</span>
      </div>
      {req.adults != null && (
        <div style={row} data-testid="request-guests">
          <span style={muted}>{t("guests")}</span>
          <span>{t("guestsValue", { adults: req.adults, children: req.children ?? 0 })}</span>
        </div>
      )}
      {packageName && <div style={row}><span style={muted}>{t("package")}</span><span>{packageName}</span></div>}
      {(req.package_skip ?? []).length > 0 && (
        <div style={row}><span style={muted}>{t("packageSkipped")}</span><span>{(req.package_skip ?? []).map((id) => extraName(id)).join(", ")}</span></div>
      )}
      {extensions.length > 0 && (
        <div style={row} data-testid="request-extensions">
          <span style={muted}>{t("extensions")}</span>
          <span>{extensions.map((l) => `${extraName(l.catalogExtraId ?? "")} +${l.extraUnits} (${money(l.amount)})`).join(", ")}</span>
        </div>
      )}
      {extras.length > 0 && (
        <div style={row}><span style={muted}>{t("extras")}</span><span>{extras.map(([id, n]) => `${extraName(id)} × ${n}`).join(", ")}</span></div>
      )}
      {(req.pickup_site || req.return_site) && (
        <div style={row} data-testid="request-sites">
          <span style={muted}>{t("sites.label")}</span>
          <span>{req.return_site && req.return_site.name !== req.pickup_site?.name
            ? t("sites.oneWay", { from: req.pickup_site?.name ?? "–", to: req.return_site.name, fee: money(req.one_way_fee ?? 0) })
            : req.pickup_site?.name ?? req.return_site?.name}</span>
        </div>
      )}
      {req.discount_name && (
        <div style={row} data-testid="request-discount" data-discount-id={req.discount_id ?? ""}>
          <span style={muted}>{t("discount.label")}</span>
          <span>{req.discount_percent != null
            ? t("discount.percent", { name: req.discount_name, percent: Number(req.discount_percent) })
            : t("discount.amount", { name: req.discount_name, amount: money(req.discount_amount ?? null) })}</span>
        </div>
      )}
      {req.discount_name && discountPart && discountPart.inside < discountPart.total && (
        <div style={row} data-testid="request-discount-part" data-inside={discountPart.inside} data-total={discountPart.total}>
          <span style={muted} />
          <span style={{ color: "#b45309" }}>{t("discount.seasonPart", { inside: discountPart.inside, total: discountPart.total, unit: pricing?.unit ?? "night" })}</span>
        </div>
      )}
      {stay && (
        <div style={row} data-testid="request-stay">
          <span style={muted}>{t("stay.label")}</span>
          <span>{stay.unit_price != null
            ? t(pricing?.unit === "day" ? "stay.perDay" : "stay.perNight", { price: money(Number(stay.unit_price)) })
            : t("stay.normal")}</span>
        </div>
      )}
      {req.discount_percent != null && !req.discount_name && (
        <div style={row} data-testid="request-rebook" data-percent={Number(req.discount_percent)}>
          <span style={muted}>{t("rebook.label")}</span>
          <span>{t("rebook.value", { percent: Number(req.discount_percent), number: req.rebook_booking?.booking_number ?? "–" })}</span>
        </div>
      )}
      {req.voucher && (
        <div style={row} data-testid="request-voucher" data-number={req.voucher.number}>
          <span style={muted}>{t("voucher.label")}</span>
          <span>{t("voucher.value", { number: req.voucher.number, amount: money(req.voucher_max ?? null) })}</span>
        </div>
      )}
      <div style={row}><span style={muted}>{t("estimate")}</span><span data-testid="request-estimate">{money(req.estimated_total)}</span></div>
      {req.status === "pending" && currentTotal != null && (
        <div style={row}><span style={muted}>{t("currentPrice")}</span><span>{money(currentTotal)}</span></div>
      )}
      {req.status === "pending" && currentTotal != null && req.estimated_total != null
        && Math.abs(Number(req.estimated_total) - currentTotal) > 0.01 && (
        <p data-testid="request-estimate-differs" style={{ margin: 0, fontSize: "13px", color: "#b45309" }}>{t("estimateDiffers")}</p>
      )}
      {req.final_price != null && <div style={row}><span style={muted}>{t("finalPrice")}</span><span>{money(req.final_price)}</span></div>}
      {src && (
        <div style={row}>
          <span style={muted}>{t("source")}</span>
          <span data-testid="request-source">{[src.channel, src.campaign, src.medium].filter(Boolean).join(" · ")}</span>
        </div>
      )}
      {terms?.legal_documents && (
        <div style={row}>
          <span style={muted}>{t("terms.label")}</span>
          <span data-testid="request-terms">
            {t("terms.accepted", {
              version: terms.legal_documents.version,
              language: terms.legal_documents.locale.toUpperCase(),
              at: new Date(terms.accepted_at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
            })}
            {terms.emailed_at ? ` · ${t("terms.emailed")}` : ""}
          </span>
        </div>
      )}
      {req.message && <p style={{ margin: 0, fontSize: "14px", whiteSpace: "pre-wrap", ...muted }}>“{req.message}”</p>}
      {/* Extras phase 6 (migration 119): extras on this request that need approval. */}
      <ExtraApprovals requestId={req.id} />
      {req.staff_note && <p style={{ margin: 0, fontSize: "13px", ...muted }}>{t("noteSent")}: {req.staff_note}</p>}
      {req.booking_id && (
        <div><Link href={`/${locale}/staff/bookings/${req.booking_id}`} data-testid="request-booking-link">{t("openBooking")}</Link></div>
      )}

      {status === "pending" && isAdmin && (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", borderTop: "1px solid rgb(var(--border))", paddingTop: "var(--space-3)" }}>
          {/* Kevin 2026-12-28: the request's own decision, apart from approving single extras above. */}
          <strong data-testid="request-actions-title" style={{ fontSize: 15 }}>{t("actionsTitle")}</strong>
          {family && (
            <label data-testid="confirm-deposit-label" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "14px", minHeight: 36 }}>
              <input type="checkbox" data-testid="confirm-deposit" checked={askDeposit} disabled={busy}
                onChange={(e) => setAskDeposit(e.target.checked)} style={{ width: 18, height: 18 }} />
              {t("askDeposit")}
            </label>
          )}
          <button type="button" className="btn btn-primary" data-testid="confirm-request" {...hint(th('requestConfirm'))} disabled={busy || !!flagged} title={flagged ? t("blockedNoApprove") : undefined} onClick={() => act("confirm")}
            style={{ minHeight: 48, fontSize: "16px", fontWeight: 600 }}>
            {shownPrice != null ? t("approvePrice", { price: money(shownPrice) }) : t("approve")}
          </button>
          <div style={{ display: "flex", gap: "var(--space-4)", flexWrap: "wrap", alignItems: "center", fontSize: "14px" }}>
            <button type="button" data-testid="request-change" {...hint(th('bkReqChange'))} aria-expanded={changeOpen} disabled={busy} onClick={() => setChangeOpen((o) => !o)} style={linkBtn}>
              {t("change")} {changeOpen ? "▴" : "▾"}
            </button>
            <button type="button" data-testid="request-decline-open" {...hint(th('bkReqDeclineOpen'))} aria-expanded={declineOpen} disabled={busy} onClick={() => setDeclineOpen((o) => !o)} style={linkBtn}>
              {t("declineLink")} {declineOpen ? "▴" : "▾"}
            </button>
            <a href={message} target={message.startsWith("mailto:") ? undefined : "_blank"} rel="noopener noreferrer" data-testid="request-message" {...hint(th('bkReqMessage'))} style={linkBtn}>{t("message")}</a>
          </div>
          {changeOpen && (
            <div data-testid="request-change-panel" style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap", alignItems: "flex-end" }}>
              <div>
                <label htmlFor={`price-${req.id}`} className="label">{t("confirm.price", { currency: req.currency ?? currency })}</label>
                <input id={`price-${req.id}`} data-testid="confirm-price" className="input" type="number" min={0} step="0.01" inputMode="decimal"
                  value={price} onChange={(e) => setPrice(e.target.value)} style={{ width: 140 }} disabled={busy} />
              </div>
              <div style={{ flex: "1 1 220px" }}>
                <label htmlFor={`note-${req.id}`} className="label">{t("confirm.note")}</label>
                <input id={`note-${req.id}`} data-testid="confirm-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
              </div>
            </div>
          )}
          {declineOpen && (
            <div data-testid="request-decline-panel" style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap", alignItems: "flex-end" }}>
              <div style={{ flex: "1 1 220px" }}>
                <label htmlFor={`reason-${req.id}`} className="label">{t("decline.reason")}</label>
                <input id={`reason-${req.id}`} data-testid="decline-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
              </div>
              <button type="button" className="btn btn-secondary" data-testid="decline-request" {...hint(th('requestDecline'))} disabled={busy} onClick={() => act("decline")}>
                {t("decline.button")}
              </button>
            </div>
          )}
        </div>
      )}

      {msg && (
        <p role="status" data-testid="request-msg" style={{ margin: 0, fontSize: "14px", color: msg.ok ? "rgb(var(--success))" : "rgb(var(--danger))" }}>{msg.text}</p>
      )}
    </article>
  );
}
