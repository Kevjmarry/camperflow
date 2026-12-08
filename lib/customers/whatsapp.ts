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
