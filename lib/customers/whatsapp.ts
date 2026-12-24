// WhatsApp click-to-chat link (https://wa.me/<number>?text=...). Opens the staff member's own
// WhatsApp with the chat and a ready message; nothing is sent by CamperFlow.
// The number must carry its country code (+421..., 00421...): we never guess a country.
export function whatsappLink(phone: string | null | undefined, text?: string): string | null {
  if (!phone) return null;
  const compact = phone.trim().replace(/[\s().-]/g, "");
  let digits: string;
  if (compact.startsWith("+")) digits = compact.slice(1);
  else if (compact.startsWith("00")) digits = compact.slice(2);
  else return null;
  if (!/^\d{8,15}$/.test(digits)) return null;
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

/** 216: a full international phone number, stored clean as "+<digits>" (8 to 15 digits).
 *  Accepts spaces, dots, dashes, brackets and a leading 00. Anything else (no country code) is null. */
export function cleanPhone(phone: string | null | undefined): string | null {
  const link = whatsappLink(phone);
  return link ? `+${link.slice("https://wa.me/".length)}` : null;
}

/** 153: what CamperFlow knows about a booking's WhatsApp. Staff's "WhatsApp opt-in" on the booking
 *  wins; otherwise the guest's online check-in answer; otherwise unknown (null). When the guest
 *  confirmed WhatsApp in check-in, chats go to the check-in phone number they confirmed. */
export function bookingWhatsApp(
  bookingPhone: string | null | undefined,
  staffMeta: Record<string, unknown> | null | undefined,
  renter: { phone?: string | null; phone_on_whatsapp?: boolean | null } | null | undefined,
): { phone: string | null; whatsapp: boolean | null } {
  const optin = staffMeta?.whatsapp_optin;
  const whatsapp = typeof optin === "boolean" ? optin : renter?.phone_on_whatsapp ?? null;
  const phone = renter?.phone_on_whatsapp === true && renter.phone ? renter.phone : bookingPhone ?? null;
  return { phone, whatsapp };
}

/** 153: which message buttons a reminder shows. WhatsApp yes → only "Send on WhatsApp";
 *  no → only "Copy message"; unknown → both. No usable international number → only "Copy". */
export function reminderButtons(phone: string | null | undefined, whatsapp: boolean | null | undefined): { copy: boolean; whatsapp: boolean } {
  const wa = whatsapp !== false && whatsappLink(phone) !== null;
  return { copy: !(wa && whatsapp === true), whatsapp: wa };
}
