// Item 5: the ready-made WhatsApp messages for the pre-arrival and return-prep reminders.
// Shown on Company → Reminders when the company has not written its own, and used by Operations
// when it sends one, so what staff see there is what the guest gets. {placeholders} are filled by
// replaceTemplatePlaceholders; dates are used (not "tomorrow") because the reminder window is days.

export type ReminderKind = 'pre_arrival' | 'return_prep'

const DEFAULTS: Record<string, Record<ReminderKind, string>> = {
  en: {
    pre_arrival: 'Hello {customer_name}, your {vehicle_name} is ready for pickup on {pickup_date}. Everything you need (time, address, what to bring) is on your trip page: {guest_link}\nSee you soon!',
    return_prep: 'Hello {customer_name}, a quick reminder that your {vehicle_name} is due back on {return_date}. How to return it (time, fuel, emptying the tanks) is on your trip page: {guest_link}\nSafe travels!',
  },
  de: {
    pre_arrival: 'Hallo {customer_name}, Ihr {vehicle_name} steht am {pickup_date} zur Abholung bereit. Alles Wichtige (Uhrzeit, Adresse, was Sie mitbringen sollten) finden Sie auf Ihrer Reiseseite: {guest_link}\nBis bald!',
    return_prep: 'Hallo {customer_name}, eine kurze Erinnerung: Ihr {vehicle_name} wird am {return_date} zurückgegeben. Wie die Rückgabe abläuft (Uhrzeit, Tanken, Tanks leeren), steht auf Ihrer Reiseseite: {guest_link}\nGute Fahrt!',
  },
  sk: {
    pre_arrival: 'Dobrý deň {customer_name}, váš {vehicle_name} bude pripravený na prevzatie {pickup_date}. Všetko potrebné (čas, adresa, čo si priniesť) nájdete na stránke vašej cesty: {guest_link}\nTešíme sa na vás!',
    return_prep: 'Dobrý deň {customer_name}, pripomíname, že {vehicle_name} vraciate {return_date}. Ako prebieha vrátenie (čas, palivo, vyprázdnenie nádrží) nájdete na stránke vašej cesty: {guest_link}\nŠťastnú cestu!',
  },
  pl: {
    pre_arrival: 'Dzień dobry {customer_name}, Twój {vehicle_name} będzie gotowy do odbioru {pickup_date}. Wszystko, czego potrzebujesz (godzina, adres, co zabrać), jest na stronie Twojej podróży: {guest_link}\nDo zobaczenia!',
    return_prep: 'Dzień dobry {customer_name}, przypominamy, że {vehicle_name} wraca do nas {return_date}. Jak wygląda zwrot (godzina, paliwo, opróżnienie zbiorników), znajdziesz na stronie Twojej podróży: {guest_link}\nSzerokiej drogi!',
  },
  cs: {
    pre_arrival: 'Dobrý den {customer_name}, váš {vehicle_name} bude připraven k převzetí {pickup_date}. Vše potřebné (čas, adresa, co si vzít s sebou) najdete na stránce vaší cesty: {guest_link}\nTěšíme se na vás!',
    return_prep: 'Dobrý den {customer_name}, připomínáme, že {vehicle_name} vracíte {return_date}. Jak probíhá vrácení (čas, palivo, vyprázdnění nádrží) najdete na stránce vaší cesty: {guest_link}\nŠťastnou cestu!',
  },
}

export function defaultReminderMessage(kind: ReminderKind, locale: string): string {
  return (DEFAULTS[(locale || 'en').slice(0, 2).toLowerCase()] ?? DEFAULTS.en)[kind]
}

/** The company's own message, or the ready-made one when it left the box empty. */
export function reminderMessage(own: string | null | undefined, kind: ReminderKind, locale: string): string {
  return own && own.trim() ? own : defaultReminderMessage(kind, locale)
}

/** Placeholders staff can insert with a button (key → filled in per booking). */
export const REMINDER_PLACEHOLDERS = ['customer_name', 'vehicle_name', 'pickup_date', 'return_date', 'guest_link', 'booking_code', 'map_link'] as const
