"use client";

import { useRouter } from "next/navigation";
import { use, FormEvent, useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { InstallBanner } from "@/components/InstallBanner";
import { locales, type Locale, defaultLocale } from "@/i18n";
import { guestQuery } from "@/lib/guest/guestAccess";

export default function AppEntryPage({ params }: { params: Promise<{ locale: string }> }) {
  const router = useRouter();
  const { locale: rawLocale } = use(params);
  const locale: Locale = locales.includes(rawLocale as Locale) ? (rawLocale as Locale) : defaultLocale;
  const [bookingCode, setBookingCode] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestLookupFailed, setGuestLookupFailed] = useState(false);
  const [guestLookupBusy, setGuestLookupBusy] = useState(false);
  const [staffOffline, setStaffOffline] = useState(false);
  const t = useTranslations("entry");

  const supabase = createClient();

  useEffect(() => {
    const hash = window.location.hash;
    if (hash && hash.includes("access_token")) {
      (async () => {
        await supabase.auth.getSession();
        window.history.replaceState(null, "", `/${locale}`);
        router.replace(`/${locale}/staff/login`);
      })();
    } else {
      // Works offline — session is stored in localStorage by @supabase/ssr
      supabase.auth.getSession().then(({ data: { session } }) => {
        if (session) {
          router.replace(`/${locale}/staff/operations`);
        }
      });
    }
  }, [locale, router, supabase]);

  // A guest booking opens only with its secret token (migration 086). Without the link,
  // booking number + the booking's email look the token up (migration 088).
  const handleGuestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const code = bookingCode.trim();
    const email = guestEmail.trim();
    if (!code || !email || guestLookupBusy) return;
    setGuestLookupBusy(true);
    setGuestLookupFailed(false);
    const { data, error } = await supabase.rpc("get_guest_access_token", { p_code: code, p_email: email });
    setGuestLookupBusy(false);
    if (error || typeof data !== "string" || !data) {
      setGuestLookupFailed(true);
      return;
    }
    router.replace(`/${locale}/guest?${guestQuery(code, data)}`);
  };

  const handleStaffLogin = () => {
    if (!navigator.onLine) {
      setStaffOffline(true);
      return;
    }
    setStaffOffline(false);
    router.push(`/${locale}/staff/login`);
  };

  const handleLocaleChange = (newLocale: Locale) => {
    router.push(`/${newLocale}`);
  };

  return (
    <>
    <InstallBanner />
    <div className="min-h-screen flex flex-col">
      <header style={{ borderBottom: "1px solid rgb(var(--border))" }}>
        <div className="container">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              height: "64px",
            }}
          >
            <div
              style={{
                fontWeight: 600,
                fontSize: "18px",
                color: "rgb(var(--text))",
              }}
            >
              {t("appName")}
            </div>

            <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
              {locales.map((loc) => (
                <button
                  key={loc}
                  onClick={() => handleLocaleChange(loc)}
                  style={{
                    padding: "var(--space-1) var(--space-3)",
                    fontSize: "14px",
                    fontWeight: locale === loc ? 600 : 400,
                    color: locale === loc ? "rgb(var(--primary))" : "rgb(var(--muted))",
                    border: "none",
                    borderRadius: "var(--radius)",
                    background: locale === loc ? "rgb(var(--primary) / 0.1)" : "transparent",
                    cursor: "pointer",
                    transition: "all 0.2s",
                  }}
                >
                  {loc.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "var(--space-6) 0",
        }}
      >
        <div style={{ width: "100%", maxWidth: "480px", padding: "0 var(--space-4)" }}>
          <div className="surface" style={{ padding: "var(--space-8)" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)", width: "100%" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", width: "100%" }}>
                <div style={{ textAlign: "center" }}>
                  <h2 style={{ fontSize: "24px", marginBottom: "var(--space-2)", color: "rgb(var(--text))" }}>
                    {t("guest.title")}
                  </h2>
                  <p style={{ fontSize: "15px", color: "rgb(var(--muted))" }}>{t("guest.description")}</p>
                </div>

                <form
                  onSubmit={handleGuestSubmit}
                  style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", width: "100%" }}
                >
                  <div style={{ width: "100%" }}>
                    <label htmlFor="bookingCode" className="label" style={{ textAlign: "center" }}>
                      {t("guest.bookingCodeLabel")}
                    </label>
                    <input
                      id="bookingCode"
                      type="text"
                      className="input"
                      placeholder={t("guest.bookingCodePlaceholder")}
                      value={bookingCode}
                      onChange={(e) => setBookingCode(e.target.value)}
                      autoComplete="off"
                      autoFocus
                      style={{ width: "100%" }}
                    />
                    <p className="helper-text" style={{ textAlign: "center" }}>
                      {t("guest.bookingCodeHelp")}
                    </p>
                  </div>

                  <div style={{ width: "100%" }}>
                    <label htmlFor="guestEmail" className="label" style={{ textAlign: "center" }}>
                      {t("guest.emailLabel")}
                    </label>
                    <input
                      id="guestEmail"
                      type="email"
                      className="input"
                      placeholder={t("guest.emailPlaceholder")}
                      value={guestEmail}
                      onChange={(e) => setGuestEmail(e.target.value)}
                      autoComplete="email"
                      style={{ width: "100%" }}
                    />
                  </div>

                  {guestLookupFailed && (
                    <p role="alert" className="helper-text" style={{ textAlign: "center", color: "rgb(var(--danger))" }}>
                      {t("guest.notFound")}
                    </p>
                  )}

                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={guestLookupBusy}
                    style={{ width: "100%", maxWidth: "100%", boxSizing: "border-box" }}
                  >
                    {t("guest.continue")}
                  </button>
                </form>
              </div>

              <div className="divider">
                <span>{t("divider.or")}</span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", width: "100%" }}>
                <div style={{ textAlign: "center" }}>
                  <h3 style={{ fontSize: "18px", marginBottom: "var(--space-2)", color: "rgb(var(--text))" }}>
                    {t("staff.title")}
                  </h3>
                  <p style={{ fontSize: "15px", color: "rgb(var(--muted))" }}>{t("staff.description")}</p>
                </div>

                <button
                  onClick={handleStaffLogin}
                  className="btn btn-secondary"
                  style={{ width: "100%", maxWidth: "100%", boxSizing: "border-box" }}
                >
                  {t("staff.login")}
                </button>
                {staffOffline && (
                  <p style={{ textAlign: "center", fontSize: "13px", color: "rgb(var(--error, 220 38 38))", margin: 0 }}>
                    {t("staff.offlineError")}
                  </p>
                )}
                <p style={{ textAlign: "center", fontSize: "14px", color: "rgb(var(--muted))", margin: 0 }}>
                  {t("signup.cta")}{" "}
                  <a
                    href={`/${locale}/signup`}
                    style={{ color: "rgb(var(--brand))", textDecoration: "underline" }}
                  >
                    {t("signup.link")}
                  </a>
                </p>
              </div>
            </div>
          </div>

          <p style={{ textAlign: "center", marginTop: "var(--space-6)", fontSize: "13px", color: "rgb(var(--muted))" }}>
            {t("footer.legal")}
          </p>
        </div>
      </main>
    </div>
    </>
  );
}
