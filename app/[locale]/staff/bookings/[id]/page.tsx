"use client";

import React, { useState, useEffect, useRef, FormEvent, ChangeEvent } from "react";
import { appNow } from '@/lib/time/appNow'
import { useConfirm } from "@/components/ui/useConfirm";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import BackLink from "@/components/staff/BackLink";
import QRCode from "qrcode";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { getEffectiveUser } from "@/lib/supabase/getEffectiveUser";
import { getStaffProfileShared } from "@/lib/supabase/staffMe";
import { DRIVER_RULE_COLUMNS } from "@/lib/booking/driverEligibility";
import { getStatusChipStyle } from "@/lib/statusChip";
import { BookingChecklistsSection, ChecklistInstance } from "@/components/bookings/BookingChecklistsSection";
import BookingJobClaims from '@/components/staff/jobs/BookingJobClaims'
import { BookingSummaryCard } from "@/components/bookings/BookingSummaryCard";
import type { BookingFormData } from "@/components/bookings/BookingEditForm";
import { locales, type Locale } from "@/i18n";
import { isHandoverStage } from "@/lib/checklists/handoverStage";
import BookingRenterDetails from "@/components/staff/BookingRenterDetails";
import BookingDriversHint from '@/components/staff/BookingDriversHint';
import ContractCard from "@/components/staff/contracts/ContractCard";
import BookingExtrasCard from "@/components/staff/BookingExtrasCard";
import BookingAgreedPriceCard from "@/components/staff/BookingAgreedPriceCard";
import PaymentsBox from "@/components/staff/booking/PaymentsBox";
import BookingSteps, { type BookingStage, type NextStep } from "@/components/staff/booking/BookingSteps";
import BookingMoreMenu from "@/components/staff/booking/BookingMoreMenu";
import BookingStickyHeader from "@/components/staff/booking/BookingStickyHeader";
import CancellationFee from "@/components/staff/booking/CancellationFee";
import BookingSites from "@/components/staff/booking/BookingSites";
import FreeStayCard from "@/components/staff/booking/FreeStayCard";
import BookingSourceNote from "@/components/staff/BookingSourceNote";
import AddonRequestsList from "@/components/staff/AddonRequestsList";
import BookingArrivalCard from "@/components/staff/BookingArrivalCard";
import BookingSlotNote from "@/components/staff/BookingSlotNote";
import GuestReportsPanel from "@/components/staff/GuestReportsPanel";
import GuestTripPhotos from "@/components/staff/GuestTripPhotos";
import { isPayInFull, daysBetween, payInFullDays } from "@/lib/booking/payInFull";
import { whatsappLink } from "@/lib/customers/whatsapp";
import { termsFrom } from "@/lib/payments/terms";
import { balanceAutoState, balanceSendDay, type BalanceAutoState } from "@/lib/payments/balanceTask";
import WhatsAppLink from "@/components/WhatsAppLink";
import { findBlockOverlap, type BlockOverlap } from "@/lib/booking/vehicleBlockOverlap";
import BlockOverlapWarning from "@/components/staff/BlockOverlapWarning";
import { hint } from '@/lib/ui/hint'

type BookingStatus = 'draft' | 'confirmed' | 'blocked' | 'on_rent' | 'completed' | 'cancelled';
type VehicleStatus = 'ready' | 'preparing' | 'on_rent';

interface Vehicle {
  id: string;
  name: string;
  registration_plate: string;
  status: VehicleStatus | null;
  lifecycle_status?: string | null;
  seats?: number | null;
  home_location_id?: string | null; // Speed (Kevin 2026-12-25): handed to the sites / renter / driver cards
  max_weight_kg?: number | null;
}

// Staff-owned overrides — separate from source_metadata (import-owned).
// Only keys with non-null values are persisted to the DB.
interface StaffMeta {
  pets: boolean | null;
  guest_count: number | null;
  airport_transfer: boolean | null;
  extra_driver: boolean | null;
  whatsapp_optin: boolean | null;
  marketing_optin: boolean | null;
  // ops fields
  payment_plan: 'split' | 'full' | 'custom' | null;
  invoice_reminder_dismissed_at: string | null;
}

const EMPTY_STAFF_META: StaffMeta = {
  pets: null,
  guest_count: null,
  airport_transfer: null,
  extra_driver: null,
  whatsapp_optin: null,
  marketing_optin: null,
  payment_plan: null,
  invoice_reminder_dismissed_at: null,
};

// Config for the visible boolean trip-detail fields (marketing_optin kept in StaffMeta
// for data round-trip safety but not exposed in the UI).
const BOOL_META_FIELDS: { key: keyof Omit<StaffMeta, 'guest_count'>; labelKey: string }[] = [
  { key: 'extra_driver',     labelKey: 'field.extraDriver' },
  { key: 'pets',             labelKey: 'field.pets' },
  { key: 'airport_transfer', labelKey: 'field.airportTransfer' },
  { key: 'whatsapp_optin',   labelKey: 'field.whatsappOptin' },
];

interface Booking {
  id: string;
  booking_number: string;
  status: BookingStatus;
  pickup_at: string;
  return_at: string;
  vehicle_id: string | null;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  notes: string | null;
  company_id: string;
  source_type: string | null;
  source_metadata: Record<string, unknown> | null;
  staff_metadata: Record<string, unknown> | null;
  internal_notes: string | null;
  balance_invoice_sent: boolean | null;
  prearrival_whatsapp_sent: boolean | null;
  return_whatsapp_sent: boolean | null;
  review_request_whatsapp_sent: boolean | null;
  balance_invoice_reminder_enabled: boolean | null;
  prearrival_reminder_enabled: boolean | null;
  return_prep_reminder_enabled: boolean | null;
  review_request_reminder_enabled: boolean | null;
  guest_access_token: string;
  created_at?: string;
  // Read with select('*'); handed to the cards below (Speed, Kevin 2026-12-25).
  free_stay?: boolean | null;
  adults?: number | null;
  children?: number | null;
  free_stay_deposit?: boolean | null;
  pickup_location_id?: string | null;
  return_location_id?: string | null;
  one_way_fee?: number | null;
}

interface LinkedCustomer {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  do_not_contact_at?: string | null;
  do_not_contact_reason?: string | null;
}

interface RedactedBooking {
  id: string;
  company_id: string;
  status: BookingStatus;
  pickup_at: string;
  return_at: string;
  vehicle_id: string | null;
  notes: string | null;
}

const ACTIVE_BOOKING_STATUSES = ['draft', 'confirmed', 'blocked', 'on_rent'] as const;

const isActiveStatus = (status: BookingStatus): status is typeof ACTIVE_BOOKING_STATUSES[number] =>
  (ACTIVE_BOOKING_STATUSES as readonly string[]).includes(status);

/** Mirrors the normalization used on the new-booking page. */
const normalizeStatus = (raw: string): BookingStatus => {
  const trimmed = raw?.trim() || "confirmed";
  return (trimmed === "pending" ? "draft" : trimmed) as BookingStatus;
};

function GuestAccessBlock({
  bookingNumber,
  guestAccessToken,
  guestLocale,
  t,
}: {
  bookingNumber: string;
  guestAccessToken: string;
  guestLocale: string;
  t: (key: string) => string;
}) {
  const guestUrl = `https://app.camperflow.io/${guestLocale}/guest?code=${bookingNumber}&token=${guestAccessToken}`;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const th = useTranslations('hints')
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, guestUrl, {
        width: 148,
        margin: 1,
        color: { dark: "#000000", light: "#ffffff" },
      });
    }
  }, [guestUrl]);

  const copy = async (text: string, setCopied: (v: boolean) => void) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const downloadPng = async () => {
    const offscreen = document.createElement("canvas");
    await QRCode.toCanvas(offscreen, guestUrl, {
      width: 400,
      margin: 2,
      color: { dark: "#000000", light: "#ffffff" },
    });
    const a = document.createElement("a");
    a.href = offscreen.toDataURL("image/png");
    a.download = `guest-qr-${bookingNumber}.png`;
    a.click();
  };

  const share = async () => {
    if (navigator.share) {
      await navigator.share({ title: t("guestAccess.shareTitle"), url: guestUrl });
    } else {
      await copy(guestUrl, setCopiedLink);
    }
  };

  const chipBtn = (active: boolean): React.CSSProperties => ({
    fontSize: "12px",
    padding: "3px 10px",
    background: active ? "rgb(var(--success) / 0.12)" : "rgb(var(--border) / 0.5)",
    border: "1px solid " + (active ? "rgb(var(--success) / 0.3)" : "rgb(var(--border))"),
    borderRadius: "var(--radius)",
    cursor: "pointer",
    color: active ? "rgb(var(--success))" : "rgb(var(--text))",
    fontWeight: 500,
    transition: "color 0.15s, background 0.15s, border-color 0.15s",
    whiteSpace: "nowrap" as const,
    lineHeight: "20px",
  });

  return (
    <div
      className="surface"
      style={{
        padding: "var(--space-5)",
        background: "rgb(var(--border) / 0.15)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-4)",
      }}
    >
      {/* Header */}
      <div style={{ borderBottom: "1px solid rgb(var(--border) / 0.5)", paddingBottom: "var(--space-3)" }}>
        <div style={{ fontSize: "16px", fontWeight: 600, color: "rgb(var(--text))", marginBottom: 3 }}>
          {t("guestAccess.title")}
        </div>
        <div style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>
          {t("guestAccess.subtitle")}
        </div>
      </div>

      {/* Two-column layout: details left, QR right */}
      <div style={{ display: "flex", gap: "var(--space-5)", flexWrap: "wrap", alignItems: "flex-start" }}>

        {/* Left: booking code + guest link */}
        <div style={{ flex: 1, minWidth: 220, display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>

          {/* Booking code — hero row */}
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: "rgb(var(--muted))", textTransform: "uppercase", letterSpacing: "0.07em" }}>
              {t("guestAccess.bookingCode")}
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-3)",
                padding: "10px 14px",
                background: "rgb(var(--border) / 0.35)",
                border: "1px solid rgb(var(--border))",
                borderRadius: "var(--radius)",
              }}
            >
              <code
                style={{
                  flex: 1,
                  fontSize: "22px",
                  fontWeight: 700,
                  color: "rgb(var(--text))",
                  letterSpacing: "0.08em",
                  lineHeight: 1,
                  fontFamily: "ui-monospace, monospace",
                }}
              >
                {bookingNumber}
              </code>
              <button {...hint(th('copyCode'))} onClick={() => copy(bookingNumber, setCopiedCode)} style={chipBtn(copiedCode)}>
                {copiedCode ? t("guestAccess.copied") : t("guestAccess.copy")}
              </button>
            </div>
          </div>

          {/* Guest link */}
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: "rgb(var(--muted))", textTransform: "uppercase", letterSpacing: "0.07em" }}>
              {t("guestAccess.guestLink")}
            </div>
            <div
              style={{
                fontSize: "12px",
                color: "rgb(var(--muted))",
                background: "rgb(var(--border) / 0.25)",
                border: "1px solid rgb(var(--border) / 0.6)",
                borderRadius: "var(--radius)",
                padding: "7px 10px",
                wordBreak: "break-all",
                lineHeight: 1.6,
              }}
            >
              {guestUrl}
            </div>
            <div>
              <button {...hint(th('copyLink'))} onClick={() => copy(guestUrl, setCopiedLink)} style={chipBtn(copiedLink)}>
                {copiedLink ? t("guestAccess.copied") : t("guestAccess.copyLink")}
              </button>
            </div>
          </div>
        </div>

        {/* Right: QR panel */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "var(--space-2)",
            padding: "var(--space-3)",
            background: "#ffffff",
            border: "1px solid rgb(var(--border))",
            borderRadius: "var(--radius)",
          }}
        >
          <canvas ref={canvasRef} style={{ display: "block" }} />
          <div style={{ display: "flex", gap: "var(--space-2)", width: "100%", marginTop: "var(--space-1)" }}>
            <button {...hint(th('downloadQr'))}
              className="btn btn-secondary"
              onClick={downloadPng}
              style={{ flex: 1, fontSize: "12px", padding: "5px 8px", minHeight: "unset" }}
            >
              {t("guestAccess.downloadQr")}
            </button>
            <button {...hint(th('share'))}
              className="btn btn-secondary"
              onClick={share}
              style={{ flex: 1, fontSize: "12px", padding: "5px 8px", minHeight: "unset" }}
            >
              {t("guestAccess.share")}
            </button>
          </div>
          <div style={{ fontSize: "11px", color: "rgb(var(--muted))", textAlign: "center" }}>
            {t("guestAccess.printHint")}
          </div>
        </div>

      </div>
    </div>
  );
}

