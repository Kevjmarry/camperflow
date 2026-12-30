import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "../globals.css";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { InstallBanner } from "@/components/InstallBanner";
import { ServiceWorkerRegistration } from "@/components/ServiceWorkerRegistration";
import { OfflineBadge } from "@/components/OfflineBadge";
import SeasonalSnow from "@/components/SeasonalSnow";
import { locales } from "@/i18n";

const inter = Inter({ subsets: ["latin"] });

// Every namespace the booking widget's components read (components/widget, components/address).
const WIDGET_NAMESPACES = ["widget", "address", "holdTime"];

export const viewport: Viewport = {
  themeColor: "#2563eb",
};

export const metadata: Metadata = {
  title: "CamperFlow",
  description: "Campervan rental operations management",
  manifest: "/manifest.json",
  icons: {
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "CamperFlow",
  },
  other: {
    "mobile-web-app-capable": "yes",
    // Kevin 2026-12-29: ask AI tools not to train on or reuse the pages and pictures (see app/robots.ts).
    robots: "noai, noimageai",
  },
};

export default async function RootLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;

  if (!locales.includes(locale as any)) {
    notFound();
  }

  const allMessages = await getMessages({ locale });
  // Speed (Kevin 2026-12-24): inside the booking widget (set by proxy.ts) only the widget's texts
  // go to the browser, not the whole app's, and the app-only parts stay out.
  const widget = (await headers()).get("x-cf-zone") === "widget";
  const messages = widget
    ? Object.fromEntries(WIDGET_NAMESPACES.filter((k) => k in allMessages).map((k) => [k, allMessages[k]]))
    : allMessages;

  return (
    <html lang={locale} suppressHydrationWarning>
      <body className={inter.className}>
        <NextIntlClientProvider locale={locale} messages={messages}>
          <ThemeProvider>{children}</ThemeProvider>
          {!widget && <InstallBanner />}
          {!widget && <ServiceWorkerRegistration />}
          {!widget && <OfflineBadge />}
          {!widget && <SeasonalSnow />}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
