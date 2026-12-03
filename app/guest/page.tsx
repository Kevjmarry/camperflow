import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { readGuestToken, guestBookingArgs, guestQuery } from '@/lib/guest/guestAccess';
import { locales, type Locale } from '@/i18n';

type GuestLocale = Locale;
const GUEST_FALLBACK_LOCALE: GuestLocale = 'sk';

interface BookingCompany {
  company_id: string | null;
}

export default async function GuestRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; token?: string }>;
}) {
  const { code: codeRaw, token: tokenRaw } = await searchParams;
  const token = readGuestToken(tokenRaw);
  const code = decodeURIComponent(codeRaw || '').trim();

  let locale: GuestLocale = GUEST_FALLBACK_LOCALE;

  if (code) {
    try {
      const supabase = await createClient();

      const { data: booking } = await supabase
        .rpc('get_guest_booking', guestBookingArgs(code, token))
        .maybeSingle<BookingCompany>();

      if (booking?.company_id) {
        const { data: settings } = await supabase
          .from('company_settings')
          .select('default_guest_language')
          .eq('id', booking.company_id)
          .single();

        const lang = settings?.default_guest_language;
        if (lang && (locales as readonly string[]).includes(lang)) {
          locale = lang as GuestLocale;
        }
      }
    } catch {
      // Use fallback locale
    }
  }

  redirect(code ? `/${locale}/guest?${guestQuery(code, token)}` : `/${locale}/guest`);
}
