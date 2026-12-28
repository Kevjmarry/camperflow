// Payment QR codes for bank transfers (guest payments part 1). Pure text payloads; drawing the
// code is left to the `qrcode` library.
//   EUR → EPC QR ("SEPA credit transfer", scanned by banking apps across the euro area)
//   CZK → QR Platba (SPAYD, Czech banks)
//   PLN → Polish bank QR (ZBP format)
// Any other currency: no QR, the guest types the IBAN.

export interface QrInput {
  iban: string
  bic?: string | null
  name: string
  amount: number
  currency: string
  reference: string   // e.g. "BK-20270601-ABCD PF-2027-0001"
}

export const cleanIban = (iban: string) => iban.replace(/\s+/g, '').toUpperCase()

/** Basic IBAN check (country, length, mod-97). */
export function isValidIban(raw: string | null | undefined): boolean {
  if (!raw) return false
  const iban = cleanIban(raw)
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false
  const moved = iban.slice(4) + iban.slice(0, 4)
  const digits = moved.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))
  let rem = 0
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97
  return rem === 1
}

const cut = (s: string, n: number) => s.replace(/[\r\n|*]+/g, ' ').trim().slice(0, n)
const amount2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2)

/** EPC069-12 (version 002): BIC optional. */
export function epcPayload(i: QrInput): string {
  return [
    'BCD', '002', '1', 'SCT',
    (i.bic ?? '').replace(/\s+/g, '').toUpperCase(),
    cut(i.name, 70),
    cleanIban(i.iban),
    `EUR${amount2(i.amount)}`,
    '',            // purpose
    '',            // structured reference (not used)
    cut(i.reference, 140),
  ].join('\n')
}

/** Czech QR Platba (SPAYD 1.0). */
export function spaydPayload(i: QrInput): string {
  return ['SPD', '1.0', `ACC:${cleanIban(i.iban)}`, `AM:${amount2(i.amount)}`, 'CC:CZK', `MSG:${cut(i.reference, 60)}`].join('*')
}

/** Polish bank QR (ZBP): |PL|account|amount in grosze (6 digits)|name|title||| */
export function plPayload(i: QrInput): string {
  const account = cleanIban(i.iban).replace(/^PL/, '')
  const grosze = String(Math.round(i.amount * 100)).padStart(6, '0')
  return ['', 'PL', account, grosze, cut(i.name, 20), cut(i.reference, 32), '', '', ''].join('|')
}

/** The QR text for a payment, or null when there is no standard for the currency (or no valid IBAN). */
export function paymentQrPayload(i: QrInput): string | null {
  if (!isValidIban(i.iban) || !(i.amount > 0)) return null
  const c = i.currency.toUpperCase()
  if (c === 'EUR') return epcPayload(i)
  if (c === 'CZK') return spaydPayload(i)
  // ZBP's amount field holds 6 digits of grosze: 9 999,99 zł at most; above that, no QR (IBAN only).
  if (c === 'PLN' && cleanIban(i.iban).startsWith('PL')) return Math.round(i.amount * 100) < 1_000_000 ? plPayload(i) : null
  return null
}

/** IBAN in groups of four, as printed on invoices. */
export const formatIban = (iban: string) => cleanIban(iban).replace(/(.{4})/g, '$1 ').trim()