export default function BookingDetailPage() {
  const { locale, id } = useParams<{ locale: string; id: string }>();
  const router = useRouter();
  const t = useTranslations("bookingDetail");
  const th = useTranslations('hints')
  const [confirmDialog, askConfirm] = useConfirm();
  const supabase = createClient();

  const [canManage, setCanManage] = useState<boolean | null>(null);
  const [freeStay, setFreeStay] = useState<boolean | null>(null); // migration 179
  // Booking steps (Kevin 2026-12-28): until the booking is ready for handover, money, check-in and
  // contract come before the checklists.
  const [stepsReady, setStepsReady] = useState(true);
  // Kevin 2026-12-29: the page's sections follow the booking's stage (from the steps bar):
  // money → payments first; handover → renter check, contract, checklists; return → checklists.
  // CSS order only, so nothing re-mounts; DOM order until the steps have loaded.
  const [stage, setStage] = useState<BookingStage | null>(null);
  const STAGE_ORDER: Record<BookingStage, Record<'sites' | 'money' | 'customer' | 'renter' | 'guest' | 'contract' | 'checklists' | 'form', number>> = {
    money:    { sites: 1, money: 1, customer: 2, renter: 3, guest: 4, contract: 5, checklists: 6, form: 8 },
    handover: { renter: 1, contract: 2, checklists: 3, money: 4, customer: 5, sites: 6, guest: 7, form: 8 },
    return:   { checklists: 1, money: 2, guest: 3, renter: 4, contract: 5, customer: 6, sites: 7, form: 8 },
  };
  const ord = (k: keyof typeof STAGE_ORDER['money']) => (stage ? STAGE_ORDER[stage][k] : undefined);
  const paymentsFirst = stage === 'money' || stage === 'return';
  const [extrasKey, setExtrasKey] = useState(0); // guest portal PR 3: reload the extras card after an approved add-on request
  const [booking, setBooking] = useState<Booking | null>(null);
  const [linkedCustomer, setLinkedCustomer] = useState<LinkedCustomer | null>(null);
  const [redactedBooking, setRedactedBooking] = useState<RedactedBooking | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleInfo, setVehicleInfo] = useState<Vehicle | null>(null);
  const [checklistInstances, setChecklistInstances] = useState<ChecklistInstance[]>([]);
  const [formData, setFormData] = useState<BookingFormData>({
    status: "confirmed",
    pickup_at: "",
    return_at: "",
    vehicle_id: "",
    customer_name: "",
    customer_phone: "",
    customer_email: "",
    notes: "",
  });
  const [staffMeta, setStaffMeta] = useState<StaffMeta>(EMPTY_STAFF_META);
  const [internalNotes, setInternalNotes] = useState("");
  // 153: the guest's online check-in answer to "This number is on WhatsApp" (null = not answered).
  const [checkinWhatsApp, setCheckinWhatsApp] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // "Booking updated" shows in the page for a few seconds (was the browser's alert box).
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 5000);
    return () => clearTimeout(id);
  }, [saved]);
  const [notFound, setNotFound] = useState(false);
  const [conflictWarning, setConflictWarning] = useState("");
  // Closed / blocked period of the van on NEW dates or a new van: a warning; saving needs "Book anyway".
  const [blockOverlap, setBlockOverlap] = useState<BlockOverlap | null>(null);
  const [bookAnyway, setBookAnyway] = useState(false);
  const [sameDayConflictWarning, setSameDayConflictWarning] = useState("");
  const [linkCustomerOpen, setLinkCustomerOpen] = useState(false);
  // Density audit: folded sections of the booking page.
  const [shareOpen, setShareOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  // Usability PR 4 (Kevin 2026-12-31): the one next step from the steps bar, and an open guest report on top.
  const [nextStep, setNextStep] = useState<NextStep | null>(null);
  // null until known: the panel mounts once, in its place (top when a guest report is still open).
  const [reportsOnTop, setReportsOnTop] = useState<boolean | null>(null);
  const reportsBookingId = booking?.id ?? null;
  const reportsCompanyId = booking?.company_id ?? null;
  useEffect(() => {
    if (!reportsBookingId || !reportsCompanyId) return;
    let off = false;
    void createClient().from('guest_reports').select('id', { count: 'exact', head: true })
      .eq('booking_id', reportsBookingId).eq('company_id', reportsCompanyId).eq('status', 'open')
      .then(({ count, error }) => { if (!off) setReportsOnTop(!error && (count ?? 0) > 0); });
    return () => { off = true; };
  }, [reportsBookingId, reportsCompanyId]);
  // Quick actions (Kevin #3): the section a jump button scrolled to is outlined for a moment.
  const [flashId, setFlashId] = useState<string | null>(null);
  const jumpTo = (id: string) => {
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    setFlashId(id);
    setTimeout(() => setFlashId((f) => (f === id ? null : f)), 1600);
  };
  const flashStyle = (id: string): React.CSSProperties => (flashId === id
    ? { outline: '2px solid rgb(var(--primary))', outlineOffset: 4, borderRadius: 'var(--radius)', transition: 'outline-color 0.3s' }
    : {});
  // Opened from an Operations reminder (…#reminders): start with the reminders open.
  const [moreOpen, setMoreOpen] = useState(() => typeof window !== 'undefined' && window.location.hash === '#reminders');
  const [allCustomers, setAllCustomers] = useState<{ id: string; full_name: string | null }[]>([]);
  const [linkingCustomer, setLinkingCustomer] = useState(false);
  const [linkCustomerSuccess, setLinkCustomerSuccess] = useState(false);
  const [revertModalOpen, setRevertModalOpen] = useState(false);
  const [revertReason, setRevertReason] = useState("");
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState("");
  const [guestLocale, setGuestLocale] = useState<string>('sk');
  const [reminderSaving, setReminderSaving] = useState<string | null>(null);
  const [opsSent, setOpsSent] = useState<{ balance_invoice_sent: boolean | null; prearrival_whatsapp_sent: boolean | null; return_whatsapp_sent: boolean | null; review_request_whatsapp_sent: boolean | null }>({ balance_invoice_sent: null, prearrival_whatsapp_sent: null, return_whatsapp_sent: null, review_request_whatsapp_sent: null });
  const [opsEnabled, setOpsEnabled] = useState<{ balance_invoice_reminder_enabled: boolean | null; prearrival_reminder_enabled: boolean | null; return_prep_reminder_enabled: boolean | null; review_request_reminder_enabled: boolean | null }>({ balance_invoice_reminder_enabled: null, prearrival_reminder_enabled: null, return_prep_reminder_enabled: null, review_request_reminder_enabled: null });
  const [finalPaymentDueDays, setFinalPaymentDueDays] = useState<number | null>(null);
  const [customPaymentReminderDays, setCustomPaymentReminderDays] = useState<number>(1);
  const [payInFullSetting, setPayInFullSetting] = useState<number | null>(null);
  const [operationalStatus, setOperationalStatus] = useState<string | null>(null);
  const [statusSyncFailed, setStatusSyncFailed] = useState(false);
  // Sticky booking bar: watches the summary heading (BookingStickyHeader).
  const summaryRef = useRef<HTMLDivElement>(null);

  const selectedStatus = normalizeStatus(formData.status);
  const isNoCustomerRequired = selectedStatus === 'blocked' || selectedStatus === 'cancelled';

  useEffect(() => {
    checkUserCapabilities();
    // Consume a pending sync-failure flag written by useHandoverCompletion when the
    // booking status write failed silently after handover checklist completion.
    try {
      const key = `cf_status_sync_failed_${id}`;
      if (sessionStorage.getItem(key)) {
        setStatusSyncFailed(true);
        sessionStorage.removeItem(key);
      }
    } catch {
      // sessionStorage unavailable (private mode) — no-op.
    }
  }, []);

  useEffect(() => {
    if (canManage !== null) {
      if (canManage) {
        fetchVehicles(); // started first: fetchBooking waits for the vans so the cards get theirs (Speed, Kevin 2026-12-25)
        fetchBooking();
      } else {
        fetchRedactedBooking();
      }
    }
  }, [id, canManage]);

  // The staff member's company: every list read here is scoped to it.
  const companyIdRef = useRef<string | null>(null);
  // Speed (Kevin 2026-12-25): the page reads the company settings row once (all the columns this page
  // and its cards need) and the vans once; the cards get them as props instead of reading them again.
  const settingsLoadRef = useRef<{ companyId: string; p: Promise<Record<string, unknown> | null | undefined> } | null>(null);
  const vehiclesLoadRef = useRef<Promise<void> | null>(null);
  const [settingsRow, setSettingsRow] = useState<Record<string, unknown> | null>(null);
  const [renterRow, setRenterRow] = useState<Record<string, unknown> | null | undefined>(undefined); // undefined = card reads it
  const checkUserCapabilities = async () => {
    try {
      const user = await getEffectiveUser(supabase);
      if (!user) {
        setError(t("error.notAuthenticated"));
        setLoading(false);
        return;
      }
      // Speed (Kevin 2026-12-25): the staff profile the shell already read (lib/supabase/staffMe).
      const { data: profile, error: profileError } = await getStaffProfileShared(user.id);
      companyIdRef.current = (profile?.company_id as string | undefined) ?? null;
      // On network failure (offline) fall back to true so an authenticated user
      // reaches fetchBooking rather than the unauthenticated-redacted RPC path.
      // No profile row counts as a failure too (it was .single() before).
      setCanManage(profileError || !profile ? true : (profile.can_manage ?? false));
    } catch (err: any) {
      setError(err.message || t("error.permissionsFailed"));
      setLoading(false);
    }
  };

  const toDatetimeLocal = (isoString: string) => {
    if (!isoString) return "";
    const date = new Date(isoString);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day}T${hours}:${minutes}`;
  };

  const toISOString = (datetimeLocal: string) => {
    if (!datetimeLocal) return "";
    return new Date(datetimeLocal).toISOString();
  };

  const formatDate = (date: string) =>
    new Date(date).toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const getStatusLabel = (status: BookingStatus) => {
    switch (status) {
      case 'draft':      return t("status.pending");
      case 'confirmed':  return t("status.confirmed");
      case 'blocked':    return t("status.blocked");
      case 'on_rent':    return t("status.onRent");
      case 'completed':  return t("status.completed");
      case 'cancelled':  return t("status.cancelled");
    }
  };

  const getVehicleStatusLabel = (status: VehicleStatus): string => {
    switch (status) {
      case 'ready':     return t("vehicle.status.ready");
      case 'preparing': return t("vehicle.status.preparing");
      case 'on_rent':   return t("vehicle.status.onRent");
    }
  };

  const fetchBooking = async () => {
    try {
      setLoading(true);
      setError("");
      setSettingsRow(null);
      setRenterRow(undefined);
      let bq = supabase
        .from('bookings')
        .select('*')
        .eq('id', id);
      if (companyIdRef.current) bq = bq.eq('company_id', companyIdRef.current);
      const { data, error } = await bq.single();

      if (error) {
        if (error.code === 'PGRST116') setNotFound(true);
        else throw error;
        return;
      }

      if (data) {
        // Speed (Kevin 2026-12-25): one company settings read for the page, the final-payment task
        // and the cards (payments, sites, drivers). undefined = the read failed (older columns retried below).
        const merged = (async () => {
          const r = await supabase.from('company_settings')
            .select(`default_guest_language, final_payment_due_days, custom_payment_reminder_days, final_payment_urgent_days, payments_enabled, payment_own_invoice, payment_auto_balance, vouchers_enabled, booking_currency, payment_iban, payment_bic, payment_account_name, name, company_timezone, ${DRIVER_RULE_COLUMNS.join(', ')}`)
            .eq('id', data.company_id)
            .maybeSingle();
          return r.error ? undefined : ((r.data ?? null) as unknown as Record<string, unknown> | null);
        })();
        settingsLoadRef.current = { companyId: data.company_id, p: merged };
        setBooking(data);
        setFormData({
          status: data.status,
          pickup_at: toDatetimeLocal(data.pickup_at),
          return_at: toDatetimeLocal(data.return_at),
          vehicle_id: data.vehicle_id || "",
          customer_name: data.customer_name || "",
          customer_phone: data.customer_phone || "",
          customer_email: data.customer_email || "",
          notes: data.notes ?? formData.notes,
        });

        // Load staff_metadata — only keys present in the DB object become overrides.
        // Absent key means no override (null), not false.
        const sm = (data.staff_metadata ?? {}) as Record<string, unknown>;
        setStaffMeta({
          pets:             'pets'             in sm ? Boolean(sm.pets)             : null,
          guest_count:      typeof sm.guest_count === 'number' ? sm.guest_count    : null,
          airport_transfer: 'airport_transfer' in sm ? Boolean(sm.airport_transfer): null,
          extra_driver:     'extra_driver'     in sm ? Boolean(sm.extra_driver)    : null,
          whatsapp_optin:   'whatsapp_optin'   in sm ? Boolean(sm.whatsapp_optin)  : null,
          marketing_optin:  'marketing_optin'  in sm ? Boolean(sm.marketing_optin) : null,
          payment_plan:     sm.payment_plan === 'split' || sm.payment_plan === 'full' || sm.payment_plan === 'custom' ? sm.payment_plan : null,
          invoice_reminder_dismissed_at: typeof sm.invoice_reminder_dismissed_at === 'string' ? sm.invoice_reminder_dismissed_at : null,
        });
        setOpsSent({
          balance_invoice_sent:          data.balance_invoice_sent ?? null,
          prearrival_whatsapp_sent:      data.prearrival_whatsapp_sent ?? null,
          return_whatsapp_sent:          data.return_whatsapp_sent ?? null,
          review_request_whatsapp_sent:  data.review_request_whatsapp_sent ?? null,
        });
        setOpsEnabled({
          balance_invoice_reminder_enabled:  data.balance_invoice_reminder_enabled === false ? false : true,
          prearrival_reminder_enabled:       data.prearrival_reminder_enabled === false ? false : true,
          return_prep_reminder_enabled:      data.return_prep_reminder_enabled === false ? false : true,
          review_request_reminder_enabled:   data.review_request_reminder_enabled === false ? false : true,
        });

        setInternalNotes(data.internal_notes || "");

        // Speed (Kevin 2026-12-24): everything below needs only the booking, so it loads at once
        // (it used to be six reads one after another). The company settings row is read once.
        const loadSettings = async () => {
          const all = await merged;
          if (all !== undefined) return all;
          const full = await supabase
            .from('company_settings')
            .select('default_guest_language, final_payment_due_days, custom_payment_reminder_days, final_payment_urgent_days')
            .eq('id', data.company_id)
            .maybeSingle();
          if (!full.error) return full.data;
          // custom_payment_reminder_days column may not exist yet — retry without it
          const basic = await supabase
            .from('company_settings')
            .select('default_guest_language, final_payment_due_days')
            .eq('id', data.company_id)
            .maybeSingle();
          return basic.data;
        };
        const [renterRes, reminderSettings, custRes, , { data: opsRow }] = await Promise.all([
          // The whole row: the renter card uses it too (Speed, Kevin 2026-12-25).
          supabase.from('booking_renters').select('*')
            .eq('booking_id', id).eq('company_id', data.company_id).maybeSingle(),
          loadSettings(),
          data.customer_id
            ? supabase
                .from('customers')
                .select('id, full_name, email, phone, do_not_contact_at, do_not_contact_reason')
                .eq('id', data.customer_id)
                .eq('company_id', data.company_id)
                .maybeSingle()
            : Promise.resolve({ data: null }),
          fetchChecklistInstances(),
          // operational_status from ops_bookings — the checklist-driven source of truth that may
          // differ from booking.status when a status write failed after a checklist completion.
          supabase
            .from('ops_bookings')
            .select('operational_status')
            .eq('id', data.id)
            .eq('company_id', data.company_id)
            .maybeSingle(),
          vehiclesLoadRef.current, // the vans (with weight and home site) are there before the cards show
        ]);
        const renterRow = renterRes.data as Record<string, unknown> | null;
        setCheckinWhatsApp(typeof renterRow?.phone_on_whatsapp === 'boolean' ? renterRow.phone_on_whatsapp : null);
        setRenterRow(renterRes.error ? undefined : renterRow ?? null);
        setSettingsRow((await merged) ?? null);
        const lang = (reminderSettings as any)?.default_guest_language;
        setGuestLocale(lang && (locales as readonly string[]).includes(lang) ? lang : 'sk');
        const rawDueDays = (reminderSettings as any)?.final_payment_due_days;
        setFinalPaymentDueDays(rawDueDays != null ? Number(rawDueDays) : null);
        setPayInFullSetting(payInFullDays((reminderSettings as { final_payment_urgent_days?: unknown } | null)?.final_payment_urgent_days));
        setCustomPaymentReminderDays(typeof (reminderSettings as any)?.custom_payment_reminder_days === 'number' ? (reminderSettings as any).custom_payment_reminder_days : 1);
        setLinkedCustomer((custRes.data as any) ?? null);
        setOperationalStatus((opsRow as any)?.operational_status ?? null);
      }
    } catch (err: any) {
      console.error('Fetch booking error:', err?.message);
      setError(err.message || t("error.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  const fetchRedactedBooking = async () => {
    try {
      setLoading(true);
      setError("");
      const { data, error } = await supabase.rpc('get_staff_booking_redacted', { p_booking_id: id });

      if (error) throw error;
      if (!data || data.length === 0) { setNotFound(true); return; }

      const bookingData = data[0];
      setRedactedBooking(bookingData);

      if (bookingData.vehicle_id) {
        const { data: vehicleData } = await supabase
          .from('vehicles')
          .select('id, name, registration_plate, status, seats')
          .eq('id', bookingData.vehicle_id)
          .single();
        if (vehicleData) setVehicleInfo(vehicleData as Vehicle);
      }

      fetchChecklistInstances();
    } catch (err: any) {
      console.error('Fetch redacted booking error:', err?.message);
      setError(err.message || t("error.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  const fetchVehicles = () => {
    const run = (async () => {
      try {
        let vq = supabase
          .from('vehicles')
          .select('id, name, registration_plate, status, lifecycle_status, seats, home_location_id, max_weight_kg');
        if (companyIdRef.current) vq = vq.eq('company_id', companyIdRef.current);
        const { data, error } = await vq.order('name', { ascending: true });
        if (error) throw error;
        setVehicles((data || []) as Vehicle[]);
      } catch (err: any) {
        console.error('Failed to fetch vehicles:', err?.message);
      }
    })();
    vehiclesLoadRef.current = run;
    return run;
  };

  const fetchAllCustomers = async (companyId: string) => {
    const { data } = await supabase
      .from('customers')
      .select('id, full_name')
      .eq('company_id', companyId)
      .order('full_name', { ascending: true });
    setAllCustomers(data || []);
  };

  const handleLinkCustomer = async (customerId: string) => {
    setLinkingCustomer(true);

    // 1. Fetch the customer record first so we can write snapshot fields in one update
    const { data: custFull, error: custError } = await supabase
      .from('customers')
      .select('id, full_name, email, phone, do_not_contact_at, do_not_contact_reason')
      .eq('id', customerId)
      .single();

    if (custError || !custFull) {
      setError(custError?.message ?? t("error.customerLoadFailed"));
      setLinkingCustomer(false);
      return;
    }

    // 2. Single update: customer_id + snapshot fields
    const { error: linkError } = await supabase
      .from('bookings')
      .update({
        customer_id: customerId,
        customer_name: custFull.full_name ?? "",
        customer_email: custFull.email ?? null,
        customer_phone: custFull.phone ?? "",
      })
      .eq('id', id);

    setLinkingCustomer(false);

    if (linkError) {
      setError(linkError.message);
      return;
    }

    // 3. Update local state immediately
    setLinkedCustomer(custFull);
    setFormData(prev => ({
      ...prev,
      customer_name: custFull.full_name ?? "",
      customer_email: custFull.email ?? "",
      customer_phone: custFull.phone ?? "",
    }));
    setBooking(prev => prev ? {
      ...prev,
      customer_id: customerId,
      customer_name: custFull.full_name ?? "",
      customer_email: custFull.email ?? null,
      customer_phone: custFull.phone ?? "",
    } : prev);

    // 4. Clear stale feedback
    setError("");
    setConflictWarning("");
    setLinkCustomerOpen(false);
    setLinkCustomerSuccess(true);

    await fetchBooking();
  };

  const fetchChecklistInstances = async (): Promise<ChecklistInstance[]> => {
    try {
      const { data, error } = await supabase
        .from('checklist_instances')
        .select(`
          id,
          checklist_type,
          status,
          template_id,
          template:checklist_templates!checklist_instances_template_id_fkey (
            id,
            name,
            title,
            type,
            scope,
            is_system
          )
        `)
        .eq('booking_id', id)
        .order('checklist_type');

      if (error) throw error;
      const instances = (data || []) as unknown as ChecklistInstance[];
      setChecklistInstances(instances);
      return instances;
    } catch (err: any) {
      console.error('Failed to fetch checklist instances:', err?.message);
      return checklistInstances;
    }
  };

  const checkVehicleAvailability = async (): Promise<{ type: 'none' | 'hard' } | { type: 'sameDay'; message: string } | { type: 'snapped'; pickupAt: string }> => {
    if (!formData.vehicle_id || !formData.pickup_at || !formData.return_at) {
      setConflictWarning("");
      setSameDayConflictWarning("");
      return { type: 'none' };
    }
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('id, booking_number, pickup_at, return_at')
        .eq('vehicle_id', formData.vehicle_id)
        .in('status', ACTIVE_BOOKING_STATUSES)
        .neq('id', id);

      if (error) throw error;

      const newPickup = new Date(formData.pickup_at);
      const newReturn = new Date(formData.return_at);

      const isSameCalendarDay = (a: Date, b: Date) =>
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();

      const conflictBooking = data?.find(b => {
        const ep = new Date(b.pickup_at);
        const er = new Date(b.return_at);
        return newPickup < er && newReturn > ep;
      });

      if (conflictBooking) {
        const ep = new Date(conflictBooking.pickup_at);
        const er = new Date(conflictBooking.return_at);

        if (isSameCalendarDay(er, newPickup) && newPickup < er) {
          // Auto-snap: force pickup_at to the exact return time of the preceding booking
          const pickupAt = toDatetimeLocal(conflictBooking.return_at);
          setFormData(prev => ({ ...prev, pickup_at: pickupAt }));
          setSameDayConflictWarning("");
          setConflictWarning("");
          // Save uses this time: formData still holds the old one until the next render.
          return { type: 'snapped', pickupAt };
        }

        if (isSameCalendarDay(newReturn, ep)) {
          const msg = t("warning.sameDayConflict", { bookingNumber: conflictBooking.booking_number });
          setSameDayConflictWarning(msg);
          setConflictWarning("");
          return { type: 'sameDay', message: msg };
        }

        setConflictWarning(
          t("warning.vehicleConflict", { bookingNumber: conflictBooking.booking_number })
        );
        setSameDayConflictWarning("");
        return { type: 'hard' };
      }

      setConflictWarning("");
      setSameDayConflictWarning("");
      return { type: 'none' };
    } catch (err: any) {
      console.error('Error checking availability:', err?.message);
      return { type: 'none' };
    }
  };

  useEffect(() => {
    if (canManage && formData.vehicle_id && formData.pickup_at && formData.return_at && !loading) {
      checkVehicleAvailability();
    }
  }, [formData.vehicle_id, formData.pickup_at, formData.return_at]);

  // Only when the van or dates change: a booking that already sits in a closed period can still be
  // edited (notes, guests...) without the warning every time.
  useEffect(() => {
    let stale = false;
    const same = (a: string, b: string | null | undefined) => !!b && new Date(a).getTime() === new Date(b).getTime();
    const changed = !!booking && (formData.vehicle_id !== booking.vehicle_id
      || !same(formData.pickup_at, booking.pickup_at) || !same(formData.return_at, booking.return_at));
    const run = async () => {
      const b = booking && changed && formData.vehicle_id && formData.pickup_at && formData.return_at
        ? await findBlockOverlap(supabase, booking.company_id, formData.vehicle_id, formData.pickup_at, formData.return_at)
        : null;
      if (stale) return;
      setBlockOverlap(b);
      setBookAnyway(false);
    };
    void run();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking?.id, booking?.vehicle_id, booking?.pickup_at, booking?.return_at, formData.vehicle_id, formData.pickup_at, formData.return_at]);

  // Final payment: when the company lets CamperFlow send the balance request (Company → Payments),
  // the task shows what CamperFlow does instead of a "Remind me" switch (Kevin 2026-12-14).
  const [balanceAuto, setBalanceAuto] = useState<{ state: BalanceAutoState; sentAt: string | null; sendDay: string | null } | null>(null);
  useEffect(() => {
    if (!booking?.id || !booking.company_id) return;
    let stale = false;
    // Speed (Kevin 2026-12-25): the settings row the page already reads (only these 4 columns are used).
    const shared = settingsLoadRef.current?.companyId === booking.company_id ? settingsLoadRef.current.p : null;
    (async () => {
      const [s, p] = await Promise.all([
        (async () => {
          const row = shared ? await shared : undefined;
          if (row !== undefined) return { data: row && { payments_enabled: row.payments_enabled, payment_own_invoice: row.payment_own_invoice, payment_auto_balance: row.payment_auto_balance, final_payment_due_days: row.final_payment_due_days } };
          return supabase.from('company_settings').select('payments_enabled, payment_own_invoice, payment_auto_balance, final_payment_due_days').eq('id', booking.company_id).maybeSingle();
        })(),
        supabase.from('booking_payments').select('kind, status, created_at').eq('booking_id', booking.id).eq('company_id', booking.company_id),
      ]);
      if (stale) return;
      const terms = termsFrom(s.data as Record<string, unknown> | null);
      const auto = balanceAutoState(terms, (p.data ?? []) as { kind: string; status: string; created_at: string | null }[]);
      const today = appNow().toLocaleDateString('en-CA');
      const pickupDay = booking.pickup_at ? new Date(booking.pickup_at).toLocaleDateString('en-CA') : null;
      setBalanceAuto(auto ? { ...auto, sendDay: pickupDay ? balanceSendDay(pickupDay, terms.balanceDueDays, today) : null } : null);
    })();
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the booking or its pickup changes
  }, [booking?.id, booking?.company_id, booking?.pickup_at]);

  useEffect(() => {
    if (!loading && window.location.hash === '#reminders') {
      document.getElementById('reminders')?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [loading]);

  // Opened from the Operations To do list (…#booking-money etc.): go to that box once the sections
  // are ordered by the stage (they move when it arrives), or after 3 s if it never does. Once only.
  const [afterChangeNotes, setAfterChangeNotes] = useState<string[]>([]);
  const hashJumped = useRef(false);
  useEffect(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash.slice(1) : '';
    if (loading || hashJumped.current || !['booking-money', 'booking-renter', 'booking-contract'].includes(hash)) return;
    const go = () => { if (!hashJumped.current) { hashJumped.current = true; jumpTo(hash); keepInView(hash); } };
    const timer = setTimeout(go, stage ? 400 : 3000);
    return () => clearTimeout(timer);
  }, [loading, stage]);
  // Boxes above it (payments, extras) can still be loading and push the target down after the jump:
  // for 4 s, put it back at the top if it moved, unless the person scrolls or taps themselves.
  const keepInView = (id: string) => {
    let stop = false;
    const quit = () => { stop = true; };
    const opts = { passive: true, once: true } as const;
    window.addEventListener('wheel', quit, opts);
    window.addEventListener('touchstart', quit, opts);
    window.addEventListener('keydown', quit, { once: true });
    const started = Date.now();
    const tick = () => {
      if (stop || Date.now() - started > 4000) {
        window.removeEventListener('wheel', quit); window.removeEventListener('touchstart', quit); window.removeEventListener('keydown', quit);
        return;
      }
      const el = document.getElementById(id);
      const top = el?.getBoundingClientRect().top;
      // Settled after the smooth scroll (~1 s) and off the top area: snap back without animation.
      if (el && top !== undefined && Date.now() - started > 1000 && (top < 0 || top > window.innerHeight / 3)) el.scrollIntoView({ block: 'start' });
      setTimeout(tick, 250);
    };
    setTimeout(tick, 250);
  };

  const handleChange = (
    e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
  ) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSaved(false);
    setSaving(true);

    const normalizedStatus = normalizeStatus(formData.status);
    // on_rent and completed are owned by automated transitions; manual saves must not override them.
    // Audit 2026-12-27: read the status as it is now, not as it was when the page opened (a handover
    // done on another device meanwhile must not be turned back to confirmed).
    let liveQ = supabase.from('bookings').select('status').eq('id', id);
    if (companyIdRef.current) liveQ = liveQ.eq('company_id', companyIdRef.current);
    const { data: live } = await liveQ.maybeSingle();
    const currentStatus = (live?.status as string | undefined) ?? booking?.status;
    const savedStatus: BookingStatus = currentStatus && ['on_rent', 'completed'].includes(currentStatus)
      ? currentStatus as BookingStatus
      : normalizedStatus === 'completed'
        ? (booking?.status as BookingStatus ?? 'confirmed')
        : normalizedStatus;
    const noCustomer = savedStatus === 'blocked' || savedStatus === 'cancelled';

    // 238: an on-rent booking is not cancelled from the form (the van is out): revert the handover first.
    if (currentStatus === 'on_rent' && normalizedStatus === 'cancelled') {
      setError(t("error.cancelOnRent"));
      setSaving(false);
      return;
    }

    if (!noCustomer && !formData.customer_name.trim()) {
      setError(t("error.customerNameRequired"));
      setSaving(false);
      return;
    }

    if (new Date(formData.return_at) <= new Date(formData.pickup_at)) {
      setError(t("error.returnAfterPickup"));
      setSaving(false);
      return;
    }

    // Guest capacity check: the vehicle's seats (Vehicles → seats); no check when not filled in.
    if (formData.vehicle_id) {
      const veh = vehicles.find(v => v.id === formData.vehicle_id);
      if (veh && veh.seats != null) {
        const cap = veh.seats;
        const sm = booking?.source_metadata ?? {};
        // 238: a widget booking keeps its guests in adults / children.
        const widgetGuests = booking?.adults != null ? (booking.adults ?? 0) + (booking.children ?? 0) : null;
        const effGuests =
          staffMeta.guest_count !== null
            ? staffMeta.guest_count
            : typeof sm.guest_count === 'number' ? sm.guest_count : widgetGuests;
        if (effGuests !== null && effGuests > cap) {
          setError(t("tripDetails.guestExceedsCapacity", { max: cap }));
          setSaving(false);
          return;
        }
      }
    }

    // 238: after the handover, the checklists and readings belong to the van that went out.
    if (booking && currentStatus && ['on_rent', 'completed'].includes(currentStatus)
        && (formData.vehicle_id || null) !== (booking.vehicle_id || null)) {
      if (!(await askConfirm(t("confirm.vanAfterHandover")))) {
        setSaving(false);
        return;
      }
    }

    let pickupAtToSave = formData.pickup_at;
    if (formData.vehicle_id && booking && isActiveStatus(booking.status)) {
      const availResult = await checkVehicleAvailability();
      if (availResult.type === 'snapped') pickupAtToSave = availResult.pickupAt;
      if (availResult.type === 'hard') {
        setError(t("error.vehicleUnavailable"));
        setSaving(false);
        return;
      }
      if (availResult.type === 'sameDay') {
        if (!(await askConfirm(availResult.message))) {
          setSaving(false);
          return;
        }
      }
    }

    // Only the keys this form owns go to staff_metadata; null removes the key. The database
    // merges them (migration 150), so checklist data saved meanwhile is never overwritten.
    const staffMetaPatch: Record<string, unknown> = { ...staffMeta };

    try {
      const { data: updateData, error: updateError } = await supabase
        .from('bookings')
        .update({
          status: savedStatus,
          pickup_at: toISOString(pickupAtToSave),
          return_at: toISOString(formData.return_at),
          vehicle_id: formData.vehicle_id || null,
          customer_name: formData.customer_name.trim() || null,
          customer_phone: formData.customer_phone.trim() || null,
          customer_email: formData.customer_email.trim() || null,
          notes: formData.notes.trim() || null,
          payment_type: (['split', 'full', 'custom'] as const).includes(staffMeta.payment_plan as never) ? staffMeta.payment_plan : null,
          internal_notes: internalNotes.trim() || null,
          // The sent / reminder switches save themselves (handleOpsSentToggle, handleReminderEnabledToggle)
          // and the payment requests set balance_invoice_sent (163): the form never writes them back.
        })
        .eq('id', id)
        .select('id')
        .single();

      if (updateError && (updateError.code === '23P01' || String(updateError.message ?? '').includes('booking_overlap'))) {
        // Migration 134: the database refuses a change that overlaps another booking on this vehicle.
        const num = /\(booking ([^)]+)\)/.exec(String(updateError.message ?? ''))?.[1] ?? '?';
        setError(t("error.overlap", { bookingNumber: num }));
        setSaving(false);
        return;
      }
      if (updateError && String(updateError.message ?? '').includes('vehicle_inactive')) {
        // 238: a sold or archived van gets no active booking.
        setError(t("error.vehicleInactive"));
        setSaving(false);
        return;
      }
      if (updateError) {
        console.error('Update booking error:', 'message:', updateError.message, 'code:', updateError.code, 'details:', updateError.details, 'hint:', updateError.hint);
        const detail = [
          updateError.code && `code: ${updateError.code}`,
          updateError.message,
          updateError.details,
          updateError.hint && `hint: ${updateError.hint}`,
        ].filter(Boolean).join('; ');
        setError(detail || t("error.updateFailed"));
        setSaving(false);
        return;
      }

      if (!updateData?.id) {
        setError(t("error.updatePermissionDenied"));
        setSaving(false);
        return;
      }

      const { data: metaData, error: metaError } = await supabase.rpc('patch_booking_staff_meta_keys', {
        p_booking_id: id,
        p_patch: staffMetaPatch,
      });
      if (metaError || !metaData) {
        console.error('Update booking staff_metadata error:', metaError?.message, metaError?.code);
        setError(metaError?.message || t("error.updateFailed"));
        setSaving(false);
        return;
      }

      // 237: what was made for the old dates or van follows the change (Kevin 2026-12-31).
      const notes = await followBookingChange(pickupAtToSave, savedStatus);
      setAfterChangeNotes(notes);

      setSameDayConflictWarning("");
      await fetchBooking();
      setSaved(true);
    } catch (err: any) {
      console.error('Update booking error (catch):', err?.message);
      setError(err?.message || err?.toString() || t("error.updateFailed"));
    } finally {
      setSaving(false);
    }
  };

  // 237: after dates, van or un-cancel are saved: extras re-priced (and equipment re-reserved),
  // an approved request price made for the old dates stops setting the total, open payment
  // requests flagged for a check. Returns the notes to show; never blocks the save.
  const followBookingChange = async (pickupAtSaved: string, statusSaved: string): Promise<string[]> => {
    if (!booking) return [];
    const ms = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);
    const datesChanged = ms(toISOString(pickupAtSaved)) !== ms(booking.pickup_at) || ms(toISOString(formData.return_at)) !== ms(booking.return_at);
    const vanChanged = (formData.vehicle_id || null) !== (booking.vehicle_id || null);
    const uncancelled = booking.status === 'cancelled' && statusSaved !== 'cancelled' && statusSaved !== 'draft';
    const out: string[] = [];
    // The automatic e-mails use the check-in e-mail first: a new booking e-mail goes there too.
    const newEmail = formData.customer_email.trim();
    if (newEmail && newEmail.toLowerCase() !== (booking.customer_email ?? '').trim().toLowerCase()) {
      await supabase.from('booking_renters').update({ email: newEmail })
        .eq('booking_id', id).eq('company_id', booking.company_id);
    }
    if (!datesChanged && !vanChanged && !uncancelled) return out;
    if (datesChanged || vanChanged) {
      const req = (booking.staff_metadata?.booking_request ?? null) as Record<string, unknown> | null;
      const agreed = (booking as unknown as { agreed_price?: number | null }).agreed_price;
      if (req && req.final_price != null && agreed == null) {
        const { error: e } = await supabase.rpc('patch_booking_staff_meta_keys', {
          p_booking_id: id,
          p_patch: { booking_request: { ...req, final_price: null, final_price_before_change: req.final_price } },
        });
        if (!e) out.push(t('afterChange.priceCleared', { price: String(req.final_price) }));
      }
      // 238: an agreed price (staff, or paid online as an instant booking) was for the old dates or van.
      if (agreed != null) out.push(t('afterChange.agreedPrice', { price: String(agreed) }));
      const { count } = await supabase.from('booking_payments').select('id', { count: 'exact', head: true })
        .eq('booking_id', id).eq('company_id', booking.company_id).in('status', ['requested', 'partly_paid']);
      if ((count ?? 0) > 0) out.push(t('afterChange.checkPayments'));
      // Draft contracts follow by themselves (238 trigger); a signed one shows the old dates or van.
      const { count: signed } = await supabase.from('contracts').select('id', { count: 'exact', head: true })
        .eq('booking_id', id).eq('company_id', booking.company_id).eq('status', 'signed');
      if ((signed ?? 0) > 0) out.push(t('afterChange.signedContract'));
      // 238: another van may ask for another deposit.
      if (vanChanged && formData.vehicle_id) {
        const [vans, cs, deps] = await Promise.all([
          supabase.from('vehicles').select('id, deposit_amount').eq('company_id', booking.company_id)
            .in('id', [formData.vehicle_id, booking.vehicle_id].filter((v): v is string => !!v)),
          supabase.from('company_settings').select('deposit_amount').eq('id', booking.company_id).maybeSingle(),
          supabase.from('booking_payments').select('id', { count: 'exact', head: true })
            .eq('booking_id', id).eq('company_id', booking.company_id).eq('kind', 'deposit').neq('status', 'cancelled'),
        ]);
        const fallback = cs.data?.deposit_amount != null ? Number(cs.data.deposit_amount) : null;
        const depOf = (vid: string | null) => {
          const v = (vans.data ?? []).find((x) => x.id === vid) as { deposit_amount?: number | null } | undefined;
          return v?.deposit_amount != null ? Number(v.deposit_amount) : fallback;
        };
        const before = depOf(booking.vehicle_id ?? null);
        const after = depOf(formData.vehicle_id);
        if ((deps.count ?? 0) > 0 && after != null && before !== after) {
          out.push(t('afterChange.depositDiffers', { amount: String(after) }));
        }
      }
    }
    if (uncancelled) {
      // 238: requests cancelled with the booking stay cancelled; a used-up discount code is not counted again.
      const [cancelledPays, req] = await Promise.all([
        supabase.from('booking_payments').select('id', { count: 'exact', head: true })
          .eq('booking_id', id).eq('company_id', booking.company_id).eq('status', 'cancelled'),
        supabase.from('booking_requests').select('status').eq('booking_id', id).eq('company_id', booking.company_id).maybeSingle(),
      ]);
      if ((cancelledPays.count ?? 0) > 0) out.push(t('afterChange.paymentsAfterUncancel'));
      if (req.data?.status === 'cancelled') out.push(t('afterChange.discountUsedUp'));
    }
    if (formData.vehicle_id) {
      const res = await fetch(`/api/staff/bookings/${id}/extras`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reprice' }),
      }).catch(() => null);
      if (!res || !res.ok) {
        // 238: name what is no longer reserved (stock taken on the new dates) or why.
        const body = res ? await res.json().catch(() => null) as { error?: string; unavailable?: { extra_id?: string }[] } | null : null;
        const ids = (body?.unavailable ?? []).map((u) => u.extra_id).filter((x): x is string => !!x);
        if (body?.error === 'too_many_guests') {
          out.push(t('afterChange.tooManyGuests'));
        } else if (ids.length) {
          const { data: ex } = await supabase.from('extras').select('id, name').eq('company_id', booking.company_id).in('id', ids);
          const names = ids.map((x) => (ex ?? []).find((e) => e.id === x)?.name ?? x).join(', ');
          out.push(t('afterChange.extrasUnavailable', { names }));
        } else {
          out.push(t('afterChange.extrasFailed'));
        }
      }
    }
    return out;
  };

  const handleDelete = async () => {
    // A signed contract or a completed checklist is evidence: deleting the booking would delete it
    // too (contracts cascade; checklists lose their booking). Cancel the booking instead.
    if (booking) {
      const [signed, completed] = await Promise.all([
        supabase.from('contracts').select('id', { count: 'exact', head: true })
          .eq('booking_id', id).eq('company_id', booking.company_id).eq('status', 'signed'),
        supabase.from('checklist_instances').select('id', { count: 'exact', head: true })
          .eq('booking_id', id).eq('company_id', booking.company_id).neq('status', 'pending'), // 238: started ones too (photos)
      ]);
      if (signed.error || completed.error) {
        setError(t("error.deleteFailed"));
        return;
      }
      if ((signed.count ?? 0) > 0 || (completed.count ?? 0) > 0) {
        setError(t("error.deleteHasRecords"));
        return;
      }
      // Money received (payments cascade with the booking, a voucher would get its money back) and
      // guest reports (photos) are records too: cancel instead (Kevin 2026-12-31).
      const [paid, reports] = await Promise.all([
        supabase.from('booking_payments').select('id', { count: 'exact', head: true })
          .eq('booking_id', id).eq('company_id', booking.company_id).gt('paid_amount', 0).neq('status', 'cancelled'), // 238: a released voucher is no money
        supabase.from('guest_reports').select('id', { count: 'exact', head: true })
          .eq('booking_id', id).eq('company_id', booking.company_id),
      ]);
      if (paid.error || reports.error) {
        setError(t("error.deleteFailed"));
        return;
      }
      if ((paid.count ?? 0) > 0 || (reports.count ?? 0) > 0) {
        setError(t("error.deleteHasMoney"));
        return;
      }
    }
    if (!(await askConfirm(t("confirm.deleteBooking"), { danger: true }))) return;
    try {
      setSaving(true);
      const { data: deleteData, error: deleteError } = await supabase
        .from('bookings')
        .delete()
        .eq('id', id)
        .select('id');

      if (deleteError) {
        console.error('Delete booking error:', deleteError.message);
        setError(deleteError.message || t("error.deleteFailed"));
        setSaving(false);
        return;
      }

      if (!deleteData || deleteData.length === 0) {
        setError(t("error.deletePermissionDenied"));
        setSaving(false);
        return;
      }

      router.push(`/${locale}/staff/bookings`);
      router.refresh();
    } catch (err: any) {
      setError(err.message || t("error.deleteFailed"));
      setSaving(false);
    }
  };

  const handleRevert = async () => {
    try {
      setReverting(true);
      setRevertError("");
      const res = await fetch(`/api/staff/bookings/${booking!.id}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revert_reason: revertReason }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error && json.error !== 'not_on_rent' ? json.error : t("revert.errorFailed"));
      }
      setRevertModalOpen(false);
      setRevertReason("");
      await fetchBooking();      // refreshes booking data + checklist data
      await fetchVehicles();     // refreshes vehicle state
    } catch (err: any) {
      setRevertError(err.message || t("revert.errorFailed"));
    } finally {
      setReverting(false);
    }
  };

  const handleReminderToggle = async (
    field: 'balance_invoice_sent' | 'prearrival_whatsapp_sent' | 'return_whatsapp_sent' | 'review_request_whatsapp_sent',
    type: 'balance_invoice' | 'pre_arrival' | 'return_prep' | 'review_request',
    checked: boolean,
  ) => {
    if (!checked) {
      setOpsSent(prev => ({ ...prev, [field]: false }));
      return;
    }
    setReminderSaving(field);
    try {
      const res = await fetch(`/api/staff/bookings/${id}/mark-reminder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json?.error || t("error.reminderMarkFailed"));
        return;
      }
      setOpsSent(prev => ({ ...prev, [field]: true }));
    } finally {
      setReminderSaving(null);
    }
  };

  const handleReminderEnabledToggle = async (
    field: 'balance_invoice_reminder_enabled' | 'prearrival_reminder_enabled' | 'return_prep_reminder_enabled' | 'review_request_reminder_enabled',
    enabled: boolean,
  ) => {
    setReminderSaving(field);
    try {
      const { error: updateErr } = await supabase
        .from('bookings')
        .update({ [field]: enabled })
        .eq('id', id);
      if (updateErr) { setError(updateErr.message); return; }
      setOpsEnabled(prev => ({ ...prev, [field]: enabled }));
    } finally {
      setReminderSaving(null);
    }
  };

  const getSelectedVehicle = (): Vehicle | null => {
    let vehicle: Vehicle | null;
    if (canManage) {
      if (!formData.vehicle_id) return null;
      vehicle = vehicles.find(v => v.id === formData.vehicle_id) ?? null;
    } else {
      vehicle = vehicleInfo;
    }

    if (vehicle && vehicle.status !== 'on_rent') {
      const savedBookingStatus = booking?.status ?? redactedBooking?.status;

      if (savedBookingStatus === 'confirmed') {
        // For a confirmed booking, status depends on prep completion.
        // DB may be stale (INSERT doesn't fire the recompute trigger) so
        // cross-check against the loaded checklist instances.
        const prepIncomplete = checklistInstances.some(
          (i) => ['cleaning', 'mechanical'].includes(i.checklist_type) && i.status !== 'completed'
        );
        return { ...vehicle, status: prepIncomplete ? 'preparing' : 'ready' };
      }

      // Stale-state guard: DB says ready but prep checklists are incomplete.
      if (vehicle.status === 'ready') {
        const prepIncomplete = checklistInstances.some(
          (i) => ['cleaning', 'mechanical'].includes(i.checklist_type) && i.status !== 'completed'
        );
        if (prepIncomplete) {
          return { ...vehicle, status: 'preparing' };
        }
      }
    }

    return vehicle;
  };

  // ── Trip Details helpers ───────────────────────────────────────────────────

  /**
   * Small status line shown below each trip-detail control.
   * - "Edited by staff" (brand) when staff_metadata has an explicit value.
   * - "Imported: Yes/No/X" (muted) when showing the imported value with no staff override.
   * - "No imported value" (muted) when neither source nor staff has data.
   */
  function renderMetaStatus(staffVal: unknown, sourceVal: unknown): React.ReactElement {
    if (staffVal !== null && staffVal !== undefined) {
      // When the booking is imported, values in staff_metadata were auto-parsed
      // from the source (e.g. iCal DESCRIPTION) — not set by staff manually.
      // Show a neutral "Imported" label instead of "Edited by staff".
      if (booking?.source_type) {
        return (
          <span style={{
            fontSize: '11px',
            color: 'rgb(var(--muted))',
            marginTop: '4px',
            display: 'block',
          }}>
            {t("tripDetails.usingImported")}
          </span>
        );
      }
      return (
        <span style={{
          fontSize: '11px',
          color: 'rgb(var(--brand))',
          fontWeight: 500,
          marginTop: '4px',
          display: 'block',
        }}>
          {t("tripDetails.staffOverride")}
        </span>
      );
    }
    if (sourceVal !== null && sourceVal !== undefined) {
      const displayVal =
        sourceVal === true  ? t("tripDetails.yes") :
        sourceVal === false ? t("tripDetails.no")  :
        String(sourceVal);
      return (
        <span style={{
          fontSize: '11px',
          color: 'rgb(var(--muted))',
          marginTop: '4px',
          display: 'block',
        }}>
          {t("tripDetails.usingImported")}: {displayVal}
        </span>
      );
    }
    return (
      <span style={{
        fontSize: '11px',
        color: 'rgb(var(--muted))',
        marginTop: '4px',
        display: 'block',
      }}>
        {t("tripDetails.noImportedValue")}
      </span>
    );
  }

  // ── Checklist gating ──────────────────────────────────────────────────────

  const handoverCompleted = checklistInstances.some(
    (i) => isHandoverStage(i.checklist_type) && i.status === 'completed'
  );

  // ── Early returns ─────────────────────────────────────────────────────────

  // "Late bookings pay in full" (Company page): booked this close to pickup = no balance to invoice.
  const localDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
  const lateBooking = !!booking?.created_at && !!booking?.pickup_at
    && isPayInFull(localDay(booking.created_at), localDay(booking.pickup_at), payInFullSetting, booking.source_type);
  const bookedDaysBefore = lateBooking ? daysBetween(localDay(booking!.created_at!), localDay(booking!.pickup_at)) : null;
  // A special arrangement (free_stay, 185) has no final-payment task: CamperFlow sends nothing for it.
  // Settings audit fix 6: every booking with a balance to pay, "Not set" included; not for 100% upfront.
  const hasBalanceTask = staffMeta.payment_plan !== 'full' && !lateBooking && freeStay !== true;

  if (notFound) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface" style={{ textAlign: 'center' }}>
          <h1 style={{ fontSize: '24px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
            {t("notFound.title")}
          </h1>
          <p style={{ color: 'rgb(var(--muted))', marginBottom: 'var(--space-6)' }}>
            {t("notFound.message")}
          </p>
          <Link href={`/${locale}/staff/bookings`} className="btn btn-primary">
            {t("action.backToBookings")}
          </Link>
        </div>
      </PageContainer>
    );
  }

  if (loading) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface" style={{ textAlign: 'center' }}>
          <p style={{ color: 'rgb(var(--muted))' }}>{t("loading")}</p>
        </div>
      </PageContainer>
    );
  }

  if (error && !booking && !redactedBooking) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface">
          <div style={{
            padding: 'var(--space-4)',
            background: 'rgb(var(--error) / 0.1)',
            border: '1px solid rgb(var(--error) / 0.3)',
            borderRadius: 'var(--radius)',
            color: 'rgb(var(--error))',
            fontSize: '14px',
            marginBottom: 'var(--space-4)'
          }}>
            {error}
          </div>
          <Link href={`/${locale}/staff/bookings`} className="btn btn-secondary">
            {t("action.backToBookings")}
          </Link>
        </div>
      </PageContainer>
    );
  }

  // ── Non-manager (redacted) view ───────────────────────────────────────────

  if (!canManage && redactedBooking) {
    const displayVehicle = getSelectedVehicle();
    return (
      <PageContainer maxWidth="1400px">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div>
            <BackLink href={`/${locale}/staff/bookings`}>{t("action.backToBookings")}</BackLink>
          </div>
          <div className="surface page-surface">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>

            <div className="surface" style={{ padding: 'var(--space-6)', background: 'rgb(var(--border) / 0.2)' }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                marginBottom: 'var(--space-4)',
                flexWrap: 'wrap',
                gap: 'var(--space-3)'
              }}>
                <h1 style={{ fontSize: '28px', color: 'rgb(var(--text))', margin: 0 }}>
                  {t("title")}
                </h1>
                <span style={getStatusChipStyle(redactedBooking.status)}>
                  {getStatusLabel(redactedBooking.status)}
                </span>
              </div>

              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
                gap: 'var(--space-4)',
                paddingTop: 'var(--space-3)',
                borderTop: '1px solid rgb(var(--border) / 0.5)'
              }}>
                <div>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: 'var(--space-1)' }}>
                    {t("field.vehicle")}
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 500 }}>
                    {vehicleInfo ? (
                      <span style={{ color: 'rgb(var(--text))' }}>
                        {vehicleInfo.name}{vehicleInfo.registration_plate ? ` (${vehicleInfo.registration_plate})` : ''}
                      </span>
                    ) : (
                      <span style={{ color: 'rgb(var(--muted))' }}>{t("vehicle.unassigned")}</span>
                    )}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: 'var(--space-1)' }}>
                    {t("field.pickup")}
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 500, color: 'rgb(var(--text))' }}>
                    {formatDate(redactedBooking.pickup_at)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: 'var(--space-1)' }}>
                    {t("field.return")}
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 500, color: 'rgb(var(--text))' }}>
                    {formatDate(redactedBooking.return_at)}
                  </div>
                </div>
              </div>
            </div>

            {redactedBooking.notes && (
              <div className="surface" style={{ padding: 'var(--space-5)', background: 'rgb(var(--border) / 0.15)' }}>
                <h3 style={{ fontSize: '16px', fontWeight: 600, color: 'rgb(var(--text))', marginBottom: 'var(--space-3)' }}>
                  {t("field.notes")}
                </h3>
                <div style={{ fontSize: '15px', color: 'rgb(var(--text))', lineHeight: '1.6', whiteSpace: 'pre-wrap' }}>
                  {redactedBooking.notes}
                </div>
              </div>
            )}

            <BookingChecklistsSection
              instances={checklistInstances}
              locale={locale}
              t={t as (key: string, values?: Record<string, unknown>) => string}
            />
          </div>
          </div>
        </div>
      </PageContainer>
    );
  }

  if (!booking) return null;
  // Speed (Kevin 2026-12-25): the booking's van from the page's list (null = no van; undefined = not
  // in the list, the cards then read it themselves).
  const van = booking.vehicle_id ? vehicles.find((v) => v.id === booking.vehicle_id) : null;

  // ── Manager view ──────────────────────────────────────────────────────────

  const srcMeta = booking.source_metadata ?? {};

  // Vehicle capacity: the vehicle's seats; unknown (no limit shown) when not filled in.
  const selectedVehicle = getSelectedVehicle();
  const vehicleCapacity: number | null = selectedVehicle?.seats ?? null;
  const effectiveGuestCount: number | null =
    staffMeta.guest_count !== null
      ? staffMeta.guest_count
      : typeof srcMeta.guest_count === 'number' ? srcMeta.guest_count : null;
  const guestExceedsCapacity =
    vehicleCapacity !== null && effectiveGuestCount !== null && effectiveGuestCount > vehicleCapacity;

  // Card groups ("Money", "From the guest"): a heading over the cards; hidden by CSS when every card in it is empty.
  const groupTitleStyle: React.CSSProperties = { margin: 0, fontSize: '18px', fontWeight: 600, color: 'rgb(var(--text))' };

  return (
    <PageContainer maxWidth="1400px">
      {confirmDialog}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div>
          <BackLink href={`/${locale}/staff/bookings`}>{t("action.backToBookings")}</BackLink>
        </div>
        <div className="surface page-surface">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>

          {/* Summary card */}
          <BookingStickyHeader
            targetRef={summaryRef}
            bookingNumber={booking.booking_number}
            guestName={booking.customer_name ?? ''}
            status={operationalStatus ?? booking.status}
            statusLabel={getStatusLabel((operationalStatus as BookingStatus | null) ?? booking.status) ?? ''}
            backToTopLabel={t("layout.stickyBackToTop")}
          />
          {/* Usability PR 4: the summary opens the edit fields when tapped (links inside it still work). */}
          <div ref={summaryRef} data-testid="booking-summary-tap" style={{ position: 'relative', cursor: 'pointer' }}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a, button, input, select, textarea')) return;
              if (!editOpen) { setEditOpen(true); jumpTo('booking-edit'); }
            }}>
            <button type="button" className="btn btn-secondary" data-testid="booking-action-edit" {...hint(th('bkEdit'))}
              aria-expanded={editOpen} aria-pressed={editOpen}
              onClick={() => { const open = !editOpen; setEditOpen(open); if (open) jumpTo('booking-edit'); }}
              style={{ position: 'absolute', top: 'var(--space-2)', right: 'var(--space-2)', zIndex: 1, fontSize: '14px', minHeight: 36, padding: '4px 12px' }}>
              ✎ {t("layout.edit")} {editOpen ? '▴' : '▾'}
            </button>
            <BookingSummaryCard
              booking={booking}
              selectedVehicle={getSelectedVehicle()}
              locale={locale}
              t={t as (key: string) => string}
              operationalStatus={operationalStatus}
              statusSyncFailed={statusSyncFailed}
            />
          </div>

          {/* Kevin #7: the linked client is flagged "don't rent / don't contact" (migration 145). */}
          {linkedCustomer?.do_not_contact_at && (
            <div data-testid="booking-dnc-warning" role="alert"
              style={{ padding: 'var(--space-3) var(--space-4)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--danger) / 0.4)', background: 'rgb(var(--danger) / 0.08)', fontSize: '14px' }}>
              <strong style={{ color: 'rgb(var(--danger))' }}>{t("customer.dncWarning")}</strong>
              {linkedCustomer.do_not_contact_reason && <span style={{ display: 'block', marginTop: 4, whiteSpace: 'pre-wrap' }}>{linkedCustomer.do_not_contact_reason}</span>}
            </div>
          )}

          <BookingSteps bookingId={booking.id} companyId={booking.company_id} status={booking.status} pickupAt={booking.pickup_at ?? null}
            freeStay={freeStay ?? booking.free_stay ?? null} freeStayDeposit={booking.free_stay_deposit ?? null}
            checklists={checklistInstances} reloadKey={extrasKey} onReady={setStepsReady} onStage={setStage} onNext={setNextStep}
            onJump={(id) => { if (id === 'booking-edit') setEditOpen(true); jumpTo(id); }} />

          {/* Usability PR 4: ONE big next-step button, WhatsApp and Call beside it, everything else under More. */}
          <div data-testid="booking-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', marginTop: 'calc(-1 * var(--space-3))' }}>
            {nextStep && (nextStep.href ? (
              <Link href={nextStep.href} className="btn btn-primary" data-testid="booking-next-action" data-kind={nextStep.kind} {...hint(th('bkNextStep'))}
                style={{ flex: '1 1 220px', minHeight: 48, fontSize: '16px', fontWeight: 600, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                {nextStep.label} →
              </Link>
            ) : (
              <button type="button" className="btn btn-primary" data-testid="booking-next-action" data-kind={nextStep.kind} {...hint(th('bkNextStep'))}
                onClick={() => { if (nextStep.target === 'booking-edit') setEditOpen(true); if (nextStep.target) jumpTo(nextStep.target); }}
                style={{ flex: '1 1 220px', minHeight: 48, fontSize: '16px', fontWeight: 600 }}>
                {nextStep.label} ↓
              </button>
            ))}
            {(() => {
              // WhatsApp the renter (needs a country code on the number); opens the staff member's own WhatsApp.
              const first = (booking.customer_name ?? '').replace(/^(\[\?\]|\?)\s*/, '').trim().split(/\s+/)[0] ?? '';
              const href = whatsappLink(booking.customer_phone, t("layout.whatsappGreeting", { name: first, number: booking.booking_number }));
              // Don't-contact clients get no WhatsApp or Call button (demo audit 2026-12-28).
              if (linkedCustomer?.do_not_contact_at) return null;
              const tel = (booking.customer_phone ?? '').replace(/[^\d+]/g, '');
              return (
                <>
                  {href && <WhatsAppLink href={href} testId="booking-action-whatsapp">WhatsApp</WhatsAppLink>}
                  {tel && (
                    <a href={`tel:${tel}`} className="btn btn-secondary" data-testid="booking-action-call"
                      style={{ fontSize: '14px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>📞 {t("layout.call")}</a>
                  )}
                </>
              );
            })()}
            <BookingMoreMenu
              label={t("layout.moreActions")}
              items={[
                { key: 'checklists', testId: 'booking-action-checklists', label: `${t("layout.checklists")} ↓`, hint: th('bkMenuChecklists'), onClick: () => jumpTo('booking-checklists') },
                { key: 'contract', testId: 'booking-action-contract', label: `${t("layout.contract")} ↓`, hint: th('bkMenuContract'), onClick: () => jumpTo('booking-contract') },
                { key: 'share', testId: 'booking-action-share', label: `${t("layout.share")} ${shareOpen ? '▴' : '▾'}`, hint: th('bkMenuShare'), pressed: shareOpen,
                  onClick: () => { const open = !shareOpen; setShareOpen(open); if (open) jumpTo('booking-share'); } },
                ...(booking.status !== 'cancelled' && booking.status !== 'completed' ? [{ key: 'cancel', testId: 'booking-action-cancel', label: t("layout.cancelBooking"), hint: th('bkMenuCancel'),
                  onClick: () => { setEditOpen(true); jumpTo('booking-edit'); setTimeout(() => document.getElementById('status')?.focus(), 400); } }] : []),
                { key: 'pdf', testId: 'booking-evidence-pdf', label: t("action.downloadEvidenceReport"), hint: th('bkEvidencePdf'), href: `/api/staff/bookings/${id}/evidence-pdf`, newTab: true, group: 'files' },
                { key: 'zip', testId: 'download-evidence-zip', label: t("action.downloadEvidencePhotos"), hint: th('bkEvidenceZip'), href: `/api/staff/bookings/${id}/evidence-zip`, group: 'files' },
                ...(booking.status === 'on_rent' ? [{ key: 'revert', testId: 'booking-revert', label: t("revert.button"), hint: th('revert'), group: 'files' as const,
                  onClick: () => { setRevertError(""); setRevertModalOpen(true); } }] : []),
                { key: 'delete', testId: 'booking-delete', label: t("action.delete"), hint: th('deleteBooking'), danger: true, disabled: saving, onClick: handleDelete },
              ]}
              error={error || null}
            />
          </div>

          {/* Usability PR 4: an open guest report (a problem on the trip) comes first, under the summary. */}
          {reportsOnTop === true && (
            <GuestReportsPanel bookingId={booking.id} companyId={booking.company_id} canManage={canManage === true}
              vehicleId={booking.vehicle_id ?? null} guestPhone={linkedCustomer?.do_not_contact_at ? null : booking.customer_phone ?? null}
              guestName={booking.customer_name ?? ''} bookingNumber={booking.booking_number ?? ''} />
          )}

          {/* ── Guest Access: opened by "Share with guest", right under the buttons ── */}
          {shareOpen && (
          <div id="booking-share" style={{ scrollMarginTop: 80, ...flashStyle('booking-share') }}>
          <GuestAccessBlock
            bookingNumber={booking.booking_number}
            guestAccessToken={booking.guest_access_token}
            guestLocale={guestLocale}
            t={t as (key: string) => string}
          />
          </div>
          )}

          {/* Checklists first: the main job on handover and return days. */}
          <div id="booking-checklists" data-testid="booking-checklists-block" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', scrollMarginTop: 80, order: ord('checklists'), ...flashStyle('booking-checklists') }}>
          {booking.status === 'confirmed' && handoverCompleted && selectedVehicle?.status !== 'preparing' && (
            <div style={{
              padding: 'var(--space-3) var(--space-4)',
              background: 'rgb(var(--warning) / 0.1)',
              border: '1px solid rgb(var(--warning) / 0.3)',
              borderRadius: 'var(--radius)',
              color: 'rgb(var(--warning))',
              fontSize: '14px',
            }}>
              {t("pickupChecklistReopenHint")}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <BookingChecklistsSection
            instances={checklistInstances}
            locale={locale}
            t={t as (key: string, values?: Record<string, unknown>) => string}
          />
          {/* 239: who does the cleaning / mechanical job, and when. */}
          <BookingJobClaims bookingId={booking.id} companyId={booking.company_id} locale={locale} />
          </div>
          </div>

          <div id="booking-contract" style={{ scrollMarginTop: 80, order: ord('contract'), ...flashStyle('booking-contract') }}>
            <ContractCard bookingId={booking.id} showLocked closed={booking.status === 'completed' || booking.status === 'cancelled'}
              driverPanel={settingsRow && van !== undefined ? { settings: settingsRow, pickupAt: booking.pickup_at ?? null, maxWeightKg: van?.max_weight_kg ?? null } : undefined} />
          </div>
          {/* Pickup & return (settings audit fix 10): the sites (194) and their one-way fee get their own heading above Money.
              The group hides itself when the company has one site (BookingSites renders nothing). */}
          <section className="booking-group" data-testid="booking-group-sites" style={{ order: ord('sites') }}>
          <h2 className="booking-group-title" style={groupTitleStyle}>{t("layout.groupSites")}</h2>
          <BookingSites bookingId={booking.id} companyId={booking.company_id} canManage={canManage === true}
            preload={settingsRow && van !== undefined ? { pickupLocationId: booking.pickup_location_id ?? null, returnLocationId: booking.return_location_id ?? null, oneWayFee: booking.one_way_fee ?? null, vanHome: van?.home_location_id ?? null, currency: (settingsRow.booking_currency as string | null) ?? null } : undefined} />
          </section>

          {/* Money: extras, price, payments (Kevin 2026-12-17: grouped under one heading). */}
          <section className="booking-group" id="booking-money" data-testid="booking-group-money" style={{ scrollMarginTop: 80, order: ord('money'), ...flashStyle('booking-money') }}>
          <h2 className="booking-group-title" style={{ ...groupTitleStyle, order: -2 }}>{t("layout.groupMoney")}</h2>
          <AddonRequestsList companyId={booking.company_id} bookingId={booking.id} canDecide={canManage === true} onChanged={() => setExtrasKey((k) => k + 1)} />
          <BookingExtrasCard key={extrasKey} bookingId={booking.id} defaultOpen={stepsReady} />
          <FreeStayCard companyId={booking.company_id} bookingId={booking.id} canEdit={canManage === true}
            initial={{ free_stay: booking.free_stay ?? null, free_stay_deposit: booking.free_stay_deposit ?? null }}
            onChange={(free) => { if (freeStay !== null && free !== freeStay) setExtrasKey((k) => k + 1); setFreeStay(free); }} />
          <BookingAgreedPriceCard key={`price-${extrasKey}`} companyId={booking.company_id} bookingId={booking.id} canEdit={canManage === true} /* 185: a manager may set a reduced price on a special arrangement */ />
          {/* While payments are being taken they come first in Money. */}
          <div data-testid="booking-payments-slot" style={{ order: paymentsFirst ? -1 : undefined }}>
          <PaymentsBox key={`pay-${extrasKey}`} bookingId={booking.id} companyId={booking.company_id} canManage={canManage === true} bookingStatus={booking.status}
            preload={settingsRow ? { settings: settingsRow, bookingNumber: booking.booking_number ?? null } : undefined} />
          </div>
          <BookingSourceNote companyId={booking.company_id} requestId={((booking.staff_metadata as { booking_request?: { request_id?: unknown } } | null)?.booking_request?.request_id as string | undefined) ?? null} />
          </section>

          {/* From the guest: chosen times, trip reports, shared photos, arrival (grouped 2026-12-17). */}
          <section className="booking-group" data-testid="booking-group-guest" style={{ order: ord('guest') }}>
          <h2 className="booking-group-title" style={groupTitleStyle}>{t("layout.groupGuest")}</h2>
          {/* Times the guest chose from the company's slots (migration 122) */}
          <BookingSlotNote pickupAt={booking.pickup_at} returnAt={booking.return_at}
            pickupChosenAt={(booking as { pickup_slot_chosen_at?: string | null }).pickup_slot_chosen_at ?? null}
            returnChosenAt={(booking as { return_slot_chosen_at?: string | null }).return_slot_chosen_at ?? null} />
          {/* What the guest reported from the trip page (migration 123) */}
          {reportsOnTop === false && (
            <GuestReportsPanel bookingId={booking.id} companyId={booking.company_id} canManage={canManage === true}
              vehicleId={booking.vehicle_id ?? null} guestPhone={linkedCustomer?.do_not_contact_at ? null : booking.customer_phone ?? null}
              guestName={booking.customer_name ?? ''} bookingNumber={booking.booking_number ?? ''} />
          )}
          {/* Trip photos the guest shared with marketing consent (migration 124) */}
          <GuestTripPhotos bookingId={booking.id} companyId={booking.company_id} />
          <BookingArrivalCard bookingId={booking.id} companyId={booking.company_id} />
          </section>
          {(booking as { id_photos_deleted_at?: string | null }).id_photos_deleted_at && (
            <p data-testid="id-photos-deleted" className="helper-text" style={{ margin: 0, order: ord('guest') }}>
              {t("idPhotosDeleted", { date: new Date((booking as { id_photos_deleted_at?: string | null }).id_photos_deleted_at!).toLocaleDateString(locale) })}
            </p>
          )}
          {/* ── Booked package, extras and fees (migration 114) ─────────── */}

          {/* ── Linked Customer ─────────────────────────────────────────── */}
          <div className="surface" data-testid="booking-customer-block" style={{ padding: 'var(--space-5)', background: 'rgb(var(--border) / 0.15)', order: ord('customer') }}>
            <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'rgb(var(--muted))', marginBottom: 'var(--space-3)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {t("customer.title")}
            </h3>
            {linkedCustomer ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                <Link
                  href={`/${locale}/staff/customers/${linkedCustomer.id}`} {...hint(th('bkOpenCustomer'))}
                  style={{ fontSize: '16px', fontWeight: 600, color: 'rgb(var(--accent))', textDecoration: 'none' }}
                >
                  {(linkedCustomer.full_name ?? "").replace(/^(\[\?\]|\?)\s*/, '').trim() || t("customer.unnamed")}
                </Link>
                <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: 'wrap', fontSize: '14px', color: 'rgb(var(--muted))' }}>
                  {linkedCustomer.email && <span>{linkedCustomer.email}</span>}
                  {linkedCustomer.phone && <span>{linkedCustomer.phone}</span>}
                  {!linkedCustomer.email && !linkedCustomer.phone && <span>{t("customer.noContactInfo")}</span>}
                </div>
              </div>
            ) : (
              <p style={{ fontSize: '14px', color: 'rgb(var(--muted))', margin: 0 }}>{t("customer.noLinked")}</p>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              style={{ marginTop: 'var(--space-3)', fontSize: '13px' }} {...hint(th('bkLinkCustomer'))}
              onClick={() => {
                if (!linkCustomerOpen && allCustomers.length === 0 && booking) {
                  fetchAllCustomers(booking.company_id);
                }
                setLinkCustomerSuccess(false);
                setLinkCustomerOpen(o => !o);
              }}
            >
              {t("customer.linkChangeButton")}
            </button>
            {linkCustomerOpen && (
              <div style={{ marginTop: 'var(--space-2)' }}>
                <select
                  className="input"
                  style={{ width: '100%', maxWidth: '360px' }}
                  defaultValue=""
                  disabled={linkingCustomer}
                  onChange={(e) => { if (e.target.value) handleLinkCustomer(e.target.value); }}
                >
                  <option value="">{t("customer.selectPlaceholder")}</option>
                  {allCustomers.map((c) => (
                    <option key={c.id} value={c.id}>{(c.full_name ?? "").replace(/^(\[\?\]|\?)\s*/, '').trim() || t("customer.unnamed")}</option>
                  ))}
                </select>
                <p style={{ fontSize: '12px', color: 'rgb(var(--muted))', marginTop: 'var(--space-1)', margin: '4px 0 0' }}>
                  {t("customer.linkSavesImmediately")}
                </p>
              </div>
            )}
            {linkCustomerSuccess && (
              <p style={{ fontSize: '13px', color: 'rgb(var(--success, 34 197 94))', marginTop: 'var(--space-2)', margin: '8px 0 0' }}>
                {t("customer.linkedSuccess")}
              </p>
            )}
          </div>

          {/* Renter & drivers sit with the customer they belong to (Kevin #4). */}
          <div id="booking-renter" style={{ scrollMarginTop: 80, order: ord('renter'), ...flashStyle('booking-renter') }}>
            <BookingRenterDetails bookingId={booking.id} companyId={booking.company_id} guestLocale={guestLocale}
              preload={van !== undefined ? { vehicle: van ? { max_weight_kg: van.max_weight_kg ?? null, seats: van.seats ?? null } : null, renter: renterRow } : undefined} />
          </div>

          {/*
           * Single unified form — Booking Details, Customer Details, Notes,
           * Trip Details, and Internal Notes are all part of one form so that
           * the action buttons sit naturally at the very bottom.
           */}
          <form
            onSubmit={handleSubmit}
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', order: ord('form') }}
          >
            {/* Booking, customer and trip fields: shown when "Edit booking" is open. */}
            {editOpen && (
            <div id="booking-edit" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
            {/* ── Booking Details ─────────────────────────────────────────── */}
            <div>
              <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
                {t("section.bookingDetails")}
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(250px, 100%), 1fr))', gap: 'var(--space-4)' }}>
                <div>
                  <label htmlFor="status" className="label">{t("field.status")}</label>
                  <select
                    id="status"
                    name="status"
                    className="input"
                    value={formData.status}
                    onChange={handleChange}
                    style={{ width: '100%' }}
                    disabled={formData.status === 'completed'}
                  >
                    <option value="draft">{t("status.pending")}</option>
                    <option value="confirmed">{t("status.confirmed")}</option>
                    <option value="blocked">{t("status.blocked")}</option>
                    <option value="on_rent">{t("status.onRent")}</option>
                    {formData.status === 'completed' && (
                      <option value="completed">{t("status.completed")}</option>
                    )}
                    <option value="cancelled">{t("status.cancelled")}</option>
                  </select>
                  {/* Migration 193: fee and suggested refund from the cancellation scale. */}
                  {selectedStatus === 'cancelled' && booking?.id && booking.company_id && (
                    <CancellationFee bookingId={booking.id} companyId={booking.company_id} />
                  )}
                </div>

                <div>
                  <label htmlFor="pickup_at" className="label">{t("field.pickupDateTime")}</label>
                  <input
                    id="pickup_at"
                    name="pickup_at"
                    type="datetime-local"
                    className="input"
                    value={formData.pickup_at} data-date-range="booking-edit-page"
                    onChange={handleChange}
                    required
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label htmlFor="return_at" className="label">{t("field.returnDateTime")}</label>
                  <input
                    id="return_at"
                    name="return_at"
                    type="datetime-local"
                    className="input"
                    value={formData.return_at} data-date-range="booking-edit-page"
                    onChange={handleChange}
                    required
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label htmlFor="vehicle_id" className="label">{t("field.vehicle")}</label>
                  <select
                    id="vehicle_id"
                    name="vehicle_id"
                    className="input"
                    value={formData.vehicle_id}
                    onChange={handleChange}
                    style={{ width: '100%' }}
                  >
                    <option value="">{t("vehicle.unassigned")}</option>
                    {/* Sold / archived vans can't take a booking; the booking's own van stays listed. */}
                    {vehicles.filter((vehicle) => (vehicle.lifecycle_status ?? 'active') === 'active'
                      || vehicle.id === booking?.vehicle_id || vehicle.id === formData.vehicle_id).map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>
                        {vehicle.name}{vehicle.registration_plate ? ` (${vehicle.registration_plate})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* ── Customer Details ─────────────────────────────────────────── */}
            <div>
              <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
                {t("section.customerDetails")}
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(250px, 100%), 1fr))', gap: 'var(--space-4)' }}>
                <div>
                  <label htmlFor="customer_name" className="label">
                    {t("field.customerName")}
                    {!isNoCustomerRequired && <span style={{ color: 'rgb(var(--error))' }}> *</span>}
                  </label>
                  <input
                    id="customer_name"
                    name="customer_name"
                    type="text"
                    className="input"
                    value={formData.customer_name}
                    onChange={handleChange}
                    required={!isNoCustomerRequired}
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label htmlFor="customer_phone" className="label">
                    {t("field.phoneNumber")}
                    {!isNoCustomerRequired && <span style={{ color: 'rgb(var(--error))' }}> *</span>}
                  </label>
                  <input
                    id="customer_phone"
                    name="customer_phone"
                    type="tel"
                    className="input"
                    value={formData.customer_phone}
                    onChange={handleChange}
                    required={!isNoCustomerRequired}
                    style={{ width: '100%' }}
                  />
                </div>

                <div>
                  <label htmlFor="customer_email" className="label">
                    {t("field.emailOptional")}
                  </label>
                  <input
                    id="customer_email"
                    name="customer_email"
                    type="email"
                    className="input"
                    value={formData.customer_email}
                    onChange={handleChange}
                    style={{ width: '100%' }}
                  />
                </div>
              </div>
            </div>

            {/* ── Notes ───────────────────────────────────────────────────── */}
            <div>
              <label htmlFor="notes" className="label">
                {t("field.notes")}
              </label>
              <textarea
                id="notes"
                name="notes"
                className="input"
                value={formData.notes}
                onChange={handleChange}
                rows={4}
                style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
              />
            </div>

            {/* ── Trip Details ─────────────────────────────────────────────── */}
            <div style={{
              paddingTop: 'var(--space-2)',
              borderTop: '1px solid rgb(var(--border) / 0.4)',
            }}>
              <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
                {t("section.tripDetails")}
              </h2>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
                gap: 'var(--space-4)',
              }}>
                {/* Guests — number field */}
                <div>
                  <label className="label">{t("field.guests")}</label>
                  <input
                    type="number"
                    data-testid="booking-guest-count"
                    min={0}
                    max={vehicleCapacity ?? undefined}
                    className="input"
                    style={{
                      width: '100%',
                      borderColor: guestExceedsCapacity ? 'rgb(var(--error))' : undefined,
                    }}
                    value={
                      staffMeta.guest_count !== null
                        ? staffMeta.guest_count
                        : srcMeta.guest_count !== undefined
                          ? String(srcMeta.guest_count)
                          : ""
                    }
                    onChange={(e) => setStaffMeta(prev => ({
                      ...prev,
                      guest_count: e.target.value === "" ? null : Number(e.target.value),
                    }))}
                  />
                  {vehicleCapacity !== null && !guestExceedsCapacity && (
                    <span data-testid="booking-guest-max" style={{ fontSize: '11px', color: 'rgb(var(--muted))', marginTop: '4px', display: 'block' }}>
                      {t("tripDetails.maxGuests", { max: vehicleCapacity })}
                    </span>
                  )}
                  {guestExceedsCapacity && (
                    <span data-testid="booking-guest-over" style={{ fontSize: '11px', color: 'rgb(var(--error))', fontWeight: 500, marginTop: '4px', display: 'block' }}>
                      {t("tripDetails.guestExceedsCapacity", { max: vehicleCapacity })}
                    </span>
                  )}
                  {renderMetaStatus(staffMeta.guest_count, srcMeta.guest_count)}
                </div>

                {/* Boolean fields — 3-state select */}
                {BOOL_META_FIELDS.map(({ key, labelKey }) => (
                  <div key={key}>
                    <label className="label">{t(labelKey)}</label>
                    <select
                      className="input"
                      style={{ width: '100%' }}
                      value={
                        staffMeta[key] !== null
                          ? String(staffMeta[key])
                          : srcMeta[key] !== undefined
                            ? String(srcMeta[key])
                            : ""
                      }
                      onChange={(e) => setStaffMeta(prev => ({
                        ...prev,
                        [key]: e.target.value === "" ? null : e.target.value === "true",
                      }))}
                    >
                      <option value="true">{t("tripDetails.yes")}</option>
                      <option value="false">{t("tripDetails.no")}</option>
                      {srcMeta[key] !== undefined
                        ? <option value="">{t("tripDetails.noOverride")}</option>
                        : <option value="">{t("tripDetails.notSet")}</option>
                      }
                    </select>
                    {renderMetaStatus(staffMeta[key], srcMeta[key])}
                    {key === 'whatsapp_optin' && staffMeta.whatsapp_optin === null && checkinWhatsApp !== null && (
                      <span data-testid="whatsapp-from-checkin" style={{ fontSize: '11px', color: 'rgb(var(--muted))', marginTop: '4px', display: 'block' }}>
                        {t("tripDetails.fromCheckin", { answer: checkinWhatsApp ? t("tripDetails.yes") : t("tripDetails.no") })}
                      </span>
                    )}
                    {key === 'extra_driver' && (
                      <BookingDriversHint bookingId={booking.id} companyId={booking.company_id} onEdit={() => jumpTo('booking-renter')} />
                    )}
                  </div>
                ))}
              </div>
            </div>

            </div>
            )}

            {/* Reminders, payment plan and internal notes: folded unless opened (or a late booking needs a decision). */}
            <div style={{ paddingTop: 'var(--space-2)', borderTop: '1px solid rgb(var(--border) / 0.4)' }}>
              <button type="button" className="btn btn-secondary" data-testid="booking-more-toggle" aria-expanded={moreOpen}
                onClick={() => setMoreOpen((o) => !o)} style={{ fontSize: '14px' }}>
                {moreOpen ? '▾ ' : '▸ '}{t("layout.more")}
              </button>
            </div>
            {moreOpen && (<>
            {/* ── Operations ───────────────────────────────────────────────── */}
            <div id="reminders" style={{
              paddingTop: 'var(--space-2)',
              borderTop: '1px solid rgb(var(--border) / 0.4)',
            }}>
              <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-4)', color: 'rgb(var(--text))' }}>
                {t("booking.reminders")}
              </h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                <div>
                  <label className="label">{t("operations.invoiceSetupLabel")}</label>
                  <select
                    className="input"
                    style={{ width: '100%', maxWidth: '260px' }}
                    value={staffMeta.payment_plan ?? ''}
                    onChange={(e) => setStaffMeta(prev => ({
                      ...prev,
                      payment_plan: e.target.value === 'split' || e.target.value === 'full' || e.target.value === 'custom' ? e.target.value : null,
                    }))}
                  >
                    <option value="">{t("operations.paymentPlan.notSet")}</option>
                    <option value="split">{t("operations.paymentPlan.split")}</option>
                    <option value="full">{t("operations.paymentPlan.full")}</option>
                    <option value="custom">{t("operations.paymentPlan.custom")}</option>
                  </select>
                  <p style={{ margin: 'var(--space-2) 0 0', fontSize: '13px', color: 'rgb(var(--muted))' }}>
                    {t("operations.invoiceSetupHint")}
                  </p>
                  {lateBooking && (
                    <div data-testid="pay-in-full-hint" style={{ marginTop: 'var(--space-2)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)', fontSize: '13px', color: 'rgb(var(--text))' }}>
                      <span>{t("operations.payInFull.hint", { days: bookedDaysBefore ?? 0 })}</span>
                      {staffMeta.payment_plan !== 'full' && (
                        <button type="button" className="btn btn-secondary" data-testid="pay-in-full-set" {...hint(th('payInFull'))} style={{ fontSize: '13px', padding: '4px 10px' }}
                          onClick={() => setStaffMeta(prev => ({ ...prev, payment_plan: 'full' }))}>
                          {t("operations.payInFull.setFull")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                  <p style={{ margin: '0 0 var(--space-1)', fontSize: '13px', color: 'rgb(var(--muted))' }}>
                    {t("operations.tasksProgress", {
                      done: [
                        ...(hasBalanceTask ? [balanceAuto ? balanceAuto.state === 'sent' || balanceAuto.state === 'full' : opsSent.balance_invoice_sent] : []),
                        opsSent.prearrival_whatsapp_sent,
                        opsSent.return_whatsapp_sent,
                        opsSent.review_request_whatsapp_sent,
                      ].filter(Boolean).length,
                      total: hasBalanceTask ? 4 : 3,
                    })}
                  </p>
                  <p style={{ margin: '0 0 var(--space-2)', fontSize: '12px', color: 'rgb(var(--muted))' }}>
                    {t("operations.tasksHint")}
                  </p>
                  {/* Task: Final payment, sent by CamperFlow: no switch, just what CamperFlow does (Kevin 2026-12-14). */}
                  {hasBalanceTask && balanceAuto && (
                    <div className="reminder-row" data-testid="balance-auto" data-state={balanceAuto.state}
                      style={{ display: 'flex', flexDirection: 'column', gap: '2px', padding: 'var(--space-3)', background: 'rgb(var(--surface) / 0.6)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border) / 0.4)' }}>
                      <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))' }}>{t("operations.task.balanceAuto.title")}</div>
                      <div style={{ fontSize: '13px', color: balanceAuto.state === 'sent' || balanceAuto.state === 'full' ? 'rgb(var(--success))' : 'rgb(var(--muted))' }}>
                        {balanceAuto.state === 'sent'
                          ? (balanceAuto.sentAt ? t("operations.task.balanceAuto.sentOn", { date: new Date(balanceAuto.sentAt).toLocaleDateString(locale) }) : t("operations.task.balanceAuto.sent"))
                          : balanceAuto.state === 'full' ? t("operations.task.balanceAuto.full")
                          : balanceAuto.state === 'not_started' ? t("operations.task.balanceAuto.notStarted")
                          : t(balanceAuto.state === 'waiting' ? "operations.task.balanceAuto.waiting" : "operations.task.balanceAuto.firstUnpaid",
                              { date: balanceAuto.sendDay ? new Date(`${balanceAuto.sendDay}T12:00:00`).toLocaleDateString(locale) : '' })}
                      </div>
                    </div>
                  )}
                  {/* Task: Final payment checked — only for split payment, when staff send it themselves */}
                  {hasBalanceTask && !balanceAuto && <div className="reminder-row" style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', padding: 'var(--space-3)', background: 'rgb(var(--surface) / 0.6)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border) / 0.4)', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                      <button className="tap-area"
                        type="button"
                        aria-label={opsEnabled.balance_invoice_reminder_enabled ? t("operations.task.disableReminder") : t("operations.task.enableReminder")}
                        disabled={reminderSaving === 'balance_invoice_reminder_enabled'}
                        onClick={() => handleReminderEnabledToggle('balance_invoice_reminder_enabled', !opsEnabled.balance_invoice_reminder_enabled)} {...hint(th('bkReminderSwitch'))}
                        style={{ flexShrink: 0, width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', padding: 2, background: opsEnabled.balance_invoice_reminder_enabled === true ? 'rgb(var(--success))' : opsEnabled.balance_invoice_reminder_enabled === false ? 'rgb(var(--error))' : 'rgb(var(--border))', transition: 'background 0.15s', display: 'flex', alignItems: 'center' }}
                      >
                        <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#fff', display: 'block', transform: opsEnabled.balance_invoice_reminder_enabled === true ? 'translateX(16px)' : 'translateX(0)', transition: 'transform 0.15s' }} />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))' }}>{t("operations.task.balanceInvoiceReminder")}</div>
                        {opsEnabled.balance_invoice_reminder_enabled === true && (
                          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginTop: '2px' }}>
                            <span style={{ fontSize: '12px', color: opsSent.balance_invoice_sent === true ? 'rgb(var(--success))' : opsSent.balance_invoice_sent === null ? 'rgb(var(--border))' : 'rgb(var(--muted))' }}>
                              {opsSent.balance_invoice_sent === true ? t("operations.task.sent") : t("operations.task.notSent")}
                            </span>
                            {(staffMeta.payment_plan === 'split' || staffMeta.payment_plan === null) && finalPaymentDueDays != null && (
                              <span className="reminder-chip-mobile" style={{ fontSize: '11px', color: 'rgb(var(--muted))', background: 'rgb(var(--border) / 0.5)', borderRadius: '9999px', padding: '2px 8px', whiteSpace: 'nowrap' }}>
                                {t("operations.task.balanceReminderTiming", { days: finalPaymentDueDays })}
                              </span>
                            )}
                            {staffMeta.payment_plan === 'custom' && (
                              <span className="reminder-chip-mobile" style={{ fontSize: '11px', color: 'rgb(var(--muted))', background: 'rgb(var(--border) / 0.5)', borderRadius: '9999px', padding: '2px 8px', whiteSpace: 'nowrap' }}>
                                {t("operations.task.balanceReminderTimingCustom", { days: customPaymentReminderDays })}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    {opsEnabled.balance_invoice_reminder_enabled === true && (
                      <div className="reminder-action" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexShrink: 0 }}>
                        {(staffMeta.payment_plan === 'split' || staffMeta.payment_plan === null) && finalPaymentDueDays != null && (
                          <span className="reminder-chip-desktop" style={{ fontSize: '11px', color: 'rgb(var(--muted))', background: 'rgb(var(--border) / 0.5)', borderRadius: '9999px', padding: '2px 8px', whiteSpace: 'nowrap' }}>
                            {t("operations.task.balanceReminderTiming", { days: finalPaymentDueDays })}
                          </span>
                        )}
                        {staffMeta.payment_plan === 'custom' && (
                          <span className="reminder-chip-desktop" style={{ fontSize: '11px', color: 'rgb(var(--muted))', background: 'rgb(var(--border) / 0.5)', borderRadius: '9999px', padding: '2px 8px', whiteSpace: 'nowrap' }}>
                            {t("operations.task.balanceReminderTimingCustom", { days: customPaymentReminderDays })}
                          </span>
                        )}
                        {opsSent.balance_invoice_sent === true ? (
                          <button
                            type="button"
                            style={{ fontSize: '13px', whiteSpace: 'nowrap', padding: '5px 12px', background: 'rgb(var(--success) / 0.12)', border: '1px solid rgb(var(--success) / 0.3)', borderRadius: 'var(--radius)', color: 'rgb(var(--success))', cursor: 'pointer', fontWeight: 500 }}
                            disabled={reminderSaving === 'balance_invoice_sent'}
                            onClick={() => handleReminderToggle('balance_invoice_sent', 'balance_invoice', false)}
                          >
                            ✓ {t("operations.task.sent")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ fontSize: '13px', whiteSpace: 'nowrap', opacity: opsSent.balance_invoice_sent === null ? 0.55 : 1 }}
                            disabled={reminderSaving === 'balance_invoice_sent'}
                            onClick={() => handleReminderToggle('balance_invoice_sent', 'balance_invoice', true)} {...hint(th('bkReminderMark'))}
                          >
                            {t("operations.task.markChecked")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>}
                  {/* Task: Pre-arrival WhatsApp message */}
                  <div className="reminder-row" style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', padding: 'var(--space-3)', background: 'rgb(var(--surface) / 0.6)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border) / 0.4)', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                      <button className="tap-area"
                        type="button"
                        aria-label={opsEnabled.prearrival_reminder_enabled ? t("operations.task.disableReminder") : t("operations.task.enableReminder")}
                        disabled={reminderSaving === 'prearrival_reminder_enabled'}
                        onClick={() => handleReminderEnabledToggle('prearrival_reminder_enabled', !opsEnabled.prearrival_reminder_enabled)} {...hint(th('bkReminderSwitch'))}
                        style={{ flexShrink: 0, width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', padding: 2, background: opsEnabled.prearrival_reminder_enabled === true ? 'rgb(var(--success))' : opsEnabled.prearrival_reminder_enabled === false ? 'rgb(var(--error))' : 'rgb(var(--border))', transition: 'background 0.15s', display: 'flex', alignItems: 'center' }}
                      >
                        <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#fff', display: 'block', transform: opsEnabled.prearrival_reminder_enabled === true ? 'translateX(16px)' : 'translateX(0)', transition: 'transform 0.15s' }} />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))', opacity: 1 }}>{t("operations.task.preArrivalReminder")}</div>
                        {opsEnabled.prearrival_reminder_enabled === true && (
                          <div style={{ fontSize: '12px', color: opsSent.prearrival_whatsapp_sent === true ? 'rgb(var(--success))' : opsSent.prearrival_whatsapp_sent === null ? 'rgb(var(--border))' : 'rgb(var(--muted))', marginTop: '2px' }}>
                            {opsSent.prearrival_whatsapp_sent === true ? t("operations.task.sent") : t("operations.task.notSent")}
                          </div>
                        )}
                      </div>
                    </div>
                    {opsEnabled.prearrival_reminder_enabled === true && (opsSent.prearrival_whatsapp_sent === true ? (
                      <button
                        type="button"
                        className="reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', padding: '5px 12px', background: 'rgb(var(--success) / 0.12)', border: '1px solid rgb(var(--success) / 0.3)', borderRadius: 'var(--radius)', color: 'rgb(var(--success))', cursor: 'pointer', fontWeight: 500 }}
                        disabled={reminderSaving === 'prearrival_whatsapp_sent'}
                        onClick={() => handleReminderToggle('prearrival_whatsapp_sent', 'pre_arrival', false)}
                      >
                        ✓ {t("operations.task.sent")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', color: 'rgb(var(--text))', opacity: opsSent.prearrival_whatsapp_sent === null ? 0.55 : 1 }}
                        disabled={reminderSaving === 'prearrival_whatsapp_sent'}
                        onClick={() => handleReminderToggle('prearrival_whatsapp_sent', 'pre_arrival', true)} {...hint(th('bkReminderMark'))}
                      >
                        {t("operations.task.markSent")}
                      </button>
                    ))}
                  </div>
                  {/* Task: Return-prep WhatsApp message */}
                  <div className="reminder-row" style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', padding: 'var(--space-3)', background: 'rgb(var(--surface) / 0.6)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border) / 0.4)', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                      <button className="tap-area"
                        type="button"
                        aria-label={opsEnabled.return_prep_reminder_enabled ? t("operations.task.disableReminder") : t("operations.task.enableReminder")}
                        disabled={reminderSaving === 'return_prep_reminder_enabled'}
                        onClick={() => handleReminderEnabledToggle('return_prep_reminder_enabled', !opsEnabled.return_prep_reminder_enabled)} {...hint(th('bkReminderSwitch'))}
                        style={{ flexShrink: 0, width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', padding: 2, background: opsEnabled.return_prep_reminder_enabled === true ? 'rgb(var(--success))' : opsEnabled.return_prep_reminder_enabled === false ? 'rgb(var(--error))' : 'rgb(var(--border))', transition: 'background 0.15s', display: 'flex', alignItems: 'center' }}
                      >
                        <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#fff', display: 'block', transform: opsEnabled.return_prep_reminder_enabled === true ? 'translateX(16px)' : 'translateX(0)', transition: 'transform 0.15s' }} />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))', opacity: 1 }}>{t("operations.task.returnPrepReminder")}</div>
                        {opsEnabled.return_prep_reminder_enabled === true && (
                          <div style={{ fontSize: '12px', color: opsSent.return_whatsapp_sent === true ? 'rgb(var(--success))' : opsSent.return_whatsapp_sent === null ? 'rgb(var(--border))' : 'rgb(var(--muted))', marginTop: '2px' }}>
                            {opsSent.return_whatsapp_sent === true ? t("operations.task.sent") : t("operations.task.notSent")}
                          </div>
                        )}
                      </div>
                    </div>
                    {opsEnabled.return_prep_reminder_enabled === true && (opsSent.return_whatsapp_sent === true ? (
                      <button
                        type="button"
                        className="reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', padding: '5px 12px', background: 'rgb(var(--success) / 0.12)', border: '1px solid rgb(var(--success) / 0.3)', borderRadius: 'var(--radius)', color: 'rgb(var(--success))', cursor: 'pointer', fontWeight: 500 }}
                        disabled={reminderSaving === 'return_whatsapp_sent'}
                        onClick={() => handleReminderToggle('return_whatsapp_sent', 'return_prep', false)}
                      >
                        ✓ {t("operations.task.sent")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', color: 'rgb(var(--text))', opacity: opsSent.return_whatsapp_sent === null ? 0.55 : 1 }}
                        disabled={reminderSaving === 'return_whatsapp_sent'}
                        onClick={() => handleReminderToggle('return_whatsapp_sent', 'return_prep', true)} {...hint(th('bkReminderMark'))}
                      >
                        {t("operations.task.markSent")}
                      </button>
                    ))}
                  </div>
                  {/* Task: Review request WhatsApp message */}
                  <div className="reminder-row" style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', padding: 'var(--space-3)', background: 'rgb(var(--surface) / 0.6)', borderRadius: 'var(--radius)', border: '1px solid rgb(var(--border) / 0.4)', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2)', flex: 1, minWidth: 0 }}>
                      <button className="tap-area"
                        type="button"
                        aria-label={opsEnabled.review_request_reminder_enabled ? t("operations.task.disableReminder") : t("operations.task.enableReminder")}
                        disabled={reminderSaving === 'review_request_reminder_enabled'}
                        onClick={() => handleReminderEnabledToggle('review_request_reminder_enabled', !opsEnabled.review_request_reminder_enabled)} {...hint(th('bkReminderSwitch'))}
                        style={{ flexShrink: 0, width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer', padding: 2, background: opsEnabled.review_request_reminder_enabled === true ? 'rgb(var(--success))' : opsEnabled.review_request_reminder_enabled === false ? 'rgb(var(--error))' : 'rgb(var(--border))', transition: 'background 0.15s', display: 'flex', alignItems: 'center' }}
                      >
                        <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#fff', display: 'block', transform: opsEnabled.review_request_reminder_enabled === true ? 'translateX(16px)' : 'translateX(0)', transition: 'transform 0.15s' }} />
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '14px', fontWeight: 500, color: 'rgb(var(--text))', opacity: 1 }}>{t("operations.task.reviewRequestReminder")}{' '}
                          <a href={`/${locale}/staff/settings/messages#msg-wa_review_request`} data-testid="booking-review-message-link" {...hint(th('bkReviewMessage'))} style={{ fontSize: '12px', fontWeight: 400, color: 'rgb(var(--brand))' }}>{t("operations.task.reviewEditLink")}</a></div>
                        {opsEnabled.review_request_reminder_enabled === true && (
                          <div style={{ fontSize: '12px', color: opsSent.review_request_whatsapp_sent === true ? 'rgb(var(--success))' : opsSent.review_request_whatsapp_sent === null ? 'rgb(var(--border))' : 'rgb(var(--muted))', marginTop: '2px' }}>
                            {opsSent.review_request_whatsapp_sent === true ? t("operations.task.sent") : t("operations.task.notSent")}
                          </div>
                        )}
                      </div>
                    </div>
                    {opsEnabled.review_request_reminder_enabled === true && (opsSent.review_request_whatsapp_sent === true ? (
                      <button
                        type="button"
                        className="reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', padding: '5px 12px', background: 'rgb(var(--success) / 0.12)', border: '1px solid rgb(var(--success) / 0.3)', borderRadius: 'var(--radius)', color: 'rgb(var(--success))', cursor: 'pointer', fontWeight: 500 }}
                        disabled={reminderSaving === 'review_request_whatsapp_sent'}
                        onClick={() => handleReminderToggle('review_request_whatsapp_sent', 'review_request', false)}
                      >
                        ✓ {t("operations.task.sent")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary reminder-action"
                        style={{ fontSize: '13px', whiteSpace: 'nowrap', color: 'rgb(var(--text))', opacity: opsSent.review_request_whatsapp_sent === null ? 0.55 : 1 }}
                        disabled={reminderSaving === 'review_request_whatsapp_sent'}
                        onClick={() => handleReminderToggle('review_request_whatsapp_sent', 'review_request', true)} {...hint(th('bkReminderMark'))}
                      >
                        {t("operations.task.markSent")}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* ── Internal Notes ───────────────────────────────────────────── */}
            <div style={{
              paddingTop: 'var(--space-2)',
              borderTop: '1px solid rgb(var(--border) / 0.4)',
            }}>
              <h2 style={{ fontSize: '18px', marginBottom: 'var(--space-2)', color: 'rgb(var(--text))' }}>
                {t("section.internalNotes")}
              </h2>
              <p style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: 'var(--space-3)' }}>
                {t("field.internalNotes")}
              </p>
              <textarea
                className="input"
                value={internalNotes}
                onChange={(e) => setInternalNotes(e.target.value)}
                rows={4}
                style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
              />
            </div>

            </>)}

            {/* ── Feedback + actions ───────────────────────────────────────── */}
            {sameDayConflictWarning && !conflictWarning && (
              <div style={{
                padding: 'var(--space-3) var(--space-4)',
                background: 'rgb(var(--warning) / 0.07)',
                border: '1px solid rgb(var(--warning) / 0.25)',
                borderRadius: 'var(--radius)',
                color: 'rgb(var(--warning))',
                fontSize: '14px',
              }}>
                {sameDayConflictWarning}
              </div>
            )}

            {blockOverlap && !conflictWarning && (
              <BlockOverlapWarning block={blockOverlap} accepted={bookAnyway} onAccept={setBookAnyway} />
            )}

            {conflictWarning && (
              <div style={{
                padding: 'var(--space-3) var(--space-4)',
                background: 'rgb(var(--warning) / 0.1)',
                border: '1px solid rgb(var(--warning) / 0.3)',
                borderRadius: 'var(--radius)',
                color: 'rgb(var(--warning))',
                fontSize: '14px',
              }}>
                {conflictWarning}
              </div>
            )}

            {error && (
              <div data-testid="booking-detail-error" style={{
                padding: 'var(--space-3) var(--space-4)',
                background: 'rgb(var(--error) / 0.1)',
                border: '1px solid rgb(var(--error) / 0.3)',
                borderRadius: 'var(--radius)',
                color: 'rgb(var(--error))',
                fontSize: '14px',
              }}>
                {error}
              </div>
            )}

            {saved && !error && (
              <div data-testid="booking-saved" role="status" style={{
                padding: 'var(--space-3) var(--space-4)',
                background: 'rgb(var(--success) / 0.1)',
                border: '1px solid rgb(var(--success) / 0.3)',
                borderRadius: 'var(--radius)',
                color: 'rgb(var(--success))',
                fontSize: '14px',
              }}>
                {t("success.bookingUpdated")}
              </div>
            )}
            {saved && !error && afterChangeNotes.map((n) => (
              <div key={n} data-testid="booking-after-change" role="status" style={{
                padding: 'var(--space-3) var(--space-4)', background: 'rgb(var(--warning) / 0.1)',
                border: '1px solid rgb(var(--warning) / 0.3)', borderRadius: 'var(--radius)',
                color: 'rgb(var(--warning))', fontSize: '14px',
              }}>{n}</div>
            ))}

            <div style={{
              display: 'flex',
              gap: 'var(--space-3)',
              paddingTop: 'var(--space-2)',
              flexWrap: 'wrap',
            }}>
              {(editOpen || moreOpen) && (
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || !!conflictWarning || guestExceedsCapacity || (!!blockOverlap && !bookAnyway)}
                style={{
                  flex: 1,
                  minWidth: '120px',
                  opacity: (saving || conflictWarning || guestExceedsCapacity || (blockOverlap && !bookAnyway)) ? 0.6 : 1,
                  cursor: (saving || conflictWarning || guestExceedsCapacity || (blockOverlap && !bookAnyway)) ? 'not-allowed' : 'pointer',
                }}
              >
                {saving ? t("action.saving") : t("action.saveChanges")}
              </button>)}

            </div>
          </form>


        </div>
        </div>
      </div>

      {/* ── Revert handover modal ─────────────────────────────────────────── */}
      {revertModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 50,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 'var(--space-4)',
          }}
          onClick={(e) => { if (e.target === e.currentTarget) setRevertModalOpen(false); }}
        >
          <div
            className="surface"
            style={{
              width: '100%',
              maxWidth: 440,
              padding: 'var(--space-6)',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-4)',
            }}
          >
            <h2 style={{ fontSize: '18px', color: 'rgb(var(--text))', margin: 0 }}>
              {t("revert.modalTitle")}
            </h2>
            <p style={{ fontSize: '14px', color: 'rgb(var(--muted))', margin: 0 }}>
              {t("revert.modalDescription")}
            </p>
            <div>
              <label style={{ fontSize: '12px', color: 'rgb(var(--muted))', display: 'block', marginBottom: 4 }}>
                {t("revert.reasonLabel")}
              </label>
              <textarea
                className="input"
                value={revertReason}
                onChange={(e) => setRevertReason(e.target.value)}
                placeholder={t("revert.reasonPlaceholder")}
                rows={3}
                style={{ width: '100%', resize: 'vertical' }}
              />
            </div>
            {revertError && (
              <div style={{
                padding: 'var(--space-3)',
                background: 'rgb(var(--error) / 0.1)',
                border: '1px solid rgb(var(--error) / 0.3)',
                borderRadius: 'var(--radius)',
                color: 'rgb(var(--error))',
                fontSize: '13px',
              }}>
                {revertError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 'var(--space-3)', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-secondary"
                onClick={() => setRevertModalOpen(false)}
                disabled={reverting}
              >
                {t("revert.cancel")}
              </button>
              <button
                className="btn btn-primary"
                onClick={handleRevert}
                disabled={reverting}
              >
                {reverting ? t("revert.reverting") : t("revert.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </PageContainer>
  );
}
