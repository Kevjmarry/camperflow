// Root layout for the redirect-only pages (/ and /guest). They redirect on the
// server before anything renders; Next.js 16.5+ still requires every page to
// have a root layout. The app's real root layout is app/[locale]/layout.tsx.
export default function RedirectsRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
