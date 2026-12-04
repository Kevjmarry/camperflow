// Digital contracts, tablet signing (PR C2): what the renter reads on the tablet, in the contract's
// language (the staff screens use the staff member's own language). The consent text is stored with
// the signature and printed on the evidence page, so it says exactly what the renter agreed to.

type Locale = 'sk' | 'cs' | 'en' | 'de' | 'pl'

interface GuestText {
  readTitle: string
  readHelp: string
  openPdf: string
  signTitle: string
  name: string
  signHere: string
  clear: string
  consent: (p: { title: string; version: number; booking: string }) => string
  handBack: string
}

const T: Record<Locale, GuestText> = {
  sk: {
    readTitle: 'Prečítajte si zmluvu',
    readHelp: 'Toto je presne text, ktorý podpíšete. Môžete si ho otvoriť aj ako PDF.',
    openPdf: 'Otvoriť ako PDF',
    signTitle: 'Podpis nájomcu',
    name: 'Vaše meno',
    signHere: 'Podpíšte sa sem prstom alebo perom',
    clear: 'Vymazať',
    consent: ({ title, version, booking }) =>
      `Prečítal(a) som si nájomnú zmluvu „${title}“ (verzia ${version}) k rezervácii ${booking} vrátane podmienok prenájmu a súhlasím s jej elektronickým podpisom. Beriem na vedomie, že môj podpis na tomto zariadení má rovnaký účinok ako vlastnoručný podpis a podpísanú zmluvu dostanem e-mailom.`,
    handBack: 'Ďakujeme. Podajte, prosím, zariadenie späť pracovníkovi.',
  },
  cs: {
    readTitle: 'Přečtěte si smlouvu',
    readHelp: 'Toto je přesně text, který podepíšete. Můžete si ho otevřít i jako PDF.',
    openPdf: 'Otevřít jako PDF',
    signTitle: 'Podpis nájemce',
    name: 'Vaše jméno',
    signHere: 'Podepište se sem prstem nebo perem',
    clear: 'Smazat',
    consent: ({ title, version, booking }) =>
      `Přečetl(a) jsem si nájemní smlouvu „${title}“ (verze ${version}) k rezervaci ${booking} včetně podmínek pronájmu a souhlasím s jejím elektronickým podpisem. Beru na vědomí, že můj podpis na tomto zařízení má stejný účinek jako vlastnoruční podpis a podepsanou smlouvu obdržím e-mailem.`,
    handBack: 'Děkujeme. Podejte prosím zařízení zpět pracovníkovi.',
  },
  en: {
    readTitle: 'Read the contract',
    readHelp: 'This is exactly the text you will sign. You can also open it as a PDF.',
    openPdf: 'Open as PDF',
    signTitle: 'Renter signature',
    name: 'Your name',
    signHere: 'Sign here with your finger or a pen',
    clear: 'Clear',
    consent: ({ title, version, booking }) =>
      `I have read the rental contract "${title}" (version ${version}) for booking ${booking}, including the rental terms, and I agree to sign it electronically. I understand that my signature on this device has the same effect as a handwritten signature, and that I will receive the signed contract by e-mail.`,
    handBack: 'Thank you. Please hand the device back to the staff member.',
  },
  de: {
    readTitle: 'Bitte lesen Sie den Vertrag',
    readHelp: 'Dies ist genau der Text, den Sie unterschreiben. Sie können ihn auch als PDF öffnen.',
    openPdf: 'Als PDF öffnen',
    signTitle: 'Unterschrift des Mieters',
    name: 'Ihr Name',
    signHere: 'Unterschreiben Sie hier mit dem Finger oder einem Stift',
    clear: 'Löschen',
    consent: ({ title, version, booking }) =>
      `Ich habe den Mietvertrag „${title}“ (Version ${version}) zur Buchung ${booking} einschließlich der Mietbedingungen gelesen und bin mit seiner elektronischen Unterzeichnung einverstanden. Mir ist bekannt, dass meine Unterschrift auf diesem Gerät dieselbe Wirkung hat wie eine handschriftliche Unterschrift und dass ich den unterschriebenen Vertrag per E-Mail erhalte.`,
    handBack: 'Vielen Dank. Bitte geben Sie das Gerät dem Mitarbeiter zurück.',
  },
  pl: {
    readTitle: 'Przeczytaj umowę',
    readHelp: 'To dokładnie ten tekst, który podpiszesz. Możesz go też otworzyć jako PDF.',
    openPdf: 'Otwórz jako PDF',
    signTitle: 'Podpis najemcy',
    name: 'Imię i nazwisko',
    signHere: 'Podpisz się tutaj palcem lub rysikiem',
    clear: 'Wyczyść',
    consent: ({ title, version, booking }) =>
      `Przeczytałem(-am) umowę najmu „${title}” (wersja ${version}) do rezerwacji ${booking} wraz z warunkami najmu i zgadzam się na jej podpisanie elektroniczne. Rozumiem, że mój podpis na tym urządzeniu ma taki sam skutek jak podpis własnoręczny oraz że podpisaną umowę otrzymam e-mailem.`,
    handBack: 'Dziękujemy. Prosimy oddać urządzenie pracownikowi.',
  },
}

export function guestText(locale: string): GuestText {
  return T[(locale in T ? locale : 'en') as Locale]
}
