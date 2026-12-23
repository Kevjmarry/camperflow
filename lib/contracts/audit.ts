import { renderParts, type EmailParts, type OwnTemplate } from '@/lib/guestMessages/templates'
// Digital contracts (migration 109): the signing-evidence page added to a signed contract, and the
// e-mail that sends the signed PDF to the renter, in the contract's language.

export type AuditLocale = 'sk' | 'cs' | 'en' | 'de' | 'pl'

const L = {
  sk: {
    title: 'Záznam o elektronickom podpise',
    contract: 'Zmluva', template: 'Šablóna zmluvy', terms: 'Verzia VZP', renter: 'Nájomca (podpísal)',
    idCheck: 'Overenie totožnosti', checkedBy: 'overil', consent: 'Súhlas nájomcu', staff: 'Za prenajímateľa podpísal',
    signedAt: 'Podpísané (čas servera)', device: 'Zariadenie', ip: 'IP adresa',
    presign: 'Odtlačok (SHA-256) zmluvy zobrazenej pred podpisom', method: 'Spôsob podpisu',
    methodTablet: 'Vlastnoručný podpis na dotykovej obrazovke zariadenia prenajímateľa',
    note: 'Podpísaný dokument bol odoslaný nájomcovi e-mailom. Odtlačok podpísaného súboru je uložený u prenajímateľa.',
    docs: { id_card: 'občiansky preukaz', passport: 'cestovný pas', driving_licence: 'vodičský preukaz', other: 'iný doklad' },
    mailSubject: 'Vaša podpísaná nájomná zmluva – {booking}',
    mailBody: 'Dobrý deň {name},\n\nv prílohe posielame Vašu podpísanú nájomnú zmluvu k rezervácii {booking}.\n\nS pozdravom\n{company}',
  },
  cs: {
    title: 'Záznam o elektronickém podpisu',
    contract: 'Smlouva', template: 'Šablona smlouvy', terms: 'Verze VOP', renter: 'Nájemce (podepsal)',
    idCheck: 'Ověření totožnosti', checkedBy: 'ověřil', consent: 'Souhlas nájemce', staff: 'Za pronajímatele podepsal',
    signedAt: 'Podepsáno (čas serveru)', device: 'Zařízení', ip: 'IP adresa',
    presign: 'Otisk (SHA-256) smlouvy zobrazené před podpisem', method: 'Způsob podpisu',
    methodTablet: 'Vlastnoruční podpis na dotykové obrazovce zařízení pronajímatele',
    note: 'Podepsaný dokument byl odeslán nájemci e-mailem. Otisk podepsaného souboru je uložen u pronajímatele.',
    docs: { id_card: 'občanský průkaz', passport: 'cestovní pas', driving_licence: 'řidičský průkaz', other: 'jiný doklad' },
    mailSubject: 'Vaše podepsaná nájemní smlouva – {booking}',
    mailBody: 'Dobrý den {name},\n\nv příloze posíláme Vaši podepsanou nájemní smlouvu k rezervaci {booking}.\n\nS pozdravem\n{company}',
  },
  en: {
    title: 'Electronic signature record',
    contract: 'Contract', template: 'Contract template', terms: 'Terms & conditions version', renter: 'Renter (signed)',
    idCheck: 'Identity check', checkedBy: 'checked by', consent: 'Renter consent', staff: 'Signed for the company by',
    signedAt: 'Signed (server time)', device: 'Device', ip: 'IP address',
    presign: 'Fingerprint (SHA-256) of the contract shown before signing', method: 'Signing method',
    methodTablet: 'Handwritten signature on the touch screen of the company’s device',
    note: 'The signed document was e-mailed to the renter. The fingerprint of the signed file is kept by the company.',
    docs: { id_card: 'ID card', passport: 'passport', driving_licence: 'driving licence', other: 'other document' },
    mailSubject: 'Your signed rental contract – {booking}',
    mailBody: 'Hello {name},\n\nattached is your signed rental contract for booking {booking}.\n\nKind regards\n{company}',
  },
  de: {
    title: 'Protokoll der elektronischen Unterschrift',
    contract: 'Vertrag', template: 'Vertragsvorlage', terms: 'AGB-Version', renter: 'Mieter (unterschrieben)',
    idCheck: 'Identitätsprüfung', checkedBy: 'geprüft von', consent: 'Zustimmung des Mieters', staff: 'Für den Vermieter unterschrieben von',
    signedAt: 'Unterschrieben (Serverzeit)', device: 'Gerät', ip: 'IP-Adresse',
    presign: 'Prüfsumme (SHA-256) des vor der Unterschrift angezeigten Vertrags', method: 'Art der Unterschrift',
    methodTablet: 'Handschriftliche Unterschrift auf dem Touchscreen des Geräts des Vermieters',
    note: 'Das unterschriebene Dokument wurde dem Mieter per E-Mail gesendet. Die Prüfsumme der unterschriebenen Datei wird beim Vermieter gespeichert.',
    docs: { id_card: 'Personalausweis', passport: 'Reisepass', driving_licence: 'Führerschein', other: 'anderes Dokument' },
    mailSubject: 'Ihr unterschriebener Mietvertrag – {booking}',
    mailBody: 'Hallo {name},\n\nim Anhang finden Sie Ihren unterschriebenen Mietvertrag zur Buchung {booking}.\n\nMit freundlichen Grüßen\n{company}',
  },
  pl: {
    title: 'Zapis podpisu elektronicznego',
    contract: 'Umowa', template: 'Szablon umowy', terms: 'Wersja regulaminu', renter: 'Najemca (podpisał)',
    idCheck: 'Weryfikacja tożsamości', checkedBy: 'zweryfikował', consent: 'Zgoda najemcy', staff: 'W imieniu wynajmującego podpisał',
    signedAt: 'Podpisano (czas serwera)', device: 'Urządzenie', ip: 'Adres IP',
    presign: 'Skrót (SHA-256) umowy wyświetlonej przed podpisem', method: 'Sposób podpisu',
    methodTablet: 'Własnoręczny podpis na ekranie dotykowym urządzenia wynajmującego',
    note: 'Podpisany dokument został wysłany najemcy e-mailem. Skrót podpisanego pliku jest przechowywany przez wynajmującego.',
    docs: { id_card: 'dowód osobisty', passport: 'paszport', driving_licence: 'prawo jazdy', other: 'inny dokument' },
    mailSubject: 'Twoja podpisana umowa najmu – {booking}',
    mailBody: 'Dzień dobry {name},\n\nw załączniku przesyłamy podpisaną umowę najmu do rezerwacji {booking}.\n\nZ pozdrowieniami\n{company}',
  },
} as const

