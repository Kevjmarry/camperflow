import { createServerClient } from "@supabase/ssr";
import { NextResponse, NextRequest } from "next/server";

const SUPPORTED_LOCALES = ["en", "de"] as const;
type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

function isSupportedLocale(value: string | undefined | null): value is SupportedLocale {
  return value === "en" || value === "de";
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // 1) Locale from URL (wins)
  const firstSegment = pathname.split("/")[1] || "";
  const localeFromPath = isSupportedLocale(firstSegment) ? firstSegment : null;

  // 2) Locale from cookie (fallback)
  const cookieLocaleRaw = request.cookies.get("NEXT_LOCALE")?.value ?? null;
  const cookieLocale = isSupportedLocale(cookieLocaleRaw) ? cookieLocaleRaw : null;

  // 3) Active locale
  const activeLocale: SupportedLocale = localeFromPath ?? cookieLocale ?? "en";

  // 4) Force next-intl locale header from activeLocale
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-next-intl-locale", activeLocale);
  // Speed (Kevin 2026-12-24): tells the root layout this is the booking widget, so it sends only the
  // widget's texts and leaves out the app-only parts (install banner, offline worker).
  const isWidget = /^\/(?:[a-z]{2}\/)?widget\//.test(pathname);
  requestHeaders.delete("x-cf-zone");
  if (isWidget) requestHeaders.set("x-cf-zone", "widget");

  let response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  // 5) If URL has /en or /de, sync cookie to match
  if (localeFromPath && cookieLocale !== localeFromPath) {
    response.cookies.set("NEXT_LOCALE", localeFromPath, { path: "/" });
  }

  // 6) Base path for auth checks (strip leading /{locale})
  let basePath = pathname;
  if (localeFromPath) {
    basePath = pathname.slice(localeFromPath.length + 1); // remove "/en" or "/de"
    if (!basePath.startsWith("/")) basePath = "/" + basePath;
    if (basePath === "") basePath = "/";
  }

  // Speed (Kevin 2026-12-24): the public booking widget needs no login check at all.
  if (isWidget) return response;

  // Supabase server client in middleware context
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
        set(name: string, value: string, options: any) {
          response.cookies.set({ name, value, ...options });
        },
        remove(name: string, options: any) {
          response.cookies.set({ name, value: "", ...options });
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // The staff check is needed only for staff pages, and not for the menu's link preloads (the page
  // itself and the database still check when it is really opened). Speed, Kevin 2026-12-24.
  const staffArea = basePath === "/staff" || basePath.startsWith("/staff/");
  const prefetch = request.headers.get("next-router-prefetch") === "1" || request.headers.get("purpose") === "prefetch";
  let isStaff = false;
  if (user && staffArea && prefetch && basePath !== "/staff/login") {
    isStaff = true; // preload only: no redirect decision is made from it
  } else if (user && staffArea) {
    const { data: staffProfile } = await supabase
      .from("staff_profiles")
      .select("role, active")
      .eq("auth_user_id", user.id)
      .maybeSingle();

    isStaff =
      staffProfile !== null &&
      staffProfile.active === true &&
      (staffProfile.role === "staff" || staffProfile.role === "admin");

    // Launch security (226): a member switched off on the Team page is signed out on their next
    // staff page (ends their login's refresh tokens; the database already refuses them).
    if (staffProfile && staffProfile.active !== true) {
      await supabase.auth.signOut().catch(() => undefined);
    }
  }

  // A redirect must carry the cookies Supabase set or cleared above: when a stale login's refresh
  // fails, the session cookie is cleared on `response`; without this the browser keeps the dead
  // cookie and every visit fails (and logs) the same refresh again.
  const redirectTo = (path: string) => {
    const r = NextResponse.redirect(new URL(path, request.url));
    for (const c of response.cookies.getAll()) r.cookies.set(c);
    return r;
  };

  // Staff login page logic (locale-safe)
  if (basePath === "/staff/login") {
    // Back from a sign-up confirmation link (?confirmed / ?confirm): stay, even when another account
    // is still signed in on this device, so the page can say so and offer to sign out.
    const fromConfirm = request.nextUrl.searchParams.has("confirmed") || request.nextUrl.searchParams.has("confirm");
    if (user && isStaff && !fromConfirm) {
      return redirectTo(`/${activeLocale}/staff`);
    }
    return response;
  }

  // Protect all staff routes except login
  const isStaffRoute =
  (basePath === "/staff" || basePath.startsWith("/staff/")) &&
  basePath !== "/staff/login" &&
  basePath !== "/staff/reset" &&
  // The invite link is opened before the invitee has a session (the page signs them in).
  basePath !== "/staff/invite/accept" &&
  basePath !== "/staff/signup";
  if (isStaffRoute) {
    if (!user || !isStaff) {
      return redirectTo(`/${activeLocale}/`);
    }
  }

  return response;
}

export const config = {
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
