"use client";

import { useState, useEffect, useRef, useCallback, useMemo, FormEvent, ChangeEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import PageContainer from "@/components/PageContainer";
import { createClient } from "@/lib/supabase/client";
import { useTheme } from "@/contexts/ThemeContext";
import BackLink from "@/components/staff/BackLink";
import DriverRequirementsSection from "@/components/staff/DriverRequirementsSection";
import BookingSlotsSection from "@/components/staff/BookingSlotsSection";
import IdPhotoRetentionSection from "@/components/staff/IdPhotoRetentionSection";
import PaymentSettings from "@/components/staff/company/PaymentSettings";
import InstantBookingSettings from "@/components/staff/company/InstantBookingSettings";
import DataExportSection from "@/components/staff/company/DataExportSection";
import EmailSenderSettings from "@/components/staff/company/EmailSenderSettings";
import { SaveRegistryProvider, type SaveRegistry, type SectionSave } from "@/components/staff/company/SaveRegistry";
import ReminderMessageEditor from "@/components/staff/company/ReminderMessageEditor";
import LocationsSettings from "@/components/staff/LocationsSettings";
import { useConfirm } from "@/components/ui/useConfirm";

// ─── Component ────────────────────────────────────────────────────────────────

const COMPANY_TABS = ['company', 'rules', 'reminders', 'advanced'] as const; // documents live in Terms & contracts
type CompanyTab = (typeof COMPANY_TABS)[number];

// Everything the page's one Save writes (Epic setup items 10–12). Saving writes only what changed
// since the page loaded it, so a value saved elsewhere meanwhile (document import, another device)
// is never overwritten with the page's older copy.
const EMPTY_FORM = {
  name: "",
  logo_url: "",
  primary_color: "#368F8B",
  secondary_color: "#BC8235",
  pickup_time: "",
  dropoff_time: "",
  final_payment_due_days: "",
  final_payment_urgent_days: "",
  custom_payment_reminder_days: "1",
  company_timezone: "Europe/Bratislava",
  // Company identity (for reports)
  address: "",
  email: "",
  registration_id: "",
  vat_id: "",
  map_link: "",
  contract_pickup_place: "",
  pre_arrival_days_before_pickup: "3",
  return_prep_days_before_return: "3",
  pre_arrival_whatsapp_template: "",
  return_prep_whatsapp_template: "",
};
type CompanyForm = typeof EMPTY_FORM;
const EMPTY_FLAGS = { final_payment_reminders_enabled: false, pre_arrival_reminders_enabled: true, return_prep_reminders_enabled: true };
type CompanyFlags = typeof EMPTY_FLAGS;
type FormState = { form: CompanyForm; flags: CompanyFlags; base: { form: CompanyForm; flags: CompanyFlags } | null };

// Which tab holds each field and each section that joins the page's Save (for "unsaved" dots and errors).
const FIELD_TAB: Record<keyof CompanyForm | keyof CompanyFlags, CompanyTab> = {
  name: 'company', logo_url: 'company', primary_color: 'company', secondary_color: 'company', address: 'company',
  email: 'company', registration_id: 'company', vat_id: 'company', map_link: 'company',
  contract_pickup_place: 'rules', pickup_time: 'rules', dropoff_time: 'rules', company_timezone: 'rules',
  final_payment_due_days: 'reminders', final_payment_urgent_days: 'reminders', custom_payment_reminder_days: 'reminders',
  pre_arrival_days_before_pickup: 'reminders', return_prep_days_before_return: 'reminders',
  pre_arrival_whatsapp_template: 'reminders', return_prep_whatsapp_template: 'reminders',
  final_payment_reminders_enabled: 'reminders', pre_arrival_reminders_enabled: 'reminders', return_prep_reminders_enabled: 'reminders',
};
const SECTION_TAB: Record<string, CompanyTab> = { payments: 'reminders', 'driver-requirements': 'rules', 'id-photos': 'rules', 'guest-slots': 'rules' };

export default function CompanySettingsPage() {
  const { locale } = useParams<{ locale: string }>();
  const router = useRouter();
  const supabase = createClient();
  const { company, loading: themeLoading, refreshCompany } = useTheme();
  const t = useTranslations("staffCompany");

  // ── Company form ───────────────────────────────────────────────────────────

  // The form, its switches, and `base`: the values as last loaded or saved (null until loaded).
  const [st, setSt] = useState<FormState>({ form: EMPTY_FORM, flags: EMPTY_FLAGS, base: null });
  const formData = st.form;
  const setFormData = (upd: CompanyForm | ((prev: CompanyForm) => CompanyForm)) =>
    setSt((s) => ({ ...s, form: typeof upd === "function" ? upd(s.form) : upd }));
  const setFlag = (k: keyof CompanyFlags, v: boolean) => setSt((s) => ({ ...s, flags: { ...s.flags, [k]: v } }));
  const finalPaymentRemindersEnabled = st.flags.final_payment_reminders_enabled;
  const setFinalPaymentRemindersEnabled = (v: boolean) => setFlag("final_payment_reminders_enabled", v);
  const preArrivalRemindersEnabled = st.flags.pre_arrival_reminders_enabled;
  const setPreArrivalRemindersEnabled = (v: boolean) => setFlag("pre_arrival_reminders_enabled", v);
  const returnPrepRemindersEnabled = st.flags.return_prep_reminders_enabled;
  const setReturnPrepRemindersEnabled = (v: boolean) => setFlag("return_prep_reminders_enabled", v);
  const preArrivalTemplate = formData.pre_arrival_whatsapp_template;
  const setPreArrivalTemplate = (v: string) => setFormData((p) => ({ ...p, pre_arrival_whatsapp_template: v }));
  const returnPrepTemplate = formData.return_prep_whatsapp_template;
  const setReturnPrepTemplate = (v: string) => setFormData((p) => ({ ...p, return_prep_whatsapp_template: v }));
  // Values read from the database: a field the user has not touched takes the new value; a field
  // being edited keeps the user's typing (its saved value is still updated, so Save sees the change).
  const mergeFromServer = useCallback((form: Partial<CompanyForm>, flags: Partial<CompanyFlags> = {}) => {
    setSt((s) => {
      const next: FormState = { form: { ...s.form }, flags: { ...s.flags }, base: s.base ? { form: { ...s.base.form }, flags: { ...s.base.flags } } : null };
      for (const [k, v] of Object.entries(form) as [keyof CompanyForm, string][]) {
        if (!next.base || next.form[k] === next.base.form[k]) next.form[k] = v;
        if (next.base) next.base.form[k] = v;
      }
      for (const [k, v] of Object.entries(flags) as [keyof CompanyFlags, boolean][]) {
        if (!next.base || next.flags[k] === next.base.flags[k]) next.flags[k] = v;
        if (next.base) next.base.flags[k] = v;
      }
      return next;
    });
  }, []);
  // Guest payments (161/162) use the balance days below too: keep them visible while payments are on.
  const [paymentsOn, setPaymentsOn] = useState(false);
  // Density audit: message templates and the rarer balance settings fold away until asked for.
  const [openFold, setOpenFold] = useState<Record<string, boolean>>({});
  const toggleFold = (k: string) => setOpenFold((o) => ({ ...o, [k]: !o[k] }));
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const logoFileRef = useRef<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  // isRealAdmin: role === 'admin' only — used for the System Recovery section.
  // isAdmin (above) also includes can_manage and gates the regular form fields.
  const [isRealAdmin, setIsRealAdmin] = useState(false);
  // Tabs (onboarding audit A2) and unsaved-changes tracking (A3).
  const [tab, setTab] = useState<CompanyTab>('company');
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const skipLeaveWarning = useRef(false);
  const [confirmDialog, askConfirm] = useConfirm();
  // Sections with their own fields (payments, driver limits, ID photos, slot deadline) join the one Save.
  const sectionsRef = useRef(new Map<string, SectionSave>());
  const [sectionDirty, setSectionDirty] = useState<Record<string, boolean>>({});
  const registry = useMemo<SaveRegistry>(() => ({
    set: (id, section) => {
      if (section) sectionsRef.current.set(id, section); else sectionsRef.current.delete(id);
      const d = !!section?.dirty;
      setSectionDirty((prev) => (!!prev[id] === d ? prev : { ...prev, [id]: d }));
    },
  }), []);
  // Bumped after a document import, so sections reload what it saved.
  const [reloadToken] = useState(0); // documents are read on Terms & contracts now; opening this page loads afresh

  // ── Backlog review ────────────────────────────────────────────────────────

  type BacklogAction = 'complete' | 'cancel' | 'skip';
  interface StaleBooking {
    id: string;
    status: 'draft' | 'confirmed' | 'on_rent';
    customer_name: string | null;
    vehicle_name: string | null;
    return_at: string;
    pending_instances: number;
  }

  const [backlogReviewOpen, setBacklogReviewOpen] = useState(false);
  const [backlogLoading, setBacklogLoading] = useState(false);
  const [backlogBookings, setBacklogBookings] = useState<StaleBooking[]>([]);
  const [backlogDecisions, setBacklogDecisions] = useState<Record<string, BacklogAction>>({});
  const [backlogReason, setBacklogReason] = useState('');
  const [backlogExecuting, setBacklogExecuting] = useState(false);
  const [backlogError, setBacklogError] = useState('');
  const [backlogResult, setBacklogResult] = useState<{
    completed: number; cancelled: number; skipped: number; instances: number;
  } | null>(null);


  // ── Auth / profile load ────────────────────────────────────────────────────

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace(`/${locale}/staff/login`); return; }

      const { data: profile } = await supabase
        .from("staff_profiles")
        .select("id, role, can_manage")
        .eq("auth_user_id", user.id)
        .maybeSingle();

      if (profile) {
        setIsAdmin(profile.role === "admin" || profile.can_manage === true);
        setIsRealAdmin(profile.role === "admin");
      }
    };
    init();
  }, [supabase, locale, router]);

  // ── Company → form ─────────────────────────────────────────────────────────

  useEffect(() => {
    if (company) {
      mergeFromServer({
        name: company.name,
        logo_url: company.logo_url || "",
        primary_color: company.primary_color ?? "#368F8B",
        secondary_color: company.secondary_color ?? "#BC8235",
      });
      if (!logoFileRef.current) setLogoPreview(company.logo_url);
      setLoading(false);
    } else if (!themeLoading) {
      setLoading(false);
      setError(t("errors.loadFailed"));
    }
  }, [company, themeLoading, mergeFromServer]);

  // ── Booking defaults + payment reminders + extras → form ──────────────────

  const loadSettings = useCallback(async (companyId: string) => {
      const [{ data }, { data: companyRow }] = await Promise.all([
        supabase
          .from("company_settings")
          .select("pickup_time, dropoff_time, contract_pickup_place, final_payment_due_days, final_payment_urgent_days, custom_payment_reminder_days, final_payment_reminders_enabled, pre_arrival_reminders_enabled, return_prep_reminders_enabled, company_timezone, pre_arrival_whatsapp_template, return_prep_whatsapp_template, map_link, pre_arrival_days_before_pickup, return_prep_days_before_return, default_guest_language")
          .eq("id", companyId)
          .maybeSingle(),
        supabase
          .from("companies")
          .select("address, email, registration_id, vat_id")
          .eq("id", companyId)
          .maybeSingle(),
      ]);
      mergeFromServer({
        ...(data ? {
          pickup_time:            (data as any).pickup_time            ?? "",
          dropoff_time:           (data as any).dropoff_time           ?? "",
          final_payment_due_days: (data as any).final_payment_due_days != null
                                    ? String((data as any).final_payment_due_days)
                                    : "",
          final_payment_urgent_days: (data as any).final_payment_urgent_days != null
                                    ? String((data as any).final_payment_urgent_days)
                                    : "",
          custom_payment_reminder_days: (data as any).custom_payment_reminder_days != null
                                    ? String((data as any).custom_payment_reminder_days)
                                    : "1",
          company_timezone: (data as any).company_timezone ?? "Europe/Bratislava",
          map_link: (data as any).map_link ?? "",
          contract_pickup_place: (data as any).contract_pickup_place ?? "",
          pre_arrival_days_before_pickup: (data as any).pre_arrival_days_before_pickup != null
                                    ? String((data as any).pre_arrival_days_before_pickup)
                                    : "3",
          return_prep_days_before_return: (data as any).return_prep_days_before_return != null
                                    ? String((data as any).return_prep_days_before_return)
                                    : "3",
          pre_arrival_whatsapp_template: (data as any).pre_arrival_whatsapp_template ?? "",
          return_prep_whatsapp_template: (data as any).return_prep_whatsapp_template ?? "",
        } : {}),
        ...(companyRow ? {
          address:         (companyRow as any).address         ?? "",
          email:           (companyRow as any).email           ?? "",
          registration_id: (companyRow as any).registration_id ?? "",
          vat_id:          (companyRow as any).vat_id          ?? "",
        } : {}),
      }, data ? {
        final_payment_reminders_enabled: !!(data as any).final_payment_reminders_enabled,
        pre_arrival_reminders_enabled: (data as any).pre_arrival_reminders_enabled ?? true,
        return_prep_reminders_enabled: (data as any).return_prep_reminders_enabled ?? true,
      } : {});
      setSettingsLoaded(true);
  }, [supabase, mergeFromServer]);

  useEffect(() => {
    if (company?.id) void loadSettings(company.id);
  }, [company?.id, loadSettings]);

  // ── Tabs and unsaved changes ───────────────────────────────────────────────

  useEffect(() => {
    if (!loading && settingsLoaded) setSt((s) => (s.base ? s : { ...s, base: { form: s.form, flags: s.flags } }));
  }, [loading, settingsLoaded]);
  const changedKeys = (st.base
    ? [
        ...(Object.keys(st.form) as (keyof CompanyForm)[]).filter((k) => st.form[k] !== st.base!.form[k]),
        ...(Object.keys(st.flags) as (keyof CompanyFlags)[]).filter((k) => st.flags[k] !== st.base!.flags[k]),
      ]
    : []) as (keyof CompanyForm | keyof CompanyFlags)[];
  const dirtySections = Object.keys(sectionDirty).filter((id) => sectionDirty[id]);
  const dirty = changedKeys.length > 0 || !!logoFile || dirtySections.length > 0;
  // Tabs with unsaved changes get a dot, so nothing typed on another tab is forgotten.
  const dirtyTabs = new Set<CompanyTab>([
    ...changedKeys.map((k) => FIELD_TAB[k]),
    ...(logoFile ? (['company'] as CompanyTab[]) : []),
    ...dirtySections.map((id) => SECTION_TAB[id] ?? 'company'),
  ]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { if (skipLeaveWarning.current) return; e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  // Leaving through a menu link (no page reload, so no browser warning): ask first.
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (skipLeaveWarning.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      // Hold the click, ask in the app's own dialog, then go on only after OK.
      e.preventDefault(); e.stopPropagation();
      const to = url.pathname + url.search + url.hash;
      void askConfirm(t('leaveConfirm')).then((ok) => { if (ok) { skipLeaveWarning.current = true; router.push(to); } });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [dirty, t, askConfirm, router]);

  // A link to a section (#driver-requirements, #import, …) opens the tab that holds it; #tab-<name>
  // (set when a tab is clicked) reopens that tab after a reload.
  // Also on a later #change on this page (settings search, 2026-12-23).
  useEffect(() => {
    let timer = 0;
    const pick = () => {
      window.clearInterval(timer);
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!id || !/^[\w-]{1,60}$/.test(id)) return;
      // The old Documents tab (and #import) became Terms & contracts → Your documents.
      // In-app move, not a full reload: a reload while the sign-in is still restoring lost it on WebKit.
      if (id === 'import' || id === 'tab-documents') { router.replace(`/${locale}/staff/settings/terms#documents`); return; }
      const named = id.startsWith('tab-') ? id.slice(4) : '';
      if ((COMPANY_TABS as readonly string[]).includes(named)) { setTab(named as CompanyTab); return; }
      let tries = 0;
      timer = window.setInterval(() => {
        const holder = document.getElementById(id)?.closest<HTMLElement>('[data-tab]');
        if (holder?.dataset.tab) { setTab(holder.dataset.tab as CompanyTab); window.clearInterval(timer); }
        else if (++tries > 40) window.clearInterval(timer);
      }, 150);
    };
    pick();
    window.addEventListener('hashchange', pick);
    return () => { window.clearInterval(timer); window.removeEventListener('hashchange', pick); };
  }, [locale, router]);
  const openTab = (k: CompanyTab) => {
    setTab(k);
    try { window.history.replaceState(window.history.state, '', `#tab-${k}`); } catch {}
  };
  const tabStyle = (key: CompanyTab): React.CSSProperties => ({ display: tab === key ? 'flex' : 'none', flexDirection: 'column', gap: 'var(--space-8)' });

  // ── Company form handlers ──────────────────────────────────────────────────

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFormData({ ...formData, [e.target.name]: e.target.value });

  const handleLogoChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError(t("errors.invalidFileType")); return; }
    if (file.size > 2 * 1024 * 1024)    { setError(t("errors.fileTooLarge"));     return; }
    setLogoFile(file);
    logoFileRef.current = file;
    setLogoPreview(URL.createObjectURL(file));
    setError("");
  };

  const uploadLogo = async (): Promise<string | null> => {
    if (!logoFile || !company) return null;
    try {
      setUploadingLogo(true);
      const ext = logoFile.name.split(".").pop();
      const fileName = `${company.id}/logo-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("company-logos")
        .upload(fileName, logoFile, { cacheControl: "3600", upsert: true });
      if (upErr) throw upErr;
      return supabase.storage.from("company-logos").getPublicUrl(fileName).data.publicUrl;
    } catch (err: any) {
      setError(t("errors.uploadLogoFailed"));
      return null;
    } finally {
      setUploadingLogo(false);
    }
  };

  // The browser's own checks are off (noValidate): a wrong value on a hidden tab blocked Save
  // without a word. Ours open the tab, name the field and put the cursor in it.
  const findProblem = (): string | null => {
    const f = st.form;
    const intAtLeast = (v: string, min: number) => v.trim() === "" || (/^\d+$/.test(v.trim()) && parseInt(v, 10) >= min);
    if (!f.name.trim()) return "name";
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) return "email";
    if (f.map_link.trim() && !/^https?:\/\/\S+$/i.test(f.map_link.trim())) return "map_link";
    if (f.pickup_time.trim() && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(f.pickup_time.trim())) return "pickup_time";
    if (f.dropoff_time.trim() && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(f.dropoff_time.trim())) return "dropoff_time";
    if (!intAtLeast(f.final_payment_due_days, 0)) return "final_payment_due_days";
    if (!intAtLeast(f.final_payment_urgent_days, 0)) return "final_payment_urgent_days";
    if (!intAtLeast(f.custom_payment_reminder_days, 1)) return "custom_payment_reminder_days";
    if (!intAtLeast(f.pre_arrival_days_before_pickup, 0)) return "pre_arrival_days_before_pickup";
    if (!intAtLeast(f.return_prep_days_before_return, 0)) return "return_prep_days_before_return";
    return null;
  };
  const showOnTab = (tabKey: CompanyTab, elementId: string) => {
    openTab(tabKey);
    window.setTimeout(() => {
      const el = document.getElementById(elementId);
      el?.scrollIntoView({ block: "center" });
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) el.focus();
    }, 60);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(""); setSuccess(false);
    if (!company?.id || !st.base) { setError(t("errors.loadFailed")); return; }
    const companyId = company.id;
    const problem = findProblem();
    if (problem) {
      const fieldTab = FIELD_TAB[problem as keyof CompanyForm];
      if (problem === "final_payment_urgent_days" || problem === "custom_payment_reminder_days") setOpenFold((o) => ({ ...o, balance: true }));
      showOnTab(fieldTab, problem);
      window.setTimeout(() => {
        const label = document.querySelector(`label[for="${problem}"]`)?.textContent?.trim() || problem;
        setError(t("errors.checkField", { field: label, tab: t(`tabs.${fieldTab}`) }));
      }, 80);
      return;
    }
    setSaving(true);
    const form = st.form, flags = st.flags, base = st.base;
    const changed = (k: keyof CompanyForm) => form[k] !== base.form[k];
    const flagChanged = (k: keyof CompanyFlags) => flags[k] !== base.flags[k];
    const intOr = (v: string, dflt: number | null) => (v.trim() ? parseInt(v, 10) : dflt);
    try {
      // 1. Company row: only the fields that changed.
      let finalLogoUrl = form.logo_url;
      if (logoFile) {
        const url = await uploadLogo();
        if (!url) { setSaving(false); return; }
        finalLogoUrl = url;
      }
      const companyPatch: Record<string, string | null> = {};
      if (changed("name")) companyPatch.name = form.name.trim();
      if (logoFile || changed("logo_url")) companyPatch.logo_url = finalLogoUrl || null;
      if (changed("primary_color")) companyPatch.primary_color = form.primary_color;
      if (changed("secondary_color")) companyPatch.secondary_color = form.secondary_color;
      for (const k of ["address", "email", "registration_id", "vat_id"] as const) if (changed(k)) companyPatch[k] = form[k].trim() || null;
      if (Object.keys(companyPatch).length) {
        const { data: rows, error: saveErr } = await supabase.from("companies").update(companyPatch).eq("id", companyId).select("id");
        if (saveErr) throw saveErr;
        if (!rows || rows.length === 0) throw new Error("Failed to save company row.");
      }

      // 2. Company settings: only the fields that changed.
      const settingsPatch: Record<string, string | number | boolean | null> = {};
      if (changed("pickup_time")) settingsPatch.pickup_time = form.pickup_time.trim() || null;
      if (changed("dropoff_time")) settingsPatch.dropoff_time = form.dropoff_time.trim() || null;
      if (changed("final_payment_due_days")) settingsPatch.final_payment_due_days = intOr(form.final_payment_due_days, null);
      if (changed("final_payment_urgent_days")) settingsPatch.final_payment_urgent_days = intOr(form.final_payment_urgent_days, null);
      if (changed("custom_payment_reminder_days")) settingsPatch.custom_payment_reminder_days = intOr(form.custom_payment_reminder_days, 1);
      if (changed("company_timezone")) settingsPatch.company_timezone = form.company_timezone;
      if (changed("pre_arrival_whatsapp_template")) settingsPatch.pre_arrival_whatsapp_template = form.pre_arrival_whatsapp_template.trim() || null;
      if (changed("return_prep_whatsapp_template")) settingsPatch.return_prep_whatsapp_template = form.return_prep_whatsapp_template.trim() || null;
      if (changed("map_link")) settingsPatch.map_link = form.map_link.trim() || null;
      if (changed("contract_pickup_place")) settingsPatch.contract_pickup_place = form.contract_pickup_place.trim().slice(0, 200) || null;
      if (changed("pre_arrival_days_before_pickup")) settingsPatch.pre_arrival_days_before_pickup = intOr(form.pre_arrival_days_before_pickup, 3);
      if (changed("return_prep_days_before_return")) settingsPatch.return_prep_days_before_return = intOr(form.return_prep_days_before_return, 3);
      for (const k of Object.keys(flags) as (keyof CompanyFlags)[]) if (flagChanged(k)) settingsPatch[k] = flags[k];
      if (Object.keys(settingsPatch).length) {
        const { data: rows, error: settingsErr } = await supabase.from("company_settings").update(settingsPatch).eq("id", companyId).select("id");
        if (settingsErr) throw settingsErr;
        if (!rows || rows.length === 0) throw new Error("Failed to save company settings row.");
      }
      const savedForm = { ...form, logo_url: finalLogoUrl };
      setSt((s) => ({ ...s, form: { ...s.form, logo_url: finalLogoUrl }, base: { form: savedForm, flags } }));
      setLogoFile(null); logoFileRef.current = null;
      if (Object.keys(companyPatch).length) await refreshCompany();

      // 3. Every section with unsaved changes (payments, driver limits, ID photos, slot deadline).
      for (const [id, section] of Array.from(sectionsRef.current.entries())) {
        if (!section.dirty) continue;
        const ok = await section.save();
        if (!ok) {
          const sectionTab = SECTION_TAB[id] ?? "company";
          showOnTab(sectionTab, id);
          const heading = document.getElementById(id)?.querySelector("h2")?.textContent?.trim() || id;
          setError(t("errors.sectionNotSaved", { section: heading }));
          return;
        }
      }
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      setError(err.message || t("errors.saveSettingsFailed"));
    } finally {
      setSaving(false);
    }
  };

  // ── Backlog review handlers ───────────────────────────────────────────────

  const openBacklogReview = async () => {
    setBacklogReviewOpen(true);
    setBacklogBookings([]);
    setBacklogDecisions({});
    setBacklogReason('');
    setBacklogResult(null);
    setBacklogError('');
    setBacklogLoading(true);
    try {
      const res = await fetch('/api/staff/admin/backlog-review');
      if (!res.ok) throw new Error(t('systemRecovery.backlogReview.errorLoad'));
      const data = await res.json();
      const bookings: StaleBooking[] = data.bookings ?? [];
      setBacklogBookings(bookings);
      const defaults: Record<string, BacklogAction> = {};
      for (const b of bookings) {
        defaults[b.id] = b.status === 'on_rent' ? 'complete' : 'skip';
      }
      setBacklogDecisions(defaults);
    } catch (err: any) {
      setBacklogError(err.message || t('systemRecovery.backlogReview.errorLoad'));
    } finally {
      setBacklogLoading(false);
    }
  };

  const executeBacklogReview = async () => {
    if (backlogReason.trim().length < 10) return;
    setBacklogExecuting(true);
    setBacklogError('');
    try {
      const decisions = Object.entries(backlogDecisions).map(([id, action]) => ({ id, action }));
      const res = await fetch('/api/staff/admin/backlog-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decisions, reason: backlogReason.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t('systemRecovery.backlogReview.errorSubmit'));
      }
      const data = await res.json();
      setBacklogResult({
        completed: data.closed.completed,
        cancelled: data.closed.cancelled,
        skipped: data.closed.skipped,
        instances: data.instances_closed,
      });
      setBacklogBookings([]);
    } catch (err: any) {
      setBacklogError(err.message || t('systemRecovery.backlogReview.errorSubmit'));
    } finally {
      setBacklogExecuting(false);
    }
  };

  // ── Early return: loading ──────────────────────────────────────────────────

  if (loading) {
    return (
      <PageContainer maxWidth="1400px">
        <div className="surface page-surface">
          <div style={{ textAlign: "center", color: "rgb(var(--muted))" }}>
            {t("loading")}
          </div>
        </div>
      </PageContainer>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────

  return (
    <PageContainer maxWidth="1400px">
      {confirmDialog}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div>
          <BackLink href={`/${locale}/staff`}>{t("navigation.backToDashboard")}</BackLink>
        </div>
      <div className="surface page-surface">
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>

          {/* Page header */}
          <div>
            <h1 style={{ fontSize: "28px", color: "rgb(var(--text))", margin: 0, overflowWrap: "break-word", hyphens: "auto" }}>{t("title")}</h1>
            <p style={{ marginTop: "var(--space-2)", color: "rgb(var(--muted))" }}>
              {isAdmin ? t("description.admin") : t("description.viewer")}
            </p>
            {/* Guest messages page (2026-12-21): everything the guest gets, previewed in one place. */}
            <a href={`/${locale}/staff/settings/messages`} data-testid="company-guest-messages-link"
              style={{ display: "inline-block", marginTop: "var(--space-2)", color: "rgb(var(--brand))", fontWeight: 600, fontSize: "14px" }}>
              {t("guestMessagesLink")} →
            </a>
          </div>

          {/* Tabs: company details, rental rules (incl. sites), reminders, advanced */}
          <div role="tablist" data-testid="company-tabs" style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)", borderBottom: "1px solid rgb(var(--border))", paddingBottom: "var(--space-2)" }}>
            {COMPANY_TABS.filter((k) => k !== 'advanced' || isRealAdmin).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} data-testid={`company-tab-${k}`}
                onClick={() => openTab(k)} data-dirty={dirtyTabs.has(k) ? "true" : "false"}
                className={tab === k ? "btn btn-primary" : "btn btn-secondary"} style={{ fontSize: "14px", padding: "6px 14px" }}>
                {t(`tabs.${k}`)}
                {dirtyTabs.has(k) && <span aria-label={t("tabUnsaved")} title={t("tabUnsaved")} data-testid={`company-tab-dirty-${k}`}> ●</span>}
              </button>
            ))}
          </div>

          <SaveRegistryProvider value={registry}>
          <form onSubmit={handleSubmit} noValidate style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
          {/* Locked until the saved settings are in: typing earlier was overwritten when they arrived. */}
          <fieldset disabled={loading || !settingsLoaded} data-testid="company-form-fields" style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>

            <div data-tab="company" style={tabStyle('company')}>
            {/* Company Information */}
            <div id="company-info">
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.information")}
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
                <div>
                  <label htmlFor="name" className="label">{t("labels.companyName")}</label>
                  <input
                    id="name" name="name" type="text" className="input"
                    placeholder={t("placeholders.companyName")}
                    value={formData.name} onChange={handleChange}
                    required disabled={!isAdmin}
                    style={{ width: "100%", maxWidth: "400px" }}
                  />
                </div>
                <div>
                  <label htmlFor="address" className="label">{t("labels.address")}</label>
                  <textarea
                    id="address" name="address" className="input"
                    placeholder={t("placeholders.address")}
                    value={formData.address} onChange={handleChange}
                    disabled={!isAdmin}
                    rows={3}
                    style={{ width: "100%", maxWidth: "500px", resize: "vertical", fontFamily: "inherit" }}
                  />
                  <p className="helper-text">{t("helpers.addressUsage")}</p>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: "var(--space-4)", maxWidth: "600px" }}>
                  <div>
                    <label htmlFor="email" className="label">{t("labels.companyEmail")}</label>
                    <input
                      id="email" name="email" type="email" className="input"
                      placeholder={t("placeholders.companyEmail")}
                      value={formData.email} onChange={handleChange}
                      disabled={!isAdmin} style={{ width: "100%" }}
                    />
                  </div>
                  <div>
                    <label htmlFor="registration_id" className="label">{t("labels.registrationId")}</label>
                    <input
                      id="registration_id" name="registration_id" type="text" className="input"
                      placeholder={t("placeholders.registrationId")}
                      value={formData.registration_id} onChange={handleChange}
                      disabled={!isAdmin} style={{ width: "100%" }}
                    />
                  </div>
                  <div>
                    <label htmlFor="vat_id" className="label">{t("labels.vatId")}</label>
                    <input
                      id="vat_id" name="vat_id" type="text" className="input"
                      placeholder={t("placeholders.vatId")}
                      value={formData.vat_id} onChange={handleChange}
                      disabled={!isAdmin} style={{ width: "100%" }}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="map_link" className="label">{t("labels.mapLink")}</label>
                  <input
                    id="map_link" name="map_link" type="url" className="input"
                    placeholder={t("placeholders.mapLink")}
                    value={formData.map_link} onChange={handleChange}
                    disabled={!isAdmin} style={{ width: "100%", maxWidth: "500px" }}
                  />
                  <p className="helper-text">{t("helpers.mapLinkUsage")}</p>
                </div>
              </div>
            </div>

            {/* Logo */}
            <div id="company-logo">
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.logo")}
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
                {logoPreview && (
                  <div style={{ width: "200px", height: "80px", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", display: "flex", alignItems: "center", justifyContent: "center", padding: "var(--space-3)", background: "rgb(var(--surface))" }}>
                    <img src={logoPreview} alt={t("preview.logoAlt")} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
                  </div>
                )}
                {isAdmin && (
                  <div>
                    <input type="file" accept="image/png,image/jpeg,image/svg+xml" onChange={handleLogoChange} style={{ display: "none" }} id="logo-upload" />
                    <label htmlFor="logo-upload" className="btn btn-secondary" style={{ cursor: "pointer" }}>
                      {logoPreview ? t("actions.changeLogo") : t("actions.uploadLogo")}
                    </label>
                    <p className="helper-text" style={{ marginTop: "var(--space-2)" }}>{t("helpers.logoRequirements")}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Brand Colours */}
            <div id="brand-colors">
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.brandColors")}
              </h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: "var(--space-4)" }}>
                <div>
                  <label htmlFor="primary_color" className="label">{t("labels.primaryColor")}</label>
                  <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center" }}>
                    <input type="color" id="primary_color" name="primary_color" value={formData.primary_color} onChange={handleChange} disabled={!isAdmin}
                      style={{ width: "60px", height: "44px", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", cursor: isAdmin ? "pointer" : "not-allowed" }} />
                    <input type="text" value={formData.primary_color} onChange={(e) => setFormData({ ...formData, primary_color: e.target.value })} className="input" disabled={!isAdmin} style={{ flex: 1 }} placeholder="#368F8B" />
                  </div>
                  <p className="helper-text">{t("helpers.primaryColorUsage")}</p>
                </div>
                <div>
                  <label htmlFor="secondary_color" className="label">{t("labels.secondaryColor")}</label>
                  <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center" }}>
                    <input type="color" id="secondary_color" name="secondary_color" value={formData.secondary_color} onChange={handleChange} disabled={!isAdmin}
                      style={{ width: "60px", height: "44px", border: "1px solid rgb(var(--border))", borderRadius: "var(--radius)", cursor: isAdmin ? "pointer" : "not-allowed" }} />
                    <input type="text" value={formData.secondary_color} onChange={(e) => setFormData({ ...formData, secondary_color: e.target.value })} className="input" disabled={!isAdmin} style={{ flex: 1 }} placeholder="#BC8235" />
                  </div>
                  <p className="helper-text">{t("helpers.secondaryColorUsage")}</p>
                </div>
              </div>
            </div>

            {/* Preview — directly under Brand Colors */}
            <div>
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-4)", color: "rgb(var(--text))" }}>
                {t("sections.preview")}
              </h2>
              <div className="surface" style={{ padding: "var(--space-6)" }}>
                <div style={{ background: "white", border: "1px solid rgb(var(--border))", padding: "var(--space-4)", borderRadius: "var(--radius)", marginBottom: "var(--space-4)", display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                  {logoPreview && <img src={logoPreview} alt={t("preview.logoInHeader")} style={{ height: "32px", maxWidth: "120px", objectFit: "contain" }} />}
                  <span style={{ color: "rgb(var(--text))", fontWeight: 600 }}>{formData.name || t("placeholders.yourCompany")}</span>
                </div>
                <div style={{ display: "flex", gap: "var(--space-3)", marginBottom: "var(--space-4)", flexWrap: "wrap" }}>
                  <div style={{ padding: "var(--space-3) var(--space-6)", background: formData.primary_color, color: "white", borderRadius: "var(--radius)", fontWeight: 500, fontSize: "15px" }}>
                    {t("preview.primaryButton")}
                  </div>
                  <div style={{ padding: "var(--space-3) var(--space-6)", background: "white", color: formData.primary_color, border: `1px solid ${formData.primary_color}`, borderRadius: "var(--radius)", fontWeight: 500, fontSize: "15px" }}>
                    {t("preview.secondaryButton")}
                  </div>
                </div>
                <div style={{ display: "flex", gap: "var(--space-3)", flexWrap: "wrap" }}>
                  <div style={{ padding: "var(--space-2) var(--space-3)", background: `${formData.primary_color}15`, color: formData.primary_color, borderRadius: "var(--radius)", fontSize: "14px", fontWeight: 500 }}>
                    {t("preview.statusOnRent")}
                  </div>
                  <div style={{ padding: "var(--space-2) var(--space-3)", background: `${formData.secondary_color}15`, color: formData.secondary_color, borderRadius: "var(--radius)", fontSize: "14px", fontWeight: 500 }}>
                    {t("preview.statusNeedsCleaning")}
                  </div>
                </div>
              </div>
            </div>

            </div>

            <div data-tab="rules" style={tabStyle('rules')}>
            <p className="helper-text" data-testid="see-also-pricing-rules" style={{ margin: 0 }}>
              {t("seeAlsoPricing.text")}{" "}
              <a href={`/${locale}/staff/pricing#rules`} style={{ color: "rgb(var(--brand))", fontWeight: 600 }}>{t("seeAlsoPricing.link")}</a>
            </p>
            {/* Pickup & return: the one place for times and place (bookings, widget requests, contracts) */}
            <div id="pickup-return" data-testid="pickup-return" data-loaded={!loading && settingsLoaded ? "true" : "false"}>
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-2)", color: "rgb(var(--text))" }}>
                {t("bookingDefaults.title")}
              </h2>
              <p className="helper-text" style={{ marginBottom: "var(--space-4)" }}>{t("bookingDefaults.help")}</p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: "var(--space-4)" }}>
                <div style={{ gridColumn: "1 / -1" }}>
                  <label htmlFor="contract_pickup_place" className="label">{t("bookingDefaults.placeLabel")}</label>
                  <input
                    id="contract_pickup_place" name="contract_pickup_place" type="text" className="input" maxLength={200}
                    value={formData.contract_pickup_place} onChange={handleChange} data-testid="pickup-place"
                    disabled={!isAdmin} style={{ width: "100%" }}
                  />
                  <p className="helper-text">{t("bookingDefaults.placeHelper")}</p>
                </div>
                <div>
                  <label htmlFor="pickup_time" className="label">{t("bookingDefaults.pickupTimeLabel")}</label>
                  <input
                    id="pickup_time" name="pickup_time" type="time" className="input"
                    value={formData.pickup_time} onChange={handleChange}
                    disabled={!isAdmin} style={{ width: "100%" }}
                  />
                  <p className="helper-text">{t("bookingDefaults.pickupTimeHelper")}</p>
                </div>
                <div>
                  <label htmlFor="dropoff_time" className="label">{t("bookingDefaults.dropoffTimeLabel")}</label>
                  <input
                    id="dropoff_time" name="dropoff_time" type="time" className="input"
                    value={formData.dropoff_time} onChange={handleChange}
                    disabled={!isAdmin} style={{ width: "100%" }}
                  />
                  <p className="helper-text">{t("bookingDefaults.dropoffTimeHelper")}</p>
                </div>
                <div>
                  <label htmlFor="company_timezone" className="label">{t("bookingDefaults.timezoneLabel")}</label>
                  <select
                    id="company_timezone" name="company_timezone" className="input"
                    value={formData.company_timezone}
                    onChange={(e) => setFormData({ ...formData, company_timezone: e.target.value })}
                    disabled={!isAdmin} style={{ width: "100%" }}
                  >
                    {[
                      "UTC",
                      "Europe/London",
                      "Europe/Lisbon",
                      "Europe/Paris",
                      "Europe/Berlin",
                      "Europe/Vienna",
                      "Europe/Prague",
                      "Europe/Bratislava",
                      "Europe/Budapest",
                      "Europe/Warsaw",
                      "Europe/Bucharest",
                      "Europe/Helsinki",
                      "Europe/Athens",
                      "Europe/Istanbul",
                      "America/New_York",
                      "America/Chicago",
                      "America/Denver",
                      "America/Los_Angeles",
                    ].map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                  <p className="helper-text">{t("bookingDefaults.timezoneHelper")}</p>
                </div>
              </div>
            </div>

            {/* Locations (194): pickup sites and one-way prices; saved on their own; next to Pickup & return. */}
            {company?.id && (
              <LocationsSettings companyId={company.id} isAdmin={isAdmin} companyName={formData.name}
                companyAddress={formData.address} pickupPlace={formData.contract_pickup_place} companyMapLink={formData.map_link} />
            )}

            {/* Pickup and return slots for guests (migration 122): saves on its own */}
            {company?.id && <BookingSlotsSection companyId={company.id} isAdmin={isAdmin} />}

            {/* Driver requirements (migration 113): saves on its own */}
            {company?.id && <DriverRequirementsSection companyId={company.id} isAdmin={isAdmin} reloadToken={reloadToken} />}

            {/* ID photo retention (migration 129): saves on its own */}
            {company?.id && <IdPhotoRetentionSection companyId={company.id} isAdmin={isAdmin} />}

            </div>

            <div data-tab="reminders" style={tabStyle('reminders')}>
            {/* E-mails from the company's own address (217): saves on its own */}
            {company?.id && <EmailSenderSettings isAdmin={isAdmin} />}
            {/* Guest payments (migrations 161/162): saves on its own */}
            {company?.id && <PaymentSettings companyId={company.id} isAdmin={isAdmin} onEnabledChange={setPaymentsOn}
              balanceDays={/^\d+$/.test(formData.final_payment_due_days.trim()) ? parseInt(formData.final_payment_due_days, 10) : null}
              payInFullDays={/^\d+$/.test(formData.final_payment_urgent_days.trim()) ? parseInt(formData.final_payment_urgent_days, 10) : null} />}
            {/* Instant booking with a deposit (migration 189): joins the page's one Save */}
            {company?.id && <InstantBookingSettings companyId={company.id} isAdmin={isAdmin} locale={locale} />}

            {/* Reminders */}
            <div id="reminders">
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-2)", color: "rgb(var(--text))" }}>
                {t("reminders.title")}
              </h2>
              <p className="helper-text" style={{ marginBottom: "var(--space-4)" }}>
                {t("reminders.subtitle")}{" "}
                <a href={`/${locale}/staff/settings/messages`} data-testid="reminders-guest-messages-link" style={{ color: "rgb(var(--brand))" }}>
                  {t("reminders.allMessages")}
                </a>
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>

                {/* Balance invoice reminder */}
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                  <div>
                    <label style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", cursor: isAdmin ? "pointer" : "default" }}>
                      <input
                        type="checkbox"
                        checked={finalPaymentRemindersEnabled}
                        onChange={(e) => setFinalPaymentRemindersEnabled(e.target.checked)}
                        disabled={!isAdmin}
                      />
                      <span style={{ fontSize: "14px", fontWeight: 500, color: "rgb(var(--text))" }}>
                        {t("reminders.balanceInvoice.label")}
                      </span>
                    </label>
                    <p className="helper-text" style={{ marginTop: "var(--space-1)", marginLeft: "calc(16px + var(--space-3))" }}>
                      {t.rich("reminders.balanceInvoice.helper", { strong: (chunks) => <strong>{chunks}</strong> })}
                    </p>
                  </div>
                  {(finalPaymentRemindersEnabled || paymentsOn) && (
                    <>
                      <div style={{ marginLeft: "calc(16px + var(--space-3))", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
                        data-testid="reminder-balance-days">
                        {paymentsOn && (
                          <p className="helper-text" data-testid="reminder-balance-payments-note" style={{ margin: 0 }}>
                            {t("reminders.balanceInvoice.paymentsNote")}
                          </p>
                        )}
                        <div>
                          <label htmlFor="final_payment_due_days" className="label">{t("reminders.balanceInvoice.windowLabel")}</label>
                          <input
                            id="final_payment_due_days" name="final_payment_due_days" type="number"
                            min="0" step="1" className="input"
                            placeholder="e.g. 35"
                            value={formData.final_payment_due_days} onChange={handleChange}
                            disabled={!isAdmin} style={{ width: "100%", maxWidth: "160px" }}
                          />
                          <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>
                            {t("reminders.balanceInvoice.windowHelper")}
                          </p>
                        </div>
                        <button type="button" className="btn btn-secondary" data-testid="reminder-balance-more" aria-expanded={!!openFold.balance}
                          onClick={() => toggleFold('balance')} style={{ alignSelf: "flex-start", fontSize: "13px" }}>
                          {t(openFold.balance ? "reminders.fewerOptions" : "reminders.moreOptions")} {openFold.balance ? "▾" : "▸"}
                        </button>
                        {openFold.balance && (<>
                        <div>
                          <label htmlFor="final_payment_urgent_days" className="label">{t("reminders.balanceInvoice.cutoffLabel")}</label>
                          <input
                            id="final_payment_urgent_days" name="final_payment_urgent_days" type="number"
                            min="0" step="1" className="input"
                            placeholder="e.g. 30"
                            value={formData.final_payment_urgent_days} onChange={handleChange}
                            disabled={!isAdmin} style={{ width: "100%", maxWidth: "160px" }}
                          />
                          <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>
                            {t.rich("reminders.balanceInvoice.cutoffHelper", { strong: (chunks) => <strong>{chunks}</strong> })}
                          </p>
                        </div>
                        <p className="helper-text" style={{ fontStyle: "italic" }}>
                          {t("reminders.balanceInvoice.exampleHint")}
                        </p>
                        <div>
                          <label htmlFor="custom_payment_reminder_days" className="label">{t("reminders.balanceInvoice.customWindowLabel")}</label>
                          <input
                            id="custom_payment_reminder_days" name="custom_payment_reminder_days" type="number"
                            min="1" step="1" className="input"
                            placeholder="e.g. 1"
                            value={formData.custom_payment_reminder_days} onChange={handleChange}
                            disabled={!isAdmin} style={{ width: "100%", maxWidth: "160px" }}
                          />
                          <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>
                            {t("reminders.balanceInvoice.customWindowHelper")}
                          </p>
                        </div>
                        </>)}
                      </div>
                    </>
                  )}
                </div>

                {/* Pre-arrival WhatsApp reminder */}
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                  <div>
                    <label style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", cursor: isAdmin ? "pointer" : "default" }}>
                      <input
                        type="checkbox"
                        checked={preArrivalRemindersEnabled}
                        onChange={(e) => setPreArrivalRemindersEnabled(e.target.checked)}
                        disabled={!isAdmin}
                      />
                      <span style={{ fontSize: "14px", fontWeight: 500, color: "rgb(var(--text))" }}>
                        {t("reminders.preArrival.label")}
                      </span>
                    </label>
                    <p className="helper-text" style={{ marginTop: "var(--space-1)", marginLeft: "calc(16px + var(--space-3))" }}>
                      {t("reminders.preArrival.helper")}
                    </p>
                  </div>
                  <div style={{ marginLeft: "calc(16px + var(--space-3))", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div>
                      <label htmlFor="pre_arrival_days_before_pickup" className="label">{t("reminders.preArrival.windowLabel")}</label>
                      <input
                        id="pre_arrival_days_before_pickup" name="pre_arrival_days_before_pickup" type="number"
                        min="0" step="1" className="input"
                        placeholder="3"
                        value={formData.pre_arrival_days_before_pickup} onChange={handleChange}
                        disabled={!isAdmin} style={{ width: "100%", maxWidth: "160px" }}
                      />
                      <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>
                        {t("reminders.preArrival.windowHelper")}
                      </p>
                    </div>
                    <button type="button" className="btn btn-secondary" data-testid="reminder-edit-pre-arrival" aria-expanded={!!openFold.preArrival}
                      onClick={() => toggleFold('preArrival')} style={{ alignSelf: "flex-start", fontSize: "13px" }}>
                      {t("reminders.editMessage")} {openFold.preArrival ? "▾" : "▸"}
                    </button>
                    {openFold.preArrival && (
                    <ReminderMessageEditor id="pre_arrival_template" kind="pre_arrival" label={t("reminders.preArrival.templateLabel")}
                      value={preArrivalTemplate} onChange={setPreArrivalTemplate} disabled={!isAdmin} />
                    )}
                  </div>
                </div>

                {/* Return-prep WhatsApp reminder */}
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                  <div>
                    <label style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", cursor: isAdmin ? "pointer" : "default" }}>
                      <input
                        type="checkbox"
                        checked={returnPrepRemindersEnabled}
                        onChange={(e) => setReturnPrepRemindersEnabled(e.target.checked)}
                        disabled={!isAdmin}
                      />
                      <span style={{ fontSize: "14px", fontWeight: 500, color: "rgb(var(--text))" }}>
                        {t("reminders.returnPrep.label")}
                      </span>
                    </label>
                    <p className="helper-text" style={{ marginTop: "var(--space-1)", marginLeft: "calc(16px + var(--space-3))" }}>
                      {t("reminders.returnPrep.helper")}
                    </p>
                  </div>
                  <div style={{ marginLeft: "calc(16px + var(--space-3))", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                    <div>
                      <label htmlFor="return_prep_days_before_return" className="label">{t("reminders.returnPrep.windowLabel")}</label>
                      <input
                        id="return_prep_days_before_return" name="return_prep_days_before_return" type="number"
                        min="0" step="1" className="input"
                        placeholder="3"
                        value={formData.return_prep_days_before_return} onChange={handleChange}
                        disabled={!isAdmin} style={{ width: "100%", maxWidth: "160px" }}
                      />
                      <p className="helper-text" style={{ marginTop: "var(--space-1)" }}>
                        {t("reminders.returnPrep.windowHelper")}
                      </p>
                    </div>
                    <button type="button" className="btn btn-secondary" data-testid="reminder-edit-return-prep" aria-expanded={!!openFold.returnPrep}
                      onClick={() => toggleFold('returnPrep')} style={{ alignSelf: "flex-start", fontSize: "13px" }}>
                      {t("reminders.editMessage")} {openFold.returnPrep ? "▾" : "▸"}
                    </button>
                    {openFold.returnPrep && (
                    <ReminderMessageEditor id="return_prep_template" kind="return_prep" label={t("reminders.returnPrep.templateLabel")}
                      value={returnPrepTemplate} onChange={setReturnPrepTemplate} disabled={!isAdmin} />
                    )}
                  </div>
                </div>

              </div>
            </div>

            </div>

            {/* Form feedback */}
            {error && (
              <div role="alert" data-testid="company-error" style={{ padding: "var(--space-3) var(--space-4)", background: "rgb(var(--error) / 0.1)", border: "1px solid rgb(var(--error) / 0.3)", borderRadius: "var(--radius)", color: "rgb(var(--error))", fontSize: "14px" }}>
                {error}
              </div>
            )}
            {success && (
              <div role="status" data-testid="company-saved" style={{ padding: "var(--space-3) var(--space-4)", background: "rgb(var(--success) / 0.1)", border: "1px solid rgb(var(--success) / 0.3)", borderRadius: "var(--radius)", color: "rgb(var(--success))", fontSize: "14px" }}>
                {t("success.saved")}
              </div>
            )}

            {isAdmin && (tab === 'company' || tab === 'rules' || tab === 'reminders' || dirty) && (
              <div className="company-save-bar" data-testid="company-save-bar" data-dirty={dirty ? 'true' : 'false'}
                style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)", padding: "var(--space-3) 0",
                  position: "sticky", zIndex: 5, background: "rgb(var(--surface))", borderTop: dirty ? "2px solid rgb(var(--brand))" : "1px solid rgb(var(--border))" }}>
                <button type="submit" className="btn btn-primary" disabled={saving || uploadingLogo}
                  style={{ opacity: saving || uploadingLogo ? 0.6 : 1, cursor: saving || uploadingLogo ? "not-allowed" : "pointer" }}>
                  {saving ? t("actions.saving") : uploadingLogo ? t("actions.uploadingLogo") : t("actions.saveChanges")}
                </button>
                {dirty ? (
                  <>
                    <span data-testid="company-unsaved" style={{ fontSize: "14px", fontWeight: 600, color: "rgb(var(--brand))" }}>{t("unsaved")}</span>
                    <button type="button" className="btn btn-secondary" onClick={() => { skipLeaveWarning.current = true; window.location.reload(); }} data-testid="company-discard">{t("discard")}</button>
                  </>
                ) : (
                  <span style={{ fontSize: "13px", color: "rgb(var(--muted))" }}>{t("saveAllHint")}</span>
                )}
                <style>{`.company-save-bar { bottom: 0; } @media (max-width: 767px) { .company-save-bar { bottom: calc(60px + env(safe-area-inset-bottom)); } }`}</style>
              </div>
            )}
          </fieldset>
          </form>
          </SaveRegistryProvider>

          {/* System Recovery — real admin only (role === 'admin'), outside the settings form: Advanced tab */}
          {isRealAdmin && (
            <div id="recovery" data-tab="advanced" style={tabStyle('advanced')}>
              {/* Export my data (165): company admins only; the component checks the role itself */}
              {company?.id && <DataExportSection companyId={company.id} />}
              <h2 style={{ fontSize: "20px", marginBottom: "var(--space-2)", color: "rgb(var(--text))" }}>
                {t("systemRecovery.title")}
              </h2>
              <p className="helper-text" style={{ marginBottom: "var(--space-4)" }}>
                {t("systemRecovery.description")}
              </p>
              <div style={{
                border: "1px solid rgb(var(--error) / 0.3)",
                borderRadius: "var(--radius)",
                padding: "var(--space-5)",
                background: "rgb(var(--error) / 0.04)",
              }}>
                <h3 style={{ fontSize: "16px", fontWeight: 600, color: "rgb(var(--text))", marginBottom: "var(--space-2)" }}>
                  {t("systemRecovery.backlogReview.title")}
                </h3>
                <p style={{ fontSize: "14px", color: "rgb(var(--muted))", marginBottom: "var(--space-4)", lineHeight: "1.5" }}>
                  {t("systemRecovery.backlogReview.description")}
                </p>
                <button
                  type="button"
                  onClick={openBacklogReview}
                  style={{
                    padding: "var(--space-2) var(--space-4)",
                    background: "rgb(var(--error))",
                    color: "white",
                    border: "none",
                    borderRadius: "var(--radius)",
                    cursor: "pointer",
                    fontSize: "14px",
                    fontWeight: 500,
                  }}
                >
                  {t("systemRecovery.backlogReview.button")}
                </button>
              </div>
            </div>
          )}

        </div>
      </div>
      </div>

      {/* Backlog review modal */}
      {backlogReviewOpen && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget && !backlogExecuting) setBacklogReviewOpen(false);
          }}
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 50,
            display: "flex", alignItems: "center", justifyContent: "center", padding: "var(--space-4)",
          }}
        >
          <div className="surface" style={{
            maxWidth: 680, width: "100%", maxHeight: "calc(90vh / var(--cf-zoom, 1))", // text size A+ zooms the page
            padding: "var(--space-6)",
            display: "flex", flexDirection: "column", gap: "var(--space-4)",
            overflowY: "auto",
          }}>
            <h2 style={{ fontSize: "20px", fontWeight: 700, color: "rgb(var(--text))", margin: 0 }}>
              {t("systemRecovery.backlogReview.modal.title")}
            </h2>

            {/* Loading */}
            {backlogLoading && (
              <p style={{ fontSize: "14px", color: "rgb(var(--muted))", margin: 0 }}>
                {t("systemRecovery.backlogReview.modal.loading")}
              </p>
            )}

            {/* Empty state */}
            {!backlogLoading && !backlogResult && backlogBookings.length === 0 && !backlogError && (
              <p style={{ fontSize: "14px", color: "rgb(var(--muted))", margin: 0 }}>
                {t("systemRecovery.backlogReview.modal.empty")}
              </p>
            )}

            {/* Booking list */}
            {!backlogLoading && !backlogResult && backlogBookings.length > 0 && (
              <>
                {/* Bulk shortcut */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}>
                  <p style={{ fontSize: "13px", color: "rgb(var(--muted))", margin: 0 }}>
                    {t("systemRecovery.backlogReview.modal.listHint")}
                  </p>
                  {backlogBookings.some((b) => b.status === 'on_rent') && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: "13px", whiteSpace: "nowrap" }}
                      onClick={() => {
                        setBacklogDecisions((prev) => {
                          const next = { ...prev };
                          for (const b of backlogBookings) {
                            if (b.status === 'on_rent') next[b.id] = 'complete';
                          }
                          return next;
                        });
                      }}
                    >
                      {t("systemRecovery.backlogReview.modal.markAllOnRentComplete")}
                    </button>
                  )}
                </div>

                {/* Rows */}
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  {backlogBookings.map((b) => {
                    const decision = backlogDecisions[b.id] ?? 'skip';
                    const returnDate = new Date(b.return_at).toLocaleDateString(locale, {
                      day: 'numeric', month: 'short', year: 'numeric',
                    });
                    return (
                      <div key={b.id} style={{
                        border: "1px solid rgb(var(--border))",
                        borderRadius: "var(--radius)",
                        padding: "var(--space-3) var(--space-4)",
                        display: "flex", flexDirection: "column", gap: "var(--space-2)",
                      }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "var(--space-2)", flexWrap: "wrap" }}>
                          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <span style={{ fontSize: "14px", fontWeight: 500, color: "rgb(var(--text))" }}>
                              {b.customer_name ?? '—'}
                            </span>
                            <span style={{ fontSize: "12px", color: "rgb(var(--muted))" }}>
                              {b.vehicle_name ?? '—'} · {t("systemRecovery.backlogReview.modal.returnedLabel")} {returnDate}
                              {b.pending_instances > 0 && (
                                <> · {t("systemRecovery.backlogReview.modal.instancesLabel", { count: b.pending_instances })}</>
                              )}
                            </span>
                          </div>
                          <span style={{
                            fontSize: "11px", fontWeight: 600, padding: "2px 8px",
                            borderRadius: "9999px",
                            background: b.status === 'on_rent'
                              ? "rgb(var(--warning) / 0.15)"
                              : "rgb(var(--muted) / 0.15)",
                            color: b.status === 'on_rent'
                              ? "rgb(var(--warning))"
                              : "rgb(var(--muted))",
                          }}>
                            {b.status}
                          </span>
                        </div>

                        {/* Action selector */}
                        <div style={{ display: "flex", gap: "var(--space-2)" }}>
                          {(['complete', 'cancel', 'skip'] as BacklogAction[]).map((action) => (
                            <button
                              key={action}
                              type="button"
                              onClick={() => setBacklogDecisions((prev) => ({ ...prev, [b.id]: action }))}
                              style={{
                                padding: "var(--space-1) var(--space-3)",
                                fontSize: "12px",
                                fontWeight: 500,
                                borderRadius: "var(--radius)",
                                border: "1px solid",
                                cursor: "pointer",
                                borderColor: decision === action
                                  ? action === 'complete' ? "rgb(var(--success))"
                                    : action === 'cancel' ? "rgb(var(--error))"
                                    : "rgb(var(--border))"
                                  : "rgb(var(--border))",
                                background: decision === action
                                  ? action === 'complete' ? "rgb(var(--success) / 0.12)"
                                    : action === 'cancel' ? "rgb(var(--error) / 0.12)"
                                    : "rgb(var(--muted) / 0.12)"
                                  : "transparent",
                                color: decision === action
                                  ? action === 'complete' ? "rgb(var(--success))"
                                    : action === 'cancel' ? "rgb(var(--error))"
                                    : "rgb(var(--muted))"
                                  : "rgb(var(--muted))",
                              }}
                            >
                              {t(`systemRecovery.backlogReview.modal.action_${action}`)}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Reason */}
                {Object.values(backlogDecisions).some((a) => a !== 'skip') && (
                  <div>
                    <label className="label">{t("systemRecovery.backlogReview.modal.reasonLabel")}</label>
                    <textarea
                      className="input"
                      placeholder={t("systemRecovery.backlogReview.modal.reasonPlaceholder")}
                      value={backlogReason}
                      onChange={(e) => setBacklogReason(e.target.value)}
                      rows={3}
                      style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
                    />
                    {backlogReason.trim().length > 0 && backlogReason.trim().length < 10 && (
                      <p style={{ fontSize: "12px", color: "rgb(var(--error))", marginTop: "var(--space-1)" }}>
                        {t("systemRecovery.backlogReview.modal.reasonMinLength")}
                      </p>
                    )}
                    <p style={{ fontSize: "12px", color: "rgb(var(--muted))", marginTop: "var(--space-1)", fontStyle: "italic" }}>
                      {t("systemRecovery.backlogReview.modal.warning")}
                    </p>
                  </div>
                )}
              </>
            )}

            {/* Success */}
            {backlogResult && (
              <p style={{ fontSize: "14px", color: "rgb(var(--success))", margin: 0 }}>
                {t("systemRecovery.backlogReview.modal.success", {
                  completed: backlogResult.completed,
                  cancelled: backlogResult.cancelled,
                  skipped: backlogResult.skipped,
                  instances: backlogResult.instances,
                })}
              </p>
            )}

            {/* Error */}
            {backlogError && (
              <div style={{
                padding: "var(--space-3) var(--space-4)",
                background: "rgb(var(--error) / 0.1)",
                border: "1px solid rgb(var(--error) / 0.3)",
                borderRadius: "var(--radius)",
                color: "rgb(var(--error))",
                fontSize: "14px",
              }}>
                {backlogError}
              </div>
            )}

            {/* Footer */}
            <div style={{ display: "flex", gap: "var(--space-3)", justifyContent: "flex-end", paddingTop: "var(--space-2)" }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setBacklogReviewOpen(false)}
                disabled={backlogExecuting}
              >
                {backlogResult
                  ? t("systemRecovery.backlogReview.modal.close")
                  : t("systemRecovery.backlogReview.modal.cancel")}
              </button>
              {!backlogResult && backlogBookings.length > 0 &&
               Object.values(backlogDecisions).some((a) => a !== 'skip') && (
                <button
                  type="button"
                  onClick={executeBacklogReview}
                  disabled={backlogExecuting || backlogReason.trim().length < 10}
                  style={{
                    padding: "var(--space-2) var(--space-4)",
                    background: (backlogExecuting || backlogReason.trim().length < 10)
                      ? "rgb(var(--error) / 0.45)"
                      : "rgb(var(--error))",
                    color: "white",
                    border: "none",
                    borderRadius: "var(--radius)",
                    cursor: (backlogExecuting || backlogReason.trim().length < 10)
                      ? "not-allowed"
                      : "pointer",
                    fontSize: "14px",
                    fontWeight: 500,
                  }}
                >
                  {backlogExecuting
                    ? t("systemRecovery.backlogReview.modal.submitting")
                    : t("systemRecovery.backlogReview.modal.submit")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

    </PageContainer>
  );
}