export const ID_DOCUMENT_TYPES = ['id_card', 'passport', 'driving_licence', 'other'] as const
export type IdDocumentType = (typeof ID_DOCUMENT_TYPES)[number]

export function auditLocale(locale: string): AuditLocale {
  return (['sk', 'cs', 'en', 'de', 'pl'] as const).includes(locale as AuditLocale) ? (locale as AuditLocale) : 'en'
}

const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? '')

export interface AuditFacts {
  locale: string
  timeZone: string
  contractId: string
  bookingNumber: string
  templateTitle: string
  templateVersion: number
  termsVersion: string | null
  renterName: string
  idDocumentType: IdDocumentType
  idDocumentLast4: string
  staffName: string
  consentText: string
  signedAt: Date
  ip: string | null
  userAgent: string | null
  presignSha256: string
}

export function auditPage(f: AuditFacts): { title: string; rows: [string, string][] } {
  const t = L[auditLocale(f.locale)]
  let when: string
  try {
    when = f.signedAt.toLocaleString(f.locale, { dateStyle: 'medium', timeStyle: 'medium', timeZone: f.timeZone, timeZoneName: 'short' })
  } catch {
    when = f.signedAt.toISOString()
  }
  return {
    title: t.title,
    rows: [
      [t.contract, `${f.bookingNumber} · ${f.contractId}`],
      [t.template, `${f.templateTitle} (v${f.templateVersion})`],
      [t.terms, f.termsVersion || '—'],
      [t.renter, f.renterName],
      [t.idCheck, `${t.docs[f.idDocumentType]} ···${f.idDocumentLast4} · ${t.checkedBy} ${f.staffName}`],
      [t.consent, f.consentText],
      [t.staff, f.staffName],
      [t.method, t.methodTablet],
      [t.signedAt, when],
      [t.device, f.userAgent || '—'],
      [t.ip, f.ip || '—'],
      [t.presign, f.presignSha256],
      ['', t.note],
    ],
  }
}

/** The signed-contract e-mail as a template (whole-e-mail editor, 211): all of it is the company's
 *  to rewrite; the contract PDF is attached by the sender. */
export function signedContractParts(locale: string, v: { name: string; booking: string; company: string }): EmailParts {
  const t = L[auditLocale(locale)]
  const ph = { name: '{customer_name}', booking: '{booking_code}', company: '{company_name}' }
  return {
    key: 'contract_copy', locale, subject: fill(t.mailSubject, ph), body: fill(t.mailBody, ph),
    values: { customer_name: v.name, booking_code: v.booking, company_name: v.company }, blocks: {},
  }
}

export function signedContractEmail(locale: string, v: { name: string; booking: string; company: string }, own?: OwnTemplate) {
  return renderParts(signedContractParts(locale, v), own)
}
