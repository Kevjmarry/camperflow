"use client";

import { useState, useEffect, useMemo, useDeferredValue, useRef } from "react";
import { appNowMs } from '@/lib/time/appNow'
import { createClient } from "@/lib/supabase/client";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { whatsappLink } from "@/lib/customers/whatsapp";
import OfferComposer from "@/components/staff/customers/OfferComposer";
import PageContainer from "@/components/PageContainer";
import { useTranslations } from "next-intl";
import WhatsAppLink from "@/components/WhatsAppLink";
import { isPlaceholderName, isPlaceholderPhone } from "@/lib/customers/placeholders";
import { CONTACT_FILTERS, filterContacts, type ContactFilter } from "@/lib/customers/contactFilters";
import ContactRowEditor from "@/components/staff/customers/ContactRowEditor";
import { hint } from '@/lib/ui/hint'
import { isEmail, OFFER_MAX_RECIPIENTS } from "@/lib/customers/offer";

const TIDY_FILTERS = new Set<ContactFilter>(["noEmail", "noPhone", "sharedPhone", "checkNames"]);

// Clients list (density audit, Kevin 2026-12-07): grouped by what matters today — on rent now,
// coming up, recent guests, everyone else (folded). Phones get a card per client, wide screens a
// table. Every read is scoped to the staff member's company.

interface Customer {
  id: string;
  full_name: string | null;
  first_name?: string | null; // 216
  last_name?: string | null;
  email: string | null;
  phone: string | null;
  created_at: string | null;
  /** Unsubscribed from offers (143). */
  marketing_opt_out_at: string | null;
  /** "Don't rent / don't contact" flag set by a manager (145). */
  do_not_contact_at: string | null;
  /** Friends & family: their bookings are free stays (179). */
  friends_family_at: string | null;
  /** Imported leads (171): offers only with an explicit opt-in from the file. */
  source_type?: string | null;
  marketing_opt_in?: boolean | null;
}

interface BookingRow {
  customer_id: string;
  status: string | null;
  pickup_at: string | null;
  return_at: string | null;
  vehicle_id: string | null;
}

type Group = "onRent" | "upcoming" | "recent" | "other";
const GROUPS: Group[] = ["onRent", "upcoming", "recent", "other"];

interface Row {
  customer: Customer;
  trips: number;
  group: Group;
  /** The booking that puts the client in their group (null for "other"). */
  focus: BookingRow | null;
  /** Date the group is sorted by. */
  sortAt: number;
}

const cleanName = (n: string | null) => (n ?? "").replace(/^(\[\?\]|\?)\s*/, "").trim();

function buildRows(customers: Customer[], bookings: BookingRow[], now: number): Row[] {
  const byCustomer = new Map<string, BookingRow[]>();
  for (const b of bookings) {
    const list = byCustomer.get(b.customer_id) ?? [];
    list.push(b);
    byCustomer.set(b.customer_id, list);
  }
  const t = (d: string | null) => (d ? Date.parse(d) : NaN);
  return customers.map((c): Row => {
    const list = byCustomer.get(c.id) ?? [];
    const onRent = list.filter((b) => b.status === "on_rent").sort((a, b) => t(a.return_at) - t(b.return_at))[0];
    if (onRent) return { customer: c, trips: list.length, group: "onRent", focus: onRent, sortAt: t(onRent.return_at) || 0 };
    const upcoming = list
      .filter((b) => (b.status === "confirmed" || b.status === "pending") && t(b.pickup_at) >= now - 86_400_000)
      .sort((a, b) => t(a.pickup_at) - t(b.pickup_at))[0];
    if (upcoming) return { customer: c, trips: list.length, group: "upcoming", focus: upcoming, sortAt: t(upcoming.pickup_at) };
    const recent = list
      .filter((b) => t(b.pickup_at) < now)
      .sort((a, b) => (t(b.return_at) || t(b.pickup_at)) - (t(a.return_at) || t(a.pickup_at)))[0];
    if (recent) return { customer: c, trips: list.length, group: "recent", focus: recent, sortAt: -(t(recent.return_at) || t(recent.pickup_at)) };
    return { customer: c, trips: list.length, group: "other", focus: null, sortAt: 0 };
  });
}

