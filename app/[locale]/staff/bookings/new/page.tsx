"use client";

import { useState, useEffect, useRef, FormEvent } from "react";
import type { ExtrasData } from "@/components/bookings/BookingEditForm";
import { EMPTY_EXTRAS } from "@/components/bookings/BookingEditForm";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import BackLink from "@/components/staff/BackLink";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { findFlaggedClient, type FlaggedClient } from "@/lib/customers/flagMatch";
import { findBlockOverlap, type BlockOverlap } from "@/lib/booking/vehicleBlockOverlap";
import BlockOverlapWarning from "@/components/staff/BlockOverlapWarning";
import { findOrCreateCustomer } from "@/lib/customers/findOrCreateCustomer";
import { joinName } from "@/lib/customers/names";
import { cleanPhone } from "@/lib/customers/whatsapp";
import AddressFields, { withDefaultCountry } from "@/components/address/AddressFields";
import CheckDates from "@/components/staff/booking/CheckDates";
import { EMPTY_ADDRESS, addressComplete, type AddressParts } from "@/lib/address/lookup";

interface Vehicle {
  id: string;
  name: string;
  registration_plate: string;
  status: string;
  home_location_id?: string | null; // 194: null = at every site
}

/** Format a local date + a "HH:MM[:SS]" time string into a datetime-local value. */
function toDatetimeLocal(date: Date, timeStr: string): string {
  const [hh, mm] = timeStr.split(":");
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T${hh.padStart(2, "0")}:${(mm ?? "00").padStart(2, "0")}`;
}

/** Normalize a raw status value to one that satisfies `bookings_status_check`. */
function normalizeStatus(raw: string): "draft" | "confirmed" | "blocked" | "on_rent" | "completed" | "cancelled" {
  const trimmed = raw.trim();
  // Guard against the legacy label value "pending" leaking through
  if (trimmed === "pending") return "draft";
  if (["draft", "confirmed", "blocked", "on_rent", "completed", "cancelled"].includes(trimmed)) {
    return trimmed as "draft" | "confirmed" | "blocked" | "on_rent" | "completed" | "cancelled";
  }
  return "confirmed";
}

export default function NewBookingPage() {
  const t = useTranslations("staff.bookings.new");

  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const searchParams = useSearchParams();
  const supabase = createClient();

  const [isAdmin, setIsAdmin] = useState(false);
  const [permissionCheckComplete, setPermissionCheckComplete] = useState(false);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  // Locations (194/195): with 2+ active sites, staff pick where the trip starts and ends; a one-way
  // pair's price is saved on the booking and added to its total (lib/finance/bookingTotal.ts).
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const [siteFees, setSiteFees] = useState<{ from_location_id: string; to_location_id: string; fee: number }[]>([]);
  const [pickupSite, setPickupSite] = useState("");
  const [returnSite, setReturnSite] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [formData, setFormData] = useState({
    pickup_at: "",
    return_at: "",
    vehicle_id: searchParams.get('vehicleId') ?? "",
    customer_name: "", // first name (216: first name + surname)
    customer_last_name: "",
    customer_phone: "",
    customer_whatsapp: false, // 216: same tick as the widget
    customer_email: "",
    notes: "",
    status: "confirmed",
    agreed_price: "", // migration 157: optional price agreed with the guest
  });
  const [extras, setExtras] = useState<ExtrasData>(EMPTY_EXTRAS);
  // Guest address (218): optional here; same search as the widget. Saved to the renter details and the client.
  const [address, setAddress] = useState<AddressParts>(EMPTY_ADDRESS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [conflictWarning, setConflictWarning] = useState("");
  // Closed / blocked period of the van on these dates: a warning; saving needs "Book anyway".
  const [blockOverlap, setBlockOverlap] = useState<BlockOverlap | null>(null);
  // 237: a guest's request waiting on these dates (only a warning: staff may still book).
  const [requestHold, setRequestHold] = useState<string | null>(null);
  const [bookAnyway, setBookAnyway] = useState(false);
  // Kevin #7 (migration 145): clients a manager flagged "don't rent / don't contact".
  const [flaggedClients, setFlaggedClients] = useState<FlaggedClient[]>([]);
  // Friends & family (179): their booking is a free stay; the manager chooses whether to ask for the deposit.
  const [familyClients, setFamilyClients] = useState<FlaggedClient[]>([]);
  const [askDeposit, setAskDeposit] = useState(false);
  // Usability PR 5: vans already booked on the chosen dates are not offered (the chosen van stays).
  const [busyVans, setBusyVans] = useState<Set<string>>(new Set());
  const [times, setTimes] = useState<{ pickup: string; dropoff: string } | null>(null);

  useEffect(() => {
    checkAdminAccess();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (permissionCheckComplete && isAdmin) {
      fetchVehicles();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permissionCheckComplete, isAdmin]);

  useEffect(() => {
    if (!companyId) return;
    const applyDefaults = async () => {
      const { data } = await supabase
        .from("company_settings")
        .select("pickup_time, dropoff_time")
        .eq("id", companyId)
        .maybeSingle();
      const dateParam = searchParams.get('date')
      const toParam = searchParams.get('to') // usability PR 5: "Check dates" hands over both dates
      // Dates handed over in the link are kept even when the times can't be read (fallback 12:00).
      if (!data && !dateParam) return;
      const asDate = (v: string) => { const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d) }
      const baseDate = dateParam ? asDate(dateParam) : new Date()
      const returnDate = toParam && dateParam && toParam > dateParam ? asDate(toParam) : baseDate
      if (data?.pickup_time) setTimes({ pickup: data.pickup_time, dropoff: data.dropoff_time ?? data.pickup_time });
      const pickupTime = data?.pickup_time || (dateParam ? "12:00" : "");
      const dropoffTime = data?.dropoff_time || (dateParam ? "12:00" : "");
      setFormData((prev) => ({
        ...prev,
        pickup_at: prev.pickup_at || (pickupTime ? toDatetimeLocal(baseDate, pickupTime) : ""),
        return_at: prev.return_at || (dropoffTime ? toDatetimeLocal(returnDate, dropoffTime) : ""),
      }));
    };
    applyDefaults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return;
    supabase
      .from("customers")
      .select("email, phone, do_not_contact_reason")
      .eq("company_id", companyId)
      .not("do_not_contact_at", "is", null)
      .then(({ data }) => setFlaggedClients((data ?? []) as FlaggedClient[]));
    supabase
      .from("customers")
      .select("email, phone, do_not_contact_reason")
      .eq("company_id", companyId)
      .not("friends_family_at", "is", null)
      .then(({ data }) => setFamilyClients((data ?? []) as FlaggedClient[]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  useEffect(() => {
    if (!companyId) return;
    let alive = true;
    Promise.all([
      supabase.from("company_locations").select("id, name").eq("company_id", companyId).eq("active", true).order("sort_order").order("name"),
      supabase.from("company_location_fees").select("from_location_id, to_location_id, fee").eq("company_id", companyId),
      supabase.from("company_settings").select("booking_currency").eq("id", companyId).maybeSingle(),
    ]).then(([{ data: s }, { data: f }, { data: cs }]) => {
      if (!alive) return;
      setSites((s ?? []) as { id: string; name: string }[]);
      setSiteFees(((f ?? []) as { from_location_id: string; to_location_id: string; fee: number }[]).map((x) => ({ ...x, fee: Number(x.fee) })));
      setCurrency((cs as { booking_currency?: string | null } | null)?.booking_currency || "EUR");
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  const sitesOn = sites.length >= 2;
  const returnChoices = pickupSite
    ? sites.filter((l) => l.id === pickupSite || siteFees.some((p) => p.from_location_id === pickupSite && p.to_location_id === l.id))
    : [];
  const pairFee = pickupSite && returnSite && pickupSite !== returnSite
    ? siteFees.find((p) => p.from_location_id === pickupSite && p.to_location_id === returnSite)?.fee ?? null
    : null;
  const shownVehicles = (sitesOn && pickupSite
    ? vehicles.filter((v) => !v.home_location_id || v.home_location_id === pickupSite)
    : vehicles);
  const freeVehicles = shownVehicles.filter((v) => !busyVans.has(v.id));
  const bookedVehicles = shownVehicles.filter((v) => busyVans.has(v.id));
  const pickFromCheck = (vehicleId: string, from: string, to: string) => {
    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = to.split("-").map(Number);
    setFormData((prev) => ({
      ...prev,
      vehicle_id: vehicleId,
      pickup_at: toDatetimeLocal(new Date(fy, fm - 1, fd), times?.pickup ?? (prev.pickup_at.slice(11, 16) || "12:00")),
      return_at: toDatetimeLocal(new Date(ty, tm - 1, td), times?.dropoff ?? (prev.return_at.slice(11, 16) || "10:00")),
    }));
  };
  const moneyText = (n: number) => {
    try { return new Intl.NumberFormat(locale, { style: "currency", currency }).format(n); } catch { return `${n} ${currency}`; }
  };
  const choosePickupSite = (id: string) => {
    setPickupSite(id);
    setReturnSite(id); // a round trip unless staff pick another return site
    // A van based at another site is not offered here.
    setFormData((prev) => {
      const v = vehicles.find((x) => x.id === prev.vehicle_id);
      return v && id && v.home_location_id && v.home_location_id !== id ? { ...prev, vehicle_id: "" } : prev;
    });
  };

  const checkAdminAccess = async () => {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.push(`/${locale}/staff`);
        return;
      }

      const { data: profile } = await supabase
        .from("staff_profiles")
        .select("company_id, role, can_manage")
        .eq("auth_user_id", user.id)
        .maybeSingle();

      const hasAdminAccess =
        profile?.role === "admin" || profile?.can_manage === true;

      if (!hasAdminAccess) {
        router.push(`/${locale}/staff`);
        return;
      }

      setIsAdmin(true);
      setCompanyId(profile.company_id);
      setPermissionCheckComplete(true);
    } catch (err) {
      console.error("Permission check error:", err);
      router.push(`/${locale}/staff`);
    }
  };

  const fetchVehicles = async () => {
    try {
      const { data, error } = await supabase
        .from("vehicles")
        .select("*")
        .eq("lifecycle_status", "active")
        .order("name", { ascending: true });

      if (error) throw error;
      setVehicles(data || []);
    } catch (err: any) {
      console.error("Failed to fetch vehicles:", err);
    }
  };

  const generateBookingNumber = () => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `BK-${year}${month}${day}-${randomPart}`;
  };

  // Only the newest check may change the form: an older, slower answer (e.g. for the default
  // dates the form starts with) must not clear the warning for the dates typed since.
  const availabilitySeq = useRef(0);
  const checkVehicleAvailability = async () => {
    const seq = ++availabilitySeq.current;
    const latest = () => seq === availabilitySeq.current;
    if (!formData.vehicle_id || !formData.pickup_at || !formData.return_at) {
      setConflictWarning("");
      return true;
    }

    try {
      const { data, error } = await supabase
        .from("bookings")
        .select("id, booking_number, pickup_at, return_at")
        .eq("vehicle_id", formData.vehicle_id)
        .in("status", ["draft", "confirmed", "blocked", "on_rent"]);

      if (error) throw error;

      const newPickup = new Date(formData.pickup_at);
      const newReturn = new Date(formData.return_at);

      const isSameCalendarDay = (a: Date, b: Date) =>
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();

      const conflictBooking = data?.find((booking) => {
        const existingPickup = new Date(booking.pickup_at);
        const existingReturn = new Date(booking.return_at);
        return newPickup < existingReturn && newReturn > existingPickup;
      });

      if (conflictBooking) {
        const er = new Date(conflictBooking.return_at);
        if (isSameCalendarDay(er, newPickup) && newPickup < er) {
          // Auto-snap: force pickup_at to the exact return time of the preceding booking
          const pad = (n: number) => String(n).padStart(2, "0");
          const snapped = `${er.getFullYear()}-${pad(er.getMonth() + 1)}-${pad(er.getDate())}T${pad(er.getHours())}:${pad(er.getMinutes())}`;
          if (latest()) {
            setFormData((prev) => ({ ...prev, pickup_at: snapped }));
            setConflictWarning("");
          }
          return true;
        }
        if (latest()) setConflictWarning(
          t("conflictWarning", { bookingNumber: conflictBooking.booking_number })
        );
        return false;
      }

      if (latest()) setConflictWarning("");
      return true;
    } catch (err: any) {
      console.error("Error checking availability:", err);
      return true;
    }
  };

  useEffect(() => {
    let stale = false;
    const from = new Date(formData.pickup_at);
    const to = new Date(formData.return_at);
    if (!companyId || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) { setBusyVans(new Set()); return; }
    supabase.from("bookings").select("vehicle_id").eq("company_id", companyId)
      .in("status", ["draft", "confirmed", "blocked", "on_rent"]).not("vehicle_id", "is", null)
      .lt("pickup_at", to.toISOString()).gt("return_at", from.toISOString())
      .then(({ data }) => { if (!stale) setBusyVans(new Set((data ?? []).map((b) => (b as { vehicle_id: string }).vehicle_id))); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, formData.pickup_at, formData.return_at]);

  useEffect(() => {
    if (formData.vehicle_id && formData.pickup_at && formData.return_at) {
      checkVehicleAvailability();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.vehicle_id, formData.pickup_at, formData.return_at]);

  useEffect(() => {
    let stale = false;
    const run = async () => {
      const b = companyId && formData.vehicle_id && formData.pickup_at && formData.return_at
        ? await findBlockOverlap(supabase, companyId, formData.vehicle_id, formData.pickup_at, formData.return_at)
        : null;
      if (stale) return;
      setBlockOverlap(b);
      setBookAnyway(false);
    };
    void run();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, formData.vehicle_id, formData.pickup_at, formData.return_at]);

  useEffect(() => {
    let stale = false;
    const run = async () => {
      const from = formData.pickup_at.slice(0, 10);
      const to = formData.return_at.slice(0, 10);
      let name: string | null = null;
      if (companyId && formData.vehicle_id && from && to && to > from) {
        const { data } = await supabase.from("booking_requests").select("guest_name")
          .eq("company_id", companyId).eq("vehicle_id", formData.vehicle_id).eq("status", "pending")
          .gt("expires_at", new Date().toISOString()).lt("pickup_date", to).gt("return_date", from).limit(1);
        name = data?.[0] ? ((data[0] as { guest_name: string | null }).guest_name || "?") : null;
      }
      if (!stale) setRequestHold(name);
    };
    void run();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, formData.vehicle_id, formData.pickup_at, formData.return_at]);

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >
  ) => {
    const { name, value } = e.target;
    setFormData({
      ...formData,
      [name]: value,
    });
  };

  // Audit 2026-12-27: a double tap must not create two bookings (the button only disables after
  // the availability check). One submit at a time.
  const submittingRef = useRef(false);
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    try { await submitBooking(e); } finally { submittingRef.current = false; }
  };
  const submitBooking = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    if (!isAdmin) {
      setError(t("errors.notAdmin"));
      return;
    }

    if (!companyId) {
      setError(t("errors.noCompany"));
      return;
    }

    // Normalize status before any logic or DB write
    const normalizedStatus = normalizeStatus(formData.status);
    const isBlocked = normalizedStatus === "blocked";

    const fullName = joinName(formData.customer_name, formData.customer_last_name);
    if (!isBlocked && !fullName) {
      setError(t("errors.customerNameRequired"));
      return;
    }
    // 216: like the widget, a guest booking needs the surname and a phone with its country code.
    if (!isBlocked && !formData.customer_last_name.trim()) {
      setError(t("errors.customerLastNameRequired"));
      return;
    }

    if (!isBlocked && !formData.customer_phone.trim()) {
      setError(t("errors.customerPhoneRequired"));
      return;
    }
    const phoneClean = cleanPhone(formData.customer_phone);
    if (!isBlocked && !phoneClean) {
      setError(t("errors.phoneCountryCode"));
      return;
    }
    const phoneToSave = phoneClean ?? formData.customer_phone.trim();

    if (!formData.pickup_at || !formData.return_at) {
      setError(t("errors.datesRequired"));
      return;
    }

    if (new Date(formData.return_at) <= new Date(formData.pickup_at)) {
      setError(t("errors.returnAfterPickup"));
      return;
    }

    const agreedRaw = formData.agreed_price.trim().replace(",", ".");
    const agreedPrice = agreedRaw === "" ? null : Number(agreedRaw);
    if (agreedPrice !== null && !(Number.isFinite(agreedPrice) && agreedPrice >= 0 && agreedPrice <= 99999999)) {
      setError(t("errors.agreedPriceInvalid"));
      return;
    }

    if (formData.vehicle_id) {
      const isAvailable = await checkVehicleAvailability();
      if (!isAvailable) {
        setError(t("errors.vehicleUnavailable"));
        return;
      }
    }

    setLoading(true);

    try {
      const bookingNumber = generateBookingNumber();
      // Link the guest's client record (found by e-mail or name + phone, else created).
      const customerId = await findOrCreateCustomer(supabase, companyId, fullName, phoneToSave, formData.customer_email,
        { first: formData.customer_name, last: formData.customer_last_name });

      const { data, error: insertError } = await supabase
        .from("bookings")
        .insert([
          {
            company_id: companyId,
            booking_number: bookingNumber,
            status: normalizedStatus,
            // The fields hold local time; without a zone the database would read them as UTC.
            pickup_at: new Date(formData.pickup_at).toISOString(),
            return_at: new Date(formData.return_at).toISOString(),
            vehicle_id: formData.vehicle_id || null,
            customer_name: fullName || null,
            customer_phone: phoneToSave || null,
            customer_email: formData.customer_email.trim() || null,
            notes: formData.notes.trim() || null,
            staff_metadata: isBlocked ? { extras } : { extras, whatsapp_optin: formData.customer_whatsapp },
            customer_id: customerId,
            agreed_price: agreedPrice === null ? null : Math.round(agreedPrice * 100) / 100,
            ...(sitesOn && pickupSite ? {
              pickup_location_id: pickupSite,
              return_location_id: returnSite || pickupSite,
              one_way_fee: pairFee != null && pairFee > 0 ? pairFee : null,
            } : {}),
            // Free stay (179): the database makes it one for a friends & family client.
            ...(familyMatch ? { free_stay_deposit: askDeposit } : {}),
          },
        ])
        .select("id")
        .maybeSingle();

      if (insertError) {
        const e: any = insertError;
        // Migration 134: the database refuses a booking that overlaps another on this vehicle.
        if (e?.code === "23P01" || String(e?.message ?? "").includes("booking_overlap")) {
          const num = /\(booking ([^)]+)\)/.exec(String(e?.message ?? ""))?.[1] ?? "?";
          setError(t("conflictWarning", { bookingNumber: num }));
          setLoading(false);
          return;
        }
        const msg =
          e?.message ||
          e?.error ||
          e?.code ||
          e?.details ||
          e?.hint ||
          (e && typeof e === "object" ? JSON.stringify(e) : String(e)) ||
          t("errors.createFailed");
        console.error("Create booking error:", e, "stringified:", JSON.stringify(e));
        setError(msg);
        setLoading(false);
        return;
      }

      // Guest address (218): the booking's renter details, and the client when it has no address yet.
      // A failure is logged, never fatal (the booking exists).
      if (data?.id && !isBlocked && addressComplete(address)) {
        const a = withDefaultCountry(address, phoneToSave, locale);
        const parts = { street: a.street.trim(), postal_code: a.postal_code.trim() || null, city: a.city.trim(), country: a.country.trim() || null };
        const { error: rErr } = await supabase.from("booking_renters").upsert({
          booking_id: data.id, company_id: companyId, renter_type: "individual", full_name: fullName || null,
          phone: phoneToSave || null, email: formData.customer_email.trim().toLowerCase() || null, ...parts,
        }, { onConflict: "booking_id", ignoreDuplicates: true });
        if (rErr) console.error("renter address failed", rErr);
        if (customerId) {
          const { error: cErr } = await supabase.from("customers").update(parts)
            .eq("id", customerId).eq("company_id", companyId).is("street", null).is("city", null);
          if (cErr) console.error("client address failed", cErr);
        }
      }

      if (data?.id) {
        const res = await fetch('/api/staff/admin/provision-booking-checklists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: data.id }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          console.error('provision checklists failed:', res.status, res.statusText, text);
        }
      }

      router.push(`/${locale}/staff/bookings`);
      router.refresh();
    } catch (err: any) {
      const e: any = err;
      const msg =
        e?.message ||
        e?.error_description ||
        e?.error ||
        e?.code ||
        e?.details ||
        e?.hint ||
        (e && typeof e === "object" ? JSON.stringify(e) : String(e)) ||
        t("errors.createFailed");
      console.error("Create booking error:", e, "stringified:", JSON.stringify(e));
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  if (!permissionCheckComplete) {
    return (
      <PageContainer maxWidth="1400px">
        <div
          className="surface page-surface"
          style={{ textAlign: "center" }}
        >
          <p style={{ color: "rgb(var(--muted))" }}>
            {t("checkingPermissions")}
          </p>
        </div>
      </PageContainer>
    );
  }

  // Derive isBlocked for rendering from the normalized status so the UI
  // always reflects what will actually be sent to the database.
  const isBlocked = normalizeStatus(formData.status) === "blocked";
  const flaggedMatch = findFlaggedClient(flaggedClients, formData.customer_email, formData.customer_phone);
  const familyMatch = !!findFlaggedClient(familyClients, formData.customer_email, formData.customer_phone);

  return (
    <PageContainer maxWidth="1400px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <div>
          <BackLink href={`/${locale}/staff/bookings`}>{t("backToBookings")}</BackLink>
        </div>
        <div className="surface page-surface">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
          <div>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))" }}>
              {t("title")}
            </h1>
            <p style={{ marginTop: "var(--space-2)", color: "rgb(var(--muted))" }}>
              {t("subtitle")}
            </p>
          </div>

          {companyId && <CheckDates companyId={companyId} locale={locale} onPick={pickFromCheck} />}

          <form
            onSubmit={handleSubmit}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-6)",
            }}
          >
            <div>
              <h2 style={{ fontSize: "18px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.bookingDetails")}
              </h2>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(250px, 100%), 1fr))",
                  gap: "var(--space-4)",
                }}
              >
                <div>
                  <label htmlFor="pickup_at" className="label">
                    {t("fields.pickupAt")}
                  </label>
                  <input
                    id="pickup_at"
                    name="pickup_at"
                    type="datetime-local"
                    className="input"
                    value={formData.pickup_at} data-date-range="booking-new" data-date-marks="vans-free"
                    onChange={handleChange}
                    required
                    style={{ width: "100%" }}
                  />
                </div>

                <div>
                  <label htmlFor="return_at" className="label">
                    {t("fields.returnAt")}
                  </label>
                  <input
                    id="return_at"
                    name="return_at"
                    type="datetime-local"
                    className="input"
                    value={formData.return_at} data-date-range="booking-new" data-date-marks="vans-free"
                    onChange={handleChange}
                    required
                    style={{ width: "100%" }}
                  />
                </div>

                {sitesOn && (
                  <div data-testid="booking-new-sites" data-fee={pairFee ?? ""} style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: "var(--space-4)" }}>
                    <div>
                      <label htmlFor="pickup_site" className="label">{t("sites.pickup")}</label>
                      <select id="pickup_site" className="input" data-testid="booking-new-site-pickup" value={pickupSite}
                        onChange={(e) => choosePickupSite(e.target.value)} style={{ width: "100%" }}>
                        <option value="">{t("sites.none")}</option>
                        {sites.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="return_site" className="label">{t("sites.return")}</label>
                      <select id="return_site" className="input" data-testid="booking-new-site-return" value={returnSite}
                        disabled={!pickupSite} onChange={(e) => setReturnSite(e.target.value)} style={{ width: "100%" }}>
                        {!pickupSite && <option value="">{t("sites.none")}</option>}
                        {returnChoices.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                    </div>
                    {pairFee != null && pairFee > 0 && (
                      <p className="helper-text" data-testid="booking-new-sites-fee" style={{ gridColumn: "1 / -1", margin: 0 }}>
                        {formData.agreed_price.trim()
                          ? t("sites.feeWithAgreed", { fee: moneyText(pairFee) })
                          : t("sites.fee", { fee: moneyText(pairFee) })}
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label htmlFor="vehicle_id" className="label">
                    {t("fields.vehicleOptional")}
                  </label>
                  <select
                    id="vehicle_id"
                    name="vehicle_id"
                    className="input"
                    value={formData.vehicle_id}
                    onChange={handleChange}
                    style={{ width: "100%" }}
                  >
                    <option value="">{t("vehicle.unassigned")}</option>
                    {freeVehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>
                        {vehicle.name}{vehicle.registration_plate ? ` (${vehicle.registration_plate})` : ''}
                      </option>
                    ))}
                    {/* Usability PR 5: free vans first; vans already booked on these dates sit apart (the clash check still stops a double booking). */}
                    {bookedVehicles.length > 0 && (
                      <optgroup label={t("vehicle.bookedGroup")} data-testid="booking-new-booked-vans">
                        {bookedVehicles.map((vehicle) => (
                          <option key={vehicle.id} value={vehicle.id}>
                            {vehicle.name}{vehicle.registration_plate ? ` (${vehicle.registration_plate})` : ''}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <p className="helper-text">{t("vehicle.helper")}</p>
                </div>

                {/* Usability PR 5: no Status field; a new booking is confirmed, or blocks dates with no guest. */}
                <div>
                  <label style={{ display: "flex", gap: "var(--space-2)", alignItems: "center", marginTop: "var(--space-6)", cursor: "pointer" }}>
                    <input type="checkbox" data-testid="booking-new-block" checked={formData.status === "blocked"}
                      onChange={(e) => setFormData((prev) => ({ ...prev, status: e.target.checked ? "blocked" : "confirmed" }))} />
                    {t("blockDates")}
                  </label>
                  <p className="helper-text">{t("blockDatesHelper")}</p>
                </div>
              </div>
            </div>

            <div>
              <h2 style={{ fontSize: "18px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.customerDetails")}
              </h2>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(250px, 100%), 1fr))",
                  gap: "var(--space-4)",
                }}
              >
                <div>
                  {/* 216: first name + surname (the booking keeps the full name). */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "var(--space-2)" }}>
                    <div style={{ minWidth: 0 }}>
                      <label htmlFor="customer_name" className="label">
                        {t("fields.firstName")}{" "}
                        {!isBlocked && <span style={{ color: "rgb(var(--error))" }}>*</span>}
                      </label>
                      <input
                        id="customer_name"
                        name="customer_name"
                        type="text"
                        className="input"
                        value={formData.customer_name}
                        onChange={handleChange}
                        required={!isBlocked}
                        autoComplete="off"
                        maxLength={200}
                        style={{ width: "100%" }}
                      />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label htmlFor="customer_last_name" className="label">
                        {t("fields.lastName")}{" "}
                        {!isBlocked && <span style={{ color: "rgb(var(--error))" }}>*</span>}
                      </label>
                      <input
                        id="customer_last_name"
                        name="customer_last_name"
                        type="text"
                        className="input"
                        value={formData.customer_last_name}
                        onChange={handleChange}
                        required={!isBlocked}
                        autoComplete="off"
                        maxLength={200}
                        style={{ width: "100%" }}
                      />
                    </div>
                  </div>
                  {isBlocked && <p className="helper-text">{t("blockedOptionalHelper")}</p>}
                </div>

                <div>
                  <label htmlFor="customer_phone" className="label">
                    {t("fields.customerPhone")}{" "}
                    {!isBlocked && <span style={{ color: "rgb(var(--error))" }}>*</span>}
                  </label>
                  <input
                    id="customer_phone"
                    name="customer_phone"
                    type="tel"
                    className="input"
                    placeholder={t("placeholders.phone")}
                    value={formData.customer_phone}
                    onChange={handleChange}
                    required={!isBlocked}
                    aria-describedby="customer_phone_help"
                    aria-invalid={!isBlocked && !!formData.customer_phone.trim() && !cleanPhone(formData.customer_phone)}
                    style={{ width: "100%" }}
                  />
                  {isBlocked
                    ? <p className="helper-text">{t("blockedOptionalHelper")}</p>
                    : (
                      <>
                        <p id="customer_phone_help" className="helper-text" data-testid="new-booking-phone-help">{t("fields.phoneHelp")}</p>
                        <label style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: "var(--space-2)", cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            data-testid="new-booking-whatsapp"
                            checked={formData.customer_whatsapp}
                            onChange={(e) => setFormData({ ...formData, customer_whatsapp: e.target.checked })}
                          />
                          <span>{t("fields.whatsapp")}</span>
                        </label>
                      </>
                    )}
                </div>

                <div>
                  <label htmlFor="customer_email" className="label">
                    {t("fields.emailOptional")}
                  </label>
                  <input
                    id="customer_email"
                    name="customer_email"
                    type="email"
                    className="input"
                    placeholder={t("placeholders.email")}
                    value={formData.customer_email}
                    onChange={handleChange}
                    style={{ width: "100%" }}
                  />
                </div>
              </div>
              {!isBlocked && (
                <div style={{ marginTop: "var(--space-4)" }}>
                  <AddressFields value={address} onChange={setAddress} phone={formData.customer_phone} optional testIdPrefix="new-booking-address"
                    inputClassName="input" labelClassName="label" helpStyle={{ color: "rgb(var(--text-secondary))" }} />
                </div>
              )}
              {flaggedMatch && (
                <p data-testid="new-booking-dnc-warning" role="alert"
                  style={{ margin: "var(--space-3) 0 0", padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--danger) / 0.4)", background: "rgb(var(--danger) / 0.08)", fontSize: "14px" }}>
                  <strong style={{ color: "rgb(var(--danger))" }}>{t("dncWarning")}</strong>
                  {flaggedMatch.do_not_contact_reason && <span style={{ display: "block", marginTop: 2, whiteSpace: "pre-wrap" }}>{flaggedMatch.do_not_contact_reason}</span>}
                </p>
              )}
              {familyMatch && (
                <div data-testid="new-booking-family" role="note"
                  style={{ margin: "var(--space-3) 0 0", padding: "var(--space-2) var(--space-3)", borderRadius: "var(--radius)", border: "1px solid rgb(var(--accent) / 0.4)", background: "rgb(var(--accent) / 0.08)", fontSize: "14px", display: "flex", flexDirection: "column", gap: 6 }}>
                  <strong style={{ color: "rgb(var(--accent))" }}>{t("familyNote")}</strong>
                  <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input type="checkbox" data-testid="new-booking-deposit" checked={askDeposit} onChange={(e) => setAskDeposit(e.target.checked)} style={{ width: 18, height: 18 }} />
                    {t("askDeposit")}
                  </label>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="agreed_price" className="label">
                {t("fields.agreedPriceOptional")}
              </label>
              <input
                id="agreed_price"
                name="agreed_price"
                className="input"
                inputMode="decimal"
                data-testid="booking-new-agreed-price"
                value={formData.agreed_price}
                onChange={handleChange}
                style={{ maxWidth: 200 }}
              />
              <p className="helper-text" style={{ margin: "var(--space-1) 0 0" }}>{t("fields.agreedPriceHelp")}</p>
            </div>

            <div>
              <label htmlFor="notes" className="label">
                {t("fields.notesOptional")}
              </label>
              <textarea
                id="notes"
                name="notes"
                className="input"
                placeholder={t("placeholders.notes")}
                value={formData.notes}
                onChange={handleChange}
                rows={4}
                style={{
                  width: "100%",
                  resize: "vertical",
                  fontFamily: "inherit",
                }}
              />
            </div>

            {/* ── Extras ─────────────────────────────────────────────────── */}
            <div>
              <h2 style={{ fontSize: "18px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.extras")}
              </h2>
              <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))",
                gap: "var(--space-3)",
              }}>
                {(
                  [
                    { key: "coffee_machine",             labelKey: "fields.extras.coffeeMachine" },
                    { key: "paddleboard",                labelKey: "fields.extras.paddleboard" },
                    { key: "electric_grill",             labelKey: "fields.extras.electricGrill" },
                    { key: "electric_paddle_board_pump", labelKey: "fields.extras.electricPaddleBoardPump" },
                  ] as { key: keyof ExtrasData; labelKey: string }[]
                ).map(({ key, labelKey }) => (
                  <label
                    key={key}
                    style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", cursor: "pointer" }}
                  >
                    <input
                      type="checkbox"
                      checked={extras[key]}
                      onChange={(e) => setExtras(prev => ({ ...prev, [key]: e.target.checked }))}
                    />
                    <span style={{ fontSize: "14px", color: "rgb(var(--text))" }}>{t(labelKey)}</span>
                  </label>
                ))}
              </div>
            </div>

            {blockOverlap && !conflictWarning && (
              <BlockOverlapWarning block={blockOverlap} accepted={bookAnyway} onAccept={setBookAnyway} />
            )}

            {requestHold && !conflictWarning && (
              <div role="status" data-testid="booking-new-request-hold"
                style={{ padding: "var(--space-3) var(--space-4)", background: "rgb(var(--warning) / 0.1)", border: "1px solid rgb(var(--warning) / 0.3)", borderRadius: "var(--radius)", color: "rgb(var(--warning))", fontSize: "14px" }}>
                {t("requestHoldWarning", { name: requestHold })}
              </div>
            )}

            {conflictWarning && (
              <div
                style={{
                  padding: "var(--space-3) var(--space-4)",
                  background: "rgb(var(--warning) / 0.1)",
                  border: "1px solid rgb(var(--warning) / 0.3)",
                  borderRadius: "var(--radius)",
                  color: "rgb(var(--warning))",
                  fontSize: "14px",
                }}
              >
                {conflictWarning}
              </div>
            )}

            {error && (
              <div
                style={{
                  padding: "var(--space-3) var(--space-4)",
                  background: "rgb(var(--error) / 0.1)",
                  border: "1px solid rgb(var(--error) / 0.3)",
                  borderRadius: "var(--radius)",
                  color: "rgb(var(--error))",
                  fontSize: "14px",
                }}
              >
                {error}
              </div>
            )}

            <div
              style={{
                display: "flex",
                gap: "var(--space-3)",
                paddingTop: "var(--space-2)",
              }}
            >
              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading || !!conflictWarning || (!!blockOverlap && !bookAnyway)}
                data-testid="booking-new-submit"
                style={{
                  flex: 1,
                  opacity: loading || conflictWarning || (blockOverlap && !bookAnyway) ? 0.6 : 1,
                  cursor: loading || conflictWarning || (blockOverlap && !bookAnyway) ? "not-allowed" : "pointer",
                }}
              >
                {loading ? t("creating") : t("create")}
              </button>
              <Link
                href={`/${locale}/staff/bookings`}
                className="btn btn-secondary"
                style={{ flex: 1 }}
              >
                {t("cancel")}
              </Link>
            </div>
          </form>
        </div>
        </div>
      </div>
    </PageContainer>
  );
}