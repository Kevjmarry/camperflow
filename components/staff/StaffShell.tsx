"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useParams, useRouter } from "next/navigation";
import StaffNav from "@/components/staff/StaffNav";
import StaffMobileHeader from "@/components/staff/StaffMobileHeader";
import MobileBottomNav from "@/components/staff/MobileBottomNav";
import { useTheme } from "@/contexts/ThemeContext";
import SecureIdPhotos from "@/components/staff/SecureIdPhotos";
import BillingBanner from "@/components/staff/BillingBanner";
import SupportBanner from "@/components/staff/SupportBanner";
import SetupHelpConsent from "@/components/staff/SetupHelpConsent";
import SetupStepBanner from "@/components/staff/SetupStepBanner";
import PageHelper from "@/components/staff/helper/PageHelper";
import SetupGate from "@/components/staff/SetupGate";
import { applyTextSize, readTextSize } from "@/lib/ui/textSize";

const AUTH_PATHS = ["/staff/login", "/staff/reset", "/staff/invite/accept"];

// Pages reachable without core_operations_access
const CORE_EXEMPT_SEGMENTS = ["/staff/addons", "/staff/company"];

export default function StaffShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { locale } = useParams<{ locale: string }>();
  const router = useRouter();
  const { company, loading } = useTheme();

  const isAuthPage = AUTH_PATHS.some((p) => pathname?.endsWith(p));

  useEffect(() => {
    if (loading) return;
    if (company?.core_operations_access !== false) return;
    if (isAuthPage) return;

    const isExempt = CORE_EXEMPT_SEGMENTS.some(
      (seg) => pathname?.endsWith(seg) || pathname?.includes(seg + "/")
    );
    if (!isExempt) {
      router.replace(`/${locale}/staff/addons`);
    }
  }, [loading, company?.core_operations_access, pathname, isAuthPage, locale, router]);

  // Text size (A−/A+) applies to the staff app only: set it here, take it off when leaving.
  useEffect(() => {
    applyTextSize(readTextSize());
    return () => applyTextSize(null);
  }, []);

  return (
    <div data-zone="staff" style={{ display: "contents" }}>
      {!isAuthPage && <StaffMobileHeader />}
      {!isAuthPage && <StaffNav />}
      {!isAuthPage && <SecureIdPhotos />}
      {!isAuthPage && <SupportBanner />}
      {!isAuthPage && <SetupHelpConsent />}
      {!isAuthPage && <BillingBanner />}
      {!isAuthPage && <Suspense fallback={null}><SetupStepBanner /></Suspense>}
      {isAuthPage ? children : <SetupGate>{children}</SetupGate>}
      {!isAuthPage && <MobileBottomNav />}
      {!isAuthPage && <PageHelper />}
    </div>
  );
}