export default function CustomersPage() {
  const { locale } = useParams<{ locale: string }>();
  const t = useTranslations("staffCustomers");
  const tHint = useTranslations('hints');
  const router = useRouter();
  const [supabase] = useState(() => createClient());

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [vehicles, setVehicles] = useState<Record<string, string>>({});
  const [now, setNow] = useState(0);
  // Returning-guest discount % (migration 125) when the company has it switched on; null when off.
  const [returningPercent, setReturningPercent] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  // Offer broadcast (migration 143): managers tick clients, then write one offer for all of them.
  const [canManage, setCanManage] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [composing, setComposing] = useState(false);
  // Contacts cleanup (179): edit in the list, and filters to find what needs fixing.
  const [companyId, setCompanyId] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [filter, setFilter] = useState<ContactFilter>("all");
  // Quick tidy (2026-12-31): the clean-up filters show after "Tidy list"; a filter with 0 clients is hidden.
  const [showTidy, setShowTidy] = useState(false);
  const moreRef = useRef<HTMLDetailsElement>(null);
  // Client groups (Kevin 2026-12-24): tick clients, then add them to Friends, family & staff or block them.
  const [grouping, setGrouping] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [blockReason, setBlockReason] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupMsg, setGroupMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        router.push(`/${locale}/staff/login`);
        return;
      }
      const { data: profile } = await supabase
        .from("staff_profiles")
        .select("company_id")
        .eq("auth_user_id", user.id)
        .maybeSingle();
      const companyId = profile?.company_id as string | undefined;
      if (companyId) {
        // The API returns at most 1000 rows per call, so read in pages.
        const all = async <T,>(page: (from: number) => PromiseLike<{ data: T[] | null; error: unknown }>) => {
          const out: T[] = [];
          for (let from = 0; ; from += 1000) {
            const { data, error } = await page(from);
            if (error || !data) break;
            out.push(...data);
            if (data.length < 1000) break;
          }
          return out;
        };
        const [cs, bs, vs, st, cm] = await Promise.all([
          all<Customer>((from) => supabase.from("customers").select("id, full_name, first_name, last_name, email, phone, created_at, marketing_opt_out_at, do_not_contact_at, friends_family_at, source_type, marketing_opt_in")
            .eq("company_id", companyId).order("id").range(from, from + 999)),
          all<BookingRow>((from) => supabase.from("bookings").select("customer_id, status, pickup_at, return_at, vehicle_id")
            .eq("company_id", companyId).not("customer_id", "is", null).not("status", "in", "(cancelled,blocked,draft)")
            .order("id").range(from, from + 999)),
          supabase.from("vehicles").select("id, name").eq("company_id", companyId),
          supabase.from("company_settings").select("rebook_discount_enabled, rebook_discount_percent").eq("id", companyId).maybeSingle(),
          supabase.rpc("current_staff_can_manage"),
        ]);
        setCanManage(cm.data === true);
        setCompanyId(companyId);
        const s = st.data as { rebook_discount_enabled: boolean | null; rebook_discount_percent: number | null } | null;
        setReturningPercent(s?.rebook_discount_enabled && s.rebook_discount_percent != null ? Number(s.rebook_discount_percent) : null);
        setCustomers(cs);
        setBookings(bs);
        setVehicles(Object.fromEntries(((vs.data ?? []) as { id: string; name: string | null }[]).map((v) => [v.id, v.name ?? ""])));
      }
      setNow(appNowMs());
      setLoading(false);
    }
    load();
  }, [supabase, router, locale]);

  const rows = useMemo(() => buildRows(customers, bookings, now), [customers, bookings, now]);
  // Clients with a finished trip get the returning-guest offer (exact state is on their profile).
  const returning = useMemo(() => new Set(bookings.filter((b) => b.status === "completed").map((b) => b.customer_id)), [bookings]);
  // Never on a placeholder client ("Unknown guest" / filler phone): that's many guests, not one.
  const realClient = (id: string) => {
    const c = byId.get(id);
    return !!c && !isPlaceholderName(c.full_name) && (!!c.email || !isPlaceholderPhone(c.phone));
  };
  const badge = (id: string) => returningPercent != null && returning.has(id) && realClient(id) && (
    <span data-testid={`customer-returning-${id}`} style={{ fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: 999, background: "rgb(var(--success) / 0.12)", color: "rgb(var(--success))", whiteSpace: "nowrap" }}>
      {t("list.returning", { percent: returningPercent })}
    </span>
  );

  // Kevin #7: flagged clients stay listed but can't be contacted; opted-out ones get no offers.
  const flagged = (c: Customer) => !!c.do_not_contact_at;
  const noOffers = (c: Customer) => flagged(c) || !!c.marketing_opt_out_at;
  const byId = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const familyBadge = (c: Customer) => c.friends_family_at ? (
    <span data-testid={`customer-family-${c.id}`} style={{ fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: 999, background: "rgb(var(--accent) / 0.12)", color: "rgb(var(--accent))", whiteSpace: "nowrap" }}>
      {t("list.family")}
    </span>
  ) : null;
  const editButton = (c: Customer) => editing !== c.id && (
    <button type="button" data-testid={`customer-edit-${c.id}`} {...hint(tHint('cuEditInline'))} aria-label={t("edit.open", { name: cleanName(c.full_name) || "—" })}
      onClick={() => setEditing(c.id)}
      style={{ background: "none", border: "1px solid rgb(var(--border))", borderRadius: 6, cursor: "pointer", padding: "2px 8px", fontSize: "13px", color: "rgb(var(--muted))", minHeight: 28, flexShrink: 0 }}>
      ✎
    </button>
  );
  const editor = (c: Customer) => (
    <ContactRowEditor supabase={supabase} companyId={companyId} contact={c}
      onCancel={() => setEditing(null)}
      onSaved={(s) => { setCustomers((prev) => prev.map((x) => (x.id === c.id ? { ...x, ...s } : x))); setEditing(null); }} />
  );
  const contactBadge = (c: Customer) => flagged(c) ? (
    <span data-testid={`customer-dnc-${c.id}`} style={{ fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: 999, background: "rgb(var(--danger) / 0.12)", color: "rgb(var(--danger))", whiteSpace: "nowrap" }}>
      {t("list.doNotContact")}
    </span>
  ) : c.marketing_opt_out_at ? (
    <span data-testid={`customer-optout-${c.id}`} style={{ fontSize: "11px", fontWeight: 600, padding: "1px 6px", borderRadius: 999, background: "rgb(var(--muted) / 0.15)", color: "rgb(var(--muted))", whiteSpace: "nowrap" }}>
      {t("list.noMarketing")}
    </span>
  ) : null;

  const wa = (id: string, phone: string | null) => {
    if (byId.get(id) && flagged(byId.get(id)!)) return null;
    const href = whatsappLink(phone);
    return href && (
      <WhatsAppLink href={href} size="sm" testId={`customer-whatsapp-${id}`}>{t("list.whatsapp")}</WhatsAppLink>
    );
  };

  const toggle = (ids: string[], on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  // Ticking is on while choosing offer recipients or grouping clients; only offers skip flagged ones.
  const picking = selecting || grouping;
  const pick = (id: string, name: string) => {
    if (!picking) return null;
    const c = byId.get(id);
    const blocked = selecting && !!c && noOffers(c);
    return (
      <input type="checkbox" data-testid={`offer-pick-${id}`} aria-label={t("offer.pick", { name })}
        checked={!blocked && selected.has(id)} disabled={blocked} title={blocked ? t("offer.cannotPick") : undefined}
        onChange={(e) => toggle([id], e.target.checked)}
        style={{ width: 18, height: 18, flexShrink: 0, margin: 0 }} />
    );
  };
  // Usability PR 5: who the offer reaches, live (the same rules the send uses: no e-mail, unsubscribed,
  // don't contact, or an imported lead without opt-in are skipped).
  const reach = useMemo(() => {
    let n = 0;
    for (const id of selected) {
      const c = byId.get(id);
      if (c && !noOffers(c) && !(c.source_type && c.marketing_opt_in !== true) && isEmail(c.email)) n++;
    }
    return { n, skipped: selected.size - n };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, byId]);
  // Offer presets: pick a usual audience in one tap (ticks stay editable).
  const PRESETS = ["pastGuests", "returning", "everyone"] as const;
  const applyPreset = (k: (typeof PRESETS)[number]) => {
    const ids = rows.filter((r) => !noOffers(r.customer) && (
      k === "everyone" ? true
        : k === "returning" ? r.trips >= 2
        : returning.has(r.customer.id) && r.group !== "onRent" && r.group !== "upcoming"
    )).map((r) => r.customer.id).slice(0, OFFER_MAX_RECIPIENTS);
    setSelected(new Set(ids));
  };
  const pickAll = (g: Group | "filtered", list: Row[]) => {
    if (!picking) return null;
    const ids = list.filter((r) => grouping || !noOffers(r.customer)).map((r) => r.customer.id);
    const all = ids.every((id) => selected.has(id));
    return (
      <button type="button" className="btn btn-secondary" data-testid={`offer-pick-all-${g}`}
        onClick={(e) => { e.preventDefault(); toggle(ids, !all); }}
        style={{ fontSize: "12px", padding: "2px 10px", marginLeft: "var(--space-2)" }}>
        {all ? t("offer.unselectAll") : t("offer.selectAll")}
      </button>
    );
  };

  // Speed (Kevin 2026-12-24): typing stays smooth; the long list catches up a moment later.
  const deferredSearch = useDeferredValue(search);
  const q = deferredSearch.trim().toLowerCase();
  const filtered = useMemo(() => q
    ? rows.filter(({ customer: c }) =>
        cleanName(c.full_name).toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q) ||
        (c.phone ?? "").toLowerCase().includes(q))
    : rows, [rows, q]);

  // A filter (179) shows one flat list, sorted for the job (by name; shared phones side by side).
  const filteredFlat = useMemo(() => {
    if (filter === "all") return [];
    const rowOf = new Map(filtered.map((r) => [r.customer.id, r]));
    return filterContacts(filtered.map((r) => r.customer), filter, (c) => cleanName(c.full_name))
      .map((c) => rowOf.get(c.id)!);
  }, [filtered, filter]);
  const filterCount = useMemo(() => Object.fromEntries(CONTACT_FILTERS.map((f) => [f,
    f === "all" ? customers.length : filterContacts(customers, f, (c) => cleanName(c.full_name)).length])) as Record<ContactFilter, number>, [customers]);

  const grouped = useMemo(() => {
    const g: Record<Group, Row[]> = { onRent: [], upcoming: [], recent: [], other: [] };
    for (const r of filtered) g[r.group].push(r);
    for (const k of GROUPS) {
      g[k].sort((a, b) => k === "other"
        ? cleanName(a.customer.full_name).localeCompare(cleanName(b.customer.full_name))
        : a.sortAt - b.sortAt);
    }
    return g;
  }, [filtered]);

  const fmt = (d: string | null) =>
    d ? new Date(d).toLocaleDateString(locale, { day: "2-digit", month: "short", year: "numeric" }) : "—";

  // What the row says about the client's focus booking, per group.
  const focusText = (r: Row) => {
    const b = r.focus;
    if (!b) return r.trips === 0 ? t("list.never") : "";
    const v = (b.vehicle_id && vehicles[b.vehicle_id]) || t("list.noVehicle");
    if (r.group === "onRent") return t("list.onRentUntil", { vehicle: v, date: fmt(b.return_at) });
    if (r.group === "upcoming") return t("list.pickupOn", { vehicle: v, date: fmt(b.pickup_at) });
    return t("list.lastTrip", { vehicle: v, date: fmt(b.return_at ?? b.pickup_at) });
  };

  const th: React.CSSProperties = { padding: "var(--space-2) var(--space-3)", fontWeight: 500 };
  const td: React.CSSProperties = { padding: "var(--space-3)", color: "rgb(var(--text))" };

  const renderGroup = (g: Group | "filtered", list: Row[]) => (
    <div data-testid={`customers-group-${g}`} data-count={list.length} style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      {/* Phones: one card per client */}
      <div className="customers-cards" style={{ flexDirection: "column", gap: "var(--space-2)" }}>
        {list.map((r) => (
          <div key={r.customer.id} data-testid={`customer-card-${r.customer.id}`} data-trips={r.trips} data-flagged={flagged(r.customer) ? "true" : "false"}
            style={{ opacity: flagged(r.customer) ? 0.6 : 1, border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", padding: "var(--space-3)", display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-2)", alignItems: "baseline" }}>
              {pick(r.customer.id, cleanName(r.customer.full_name))}
              <Link {...hint(tHint('cuOpenProfile'))} href={`/${locale}/staff/customers/${r.customer.id}`} style={{ fontWeight: 600, color: "rgb(var(--accent))", textDecoration: "none", minWidth: 0, overflowWrap: "anywhere" }}>
                {cleanName(r.customer.full_name) || "—"}
              </Link>
              <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {familyBadge(r.customer)}
                {contactBadge(r.customer)}
                {badge(r.customer.id)}
                <span style={{ fontSize: "12px", color: "rgb(var(--muted))", whiteSpace: "nowrap" }}>{t("list.trips", { n: r.trips })}</span>
                {editButton(r.customer)}
              </span>
            </div>
            {editing === r.customer.id && editor(r.customer)}
            {focusText(r) && <span style={{ fontSize: "13px", color: "rgb(var(--text))" }}>{focusText(r)}</span>}
            {editing !== r.customer.id && !r.customer.email && <span data-testid={`customer-no-email-${r.customer.id}`} style={{ fontSize: "12px", color: "rgb(var(--muted))" }}>{t("list.noEmail")}</span>}
            {editing !== r.customer.id && r.customer.phone && (
              <span style={{ display: "flex", gap: "var(--space-3)", alignItems: "baseline", flexWrap: "wrap" }}>
                <a href={`tel:${r.customer.phone.replace(/\s+/g, "")}`} style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{r.customer.phone}</a>
                {wa(r.customer.id, r.customer.phone)}
              </span>
            )}
          </div>
        ))}
      </div>
      {/* Wide screens: a table */}
      <div className="customers-table" style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "14px" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid rgb(var(--border))", color: "rgb(var(--muted))", textAlign: "left" }}>
              <th style={th}>{t("table.name")}</th>
              <th style={th}>{t(`list.col.${g}`)}</th>
              <th style={th}>{t("table.phone")}</th>
              <th style={th}>{t("table.email")}</th>
              <th style={th}>{t("table.trips")}</th>
              <th style={{ ...th, width: 1 }}><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{t("edit.column")}</span></th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.customer.id} data-testid={`customer-row-${r.customer.id}`} data-flagged={flagged(r.customer) ? "true" : "false"}
                style={{ borderBottom: "1px solid rgb(var(--border))", opacity: flagged(r.customer) && editing !== r.customer.id ? 0.6 : 1 }}>
                {editing === r.customer.id ? (
                  <td style={td} colSpan={6}>
                    <strong style={{ display: "block", marginBottom: 6 }}>{cleanName(r.customer.full_name) || "—"}</strong>
                    {editor(r.customer)}
                  </td>
                ) : (<>
                <td style={td}>
                  {pick(r.customer.id, cleanName(r.customer.full_name))}{picking && " "}
                  <Link {...hint(tHint('cuOpenProfile'))} href={`/${locale}/staff/customers/${r.customer.id}`} style={{ color: "rgb(var(--accent))", textDecoration: "none", fontWeight: 500 }}>
                    {cleanName(r.customer.full_name) || "—"}
                  </Link>{" "}
                  {familyBadge(r.customer)}{" "}
                  {contactBadge(r.customer)}{" "}
                  {badge(r.customer.id)}
                </td>
                <td style={td}>{focusText(r) || "—"}</td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>{r.customer.phone ?? "—"}{r.customer.phone && !flagged(r.customer) && whatsappLink(r.customer.phone) && " · "}{wa(r.customer.id, r.customer.phone)}</td>
                <td style={td}>{r.customer.email ?? "—"}</td>
                <td style={td} data-testid={`customer-trips-${r.customer.id}`}>{r.trips}</td>
                <td style={{ ...td, textAlign: "right" }}>{editButton(r.customer)}</td>
                </>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  const h2: React.CSSProperties = { fontSize: "16px", fontWeight: 600, margin: 0, color: "rgb(var(--text))" };

  // Group change for every ticked client, scoped to the company (the database lets only managers
  // change Friends, family & staff). Existing bookings stay as they are.
  async function applyGroup(action: "familyAdd" | "familyRemove" | "block" | "unblock") {
    const ids = [...selected];
    if (!ids.length || !companyId) return;
    const stamp = new Date().toISOString();
    const patch: Partial<Customer> & { do_not_contact_reason?: string | null } =
      action === "familyAdd" ? { friends_family_at: stamp }
      : action === "familyRemove" ? { friends_family_at: null }
      : action === "block" ? { do_not_contact_at: stamp, do_not_contact_reason: blockReason.trim().slice(0, 500) || null }
      : { do_not_contact_at: null, do_not_contact_reason: null };
    setGroupBusy(true);
    setGroupMsg(null);
    let failed = false;
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from("customers").update(patch).eq("company_id", companyId).in("id", ids.slice(i, i + 200));
      if (error) { failed = true; break; }
    }
    setGroupBusy(false);
    if (failed) { setGroupMsg({ ok: false, text: t("group.error") }); return; }
    const local: Partial<Customer> = { ...patch };
    delete (local as { do_not_contact_reason?: unknown }).do_not_contact_reason;
    const set = new Set(ids);
    setCustomers((prev) => prev.map((c) => (set.has(c.id) ? { ...c, ...local } : c)));
    setGroupMsg({ ok: true, text: t("group.done", { n: ids.length }) });
    setSelected(new Set());
    setBlocking(false);
    setBlockReason("");
  }

  const groupButton = (
    <button type="button" data-testid="group-start" {...hint(tHint('groupStart'))} className="btn btn-secondary" style={grouping ? undefined : { justifyContent: "flex-start" }}
      onClick={() => { if (moreRef.current) moreRef.current.open = false; setGrouping(!grouping); setSelecting(false); setSelected(new Set()); setBlocking(false); setGroupMsg(null); }}>
      {grouping ? t("group.cancel") : t("group.start")}
    </button>
  );

  return (
    <PageContainer maxWidth="1400px">
      {selecting && selected.size > 0 && (
        <div data-testid="offer-bar" className="offer-bar" style={{ position: "fixed", left: 0, right: 0, zIndex: 60, display: "flex", justifyContent: "center", gap: "var(--space-3)", alignItems: "center", padding: "var(--space-3)", background: "rgb(var(--surface))", borderTop: "1px solid rgb(var(--border))", boxShadow: "0 -4px 12px rgb(0 0 0 / 0.08)" }}>
          <span data-testid="offer-count" data-count={selected.size} style={{ fontSize: "14px" }}>{t("offer.selected", { n: selected.size })}</span>
          <span data-testid="offer-reach" data-n={reach.n} data-skipped={reach.skipped} style={{ fontSize: "14px", color: "rgb(var(--muted))" }}>{t("offer.reach", { n: reach.n, m: reach.skipped })}</span>
          <button type="button" className="btn btn-primary" data-testid="offer-write" onClick={() => setComposing(true)}>{t("offer.write")}</button>
        </div>
      )}
      {grouping && (selected.size > 0 || groupMsg) && (
        <div data-testid="group-bar" className="offer-bar" style={{ position: "fixed", left: 0, right: 0, zIndex: 60, display: "flex", justifyContent: "center", gap: "var(--space-2)", alignItems: "center", flexWrap: "wrap", padding: "var(--space-3)", background: "rgb(var(--surface))", borderTop: "1px solid rgb(var(--border))", boxShadow: "0 -4px 12px rgb(0 0 0 / 0.08)" }}>
          {groupMsg && selected.size === 0 ? (
            <span data-testid="group-result" role={groupMsg.ok ? "status" : "alert"} style={{ fontSize: "14px", color: groupMsg.ok ? "rgb(var(--success))" : "rgb(var(--error))" }}>{groupMsg.text}</span>
          ) : blocking ? (<>
            <input type="text" className="input" data-testid="group-block-reason" value={blockReason} maxLength={500}
              onChange={(e) => setBlockReason(e.target.value)} placeholder={t("group.reason")} aria-label={t("group.reason")}
              style={{ minHeight: 36, minWidth: 0, flex: "1 1 220px", maxWidth: 420 }} />
            <button type="button" className="btn btn-primary" data-testid="group-block-confirm" {...hint(tHint('groupBlockConfirm'))} disabled={groupBusy}
              onClick={() => applyGroup("block")} style={{ background: "rgb(var(--danger))", borderColor: "rgb(var(--danger))" }}>
              {t("group.confirmBlock", { n: selected.size })}
            </button>
            <button type="button" className="btn btn-secondary" data-testid="group-block-cancel" onClick={() => setBlocking(false)}>{t("group.cancel")}</button>
          </>) : (<>
            <span data-testid="group-count" data-count={selected.size} style={{ fontSize: "14px" }}>{t("offer.selected", { n: selected.size })}</span>
            <button type="button" className="btn btn-primary" data-testid="group-family-add" {...hint(tHint('groupFamilyAdd'))} disabled={groupBusy} onClick={() => applyGroup("familyAdd")}>{t("group.addFamily")}</button>
            <button type="button" className="btn btn-secondary" data-testid="group-family-remove" {...hint(tHint('groupFamilyRemove'))} disabled={groupBusy} onClick={() => applyGroup("familyRemove")}>{t("group.removeFamily")}</button>
            <button type="button" className="btn btn-secondary" data-testid="group-block" {...hint(tHint('groupBlock'))} disabled={groupBusy} onClick={() => setBlocking(true)} style={{ color: "rgb(var(--danger))" }}>{t("group.block")}</button>
            <button type="button" className="btn btn-secondary" data-testid="group-unblock" {...hint(tHint('groupUnblock'))} disabled={groupBusy} onClick={() => applyGroup("unblock")}>{t("group.unblock")}</button>
            {groupMsg && !groupMsg.ok && <span data-testid="group-result" role="alert" style={{ fontSize: "14px", color: "rgb(var(--error))" }}>{groupMsg.text}</span>}
          </>)}
        </div>
      )}
      {composing && (
        <OfferComposer customerIds={[...selected]} returningPercent={returningPercent}
          onClose={(sent) => { setComposing(false); if (sent) { setSelecting(false); setSelected(new Set()); } }} />
      )}
      <style>{`
        .customers-cards { display: none; }
        /* The offer bar sits above the phone menu bar (60px + safe area, MobileBottomNav). */
        .offer-bar { bottom: 0; }
        @media (max-width: 767px) { .offer-bar { bottom: calc(60px + env(safe-area-inset-bottom)); } }
        @media (max-width: 767px) {
          .customers-cards { display: flex; }
          .customers-table { display: none; }
        }
      `}</style>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <div className="surface page-surface">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0 }}>{t("title")}</h1>
            {/* Quick tidy (usability audit 2026-12-31): Send offer stays; Import and Group clients sit under "⋯". */}
            <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
            {canManage && customers.length > 0 && grouping && groupButton}
            {canManage && customers.length > 0 && (
              <button type="button" data-testid="offer-start" {...hint(tHint('offerStart'))} className="btn btn-secondary"
                onClick={() => { setSelecting(!selecting); setGrouping(false); setSelected(new Set()); setGroupMsg(null); }}>
                {selecting ? t("offer.cancel") : t("offer.start")}
              </button>
            )}
            {canManage && (
              <details ref={moreRef} data-testid="customers-more" style={{ position: "relative" }}>
                <summary aria-label={t("moreMenu")} {...hint(tHint('cuMore'))} className="btn btn-secondary" style={{ listStyle: "none", cursor: "pointer", minWidth: 44, justifyContent: "center" }}>⋯</summary>
                <div role="menu" style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 50, minWidth: 220, display: "flex", flexDirection: "column", gap: 6, padding: "var(--space-2)", background: "rgb(var(--surface))", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", boxShadow: "0 8px 24px rgb(0 0 0 / 0.12)" }}>
                  <Link href={`/${locale}/staff/customers/import`} data-testid="customers-import" {...hint(tHint('cuImport'))} role="menuitem" className="btn btn-secondary" style={{ justifyContent: "flex-start" }}>
                    {t("importButton")}
                  </Link>
                  {customers.length > 0 && !grouping && groupButton}
                </div>
              </details>
            )}
            </div>
          </div>
          <input
            type="text"
            className="input"
            placeholder={t("searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="customers-search"
            style={{ width: "100%", maxWidth: "360px", minHeight: "36px", padding: "var(--space-2) var(--space-3)" }}
          />
          {selecting && (
            <p data-testid="offer-help" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("offer.help")}</p>
          )}
          {selecting && (
            <div data-testid="offer-presets" style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{t("offer.presets")}</span>
              {PRESETS.map((k) => (
                <button key={k} type="button" className="btn btn-secondary" data-testid={`offer-preset-${k}`} {...hint(tHint('cuPreset'))} onClick={() => applyPreset(k)}
                  style={{ fontSize: "13px", padding: "4px 12px", minHeight: 32 }}>{t(`offer.preset.${k}`)}</button>
              ))}
            </div>
          )}
          {grouping && (
            <p data-testid="group-help" style={{ margin: 0, fontSize: "14px", color: "rgb(var(--muted))" }}>{t("group.help")}</p>
          )}

          {customers.length > 0 && (
            <div role="group" aria-label={t("filter.label")} data-testid="customers-filters" style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
              {CONTACT_FILTERS.filter((f) => f === "all" || f === filter || (filterCount[f] > 0 && (showTidy || !TIDY_FILTERS.has(f)))).map((f) => (
                <button key={f} type="button" data-testid={`customers-filter-${f}`} data-count={filterCount[f]} aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                  className={filter === f ? "btn btn-primary" : "btn btn-secondary"}
                  style={{ fontSize: "13px", padding: "4px 12px", minHeight: 32 }}>
                  {t(`filter.${f}`)} <span style={{ opacity: 0.75 }}>({filterCount[f]})</span>
                </button>
              ))}
              {!showTidy && CONTACT_FILTERS.some((f) => TIDY_FILTERS.has(f) && f !== filter && filterCount[f] > 0) && (
                <button type="button" data-testid="customers-tidy" {...hint(tHint('cuTidy'))} onClick={() => setShowTidy(true)} className="btn btn-secondary"
                  style={{ fontSize: "13px", padding: "4px 12px", minHeight: 32, borderStyle: "dashed" }}>{t("filter.tidy")} ›</button>
              )}
            </div>
          )}
          {filter !== "all" && (
            <p data-testid="customers-filter-help" style={{ margin: 0, fontSize: "13px", color: "rgb(var(--muted))" }}>{t(`filter.help.${filter}`)}</p>
          )}

          {loading ? (
            <div style={{ padding: "var(--space-8)", textAlign: "center", color: "rgb(var(--muted))" }}>{t("loading")}</div>
          ) : customers.length === 0 ? (
            <div style={{ padding: "var(--space-10)", textAlign: "center", color: "rgb(var(--muted))", border: "1px dashed rgb(var(--border))", borderRadius: "var(--radius-md)" }}>
              {t("empty")}
            </div>
          ) : filter !== "all" ? (
            filteredFlat.length === 0
              ? <div data-testid="customers-filter-empty" style={{ padding: "var(--space-8)", textAlign: "center", color: "rgb(var(--muted))" }}>{t("filter.empty")}</div>
              : (<div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  {picking && <div>{pickAll("filtered", filteredFlat)}</div>}
                  {renderGroup("filtered", filteredFlat)}
                </div>)
          ) : filtered.length === 0 ? (
            <div style={{ padding: "var(--space-8)", textAlign: "center", color: "rgb(var(--muted))" }}>{t("noResults")}</div>
          ) : (
            <>
              {(["onRent", "upcoming", "recent"] as const).map((g) => grouped[g].length > 0 && (
                <section key={g} style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                  <h2 style={h2}>{t(`list.group.${g}`)} <span style={{ color: "rgb(var(--muted))", fontWeight: 400 }}>({grouped[g].length})</span>{pickAll(g, grouped[g])}</h2>
                  {renderGroup(g, grouped[g])}
                </section>
              ))}
              {grouped.other.length > 0 && (
                // Search shows everyone; otherwise clients without a current or past trip stay folded.
                <details open={!!q} data-testid="customers-other">
                  <summary style={{ ...h2, cursor: "pointer" }}>
                    {t("list.group.other")} <span style={{ color: "rgb(var(--muted))", fontWeight: 400 }}>({grouped.other.length})</span>{pickAll("other", grouped.other)}
                  </summary>
                  <div style={{ marginTop: "var(--space-3)" }}>{renderGroup("other", grouped.other)}</div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
      </div>
    </PageContainer>
  );
}
