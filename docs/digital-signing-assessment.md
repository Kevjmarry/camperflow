# Native tablet signing of rental contracts: legal check and implementation proposal

Status: **proposal for approval**. No code, database or production changes have been made.
Date: 2026-12-04. Scope: CamperFlow, all companies; Epic Travel s.r.o. (Slovakia) as the first user.

This is a technical assessment based on the official texts we could read. It is not legal advice. Where
the law is unclear it says so and gives a safe default, so that development does not wait for a lawyer.

---

## 1. Legal basis: verified

| Claim | Verified? | Source |
|---|---|---|
| An electronic signature cannot be refused legal effect or admissibility as evidence only because it is electronic or not qualified. | **Yes** | eIDAS Reg. (EU) 910/2014 art. 25(1); definition of an electronic signature in art. 3(10) |
| Only a *qualified* signature (QES) automatically equals a handwritten one. | **Yes** | eIDAS art. 25(2) |
| Slovak written form (§ 40(4) OZ): preserved for electronic acts that "umožňujú zachytenie obsahu právneho úkonu a určenie osoby, ktorá právny úkon urobila"; and **always** preserved with a "zaručený" (= qualified, § 17(2)(a) zákon 272/2016) electronic signature. | **Yes** (wording quoted by NBÚ) | Občiansky zákonník § 40(3), (4); zákon č. 272/2016 Z. z. § 17(2)(a) |
| NBÚ's (non-binding) view: to be *sure* written form is kept, use a QES. | **Yes** | NBÚ, "Aký elektronický podpis je dostatočný…" (methodical guidance, section IV says it is not binding) |
| An ordinary rental of a movable thing to a consumer (OZ § 721 ff.) needs **no** written form, so it can be concluded electronically, or even orally. | **Yes** (general rule; no form requirement in §§ 721–723) | Občiansky zákonník; podnikajte.sk summary |
| New Civil Code (zákon č. 260/2026 Z. z.) applies from **1 July 2027**. It states an explicit principle of informality, says e-mail satisfies written form, and presumes contracts valid. Leases signed from 1 July 2027 fall under the new code; earlier ones stay under the old one. | **Yes, from secondary sources** (statute text not yet checked) | novyobcianskyzakonnik.sk; Havel & Partners NOZ pages; podnikajte.sk |

**Conclusion.** A QES is **not** generally required for campervan rental contracts. A simple electronic
signature on a tablet is legally effective and admissible. Its strength in a dispute depends on the
evidence kept with it: who signed, what they saw, when, and proof the document was not changed. Section 4
covers that evidence.

## 2. Real obstacles (each with its source)

1. **Epic's own VZP (contractual, not statutory). This is the main blocker for Epic.**
   - VZP **12.8** requires the individual contract "v listinnej podobe v dvoch rovnopisoch a vlastnoručne podpisuje oboma stranami".
   - **3.8** refers to 12.8.
   - **12.3** requires a "písomný dodatok podpísaný oboma stranami" for changes.
   - Under OZ § 40(2), a form the parties agreed must be kept. As long as 12.8 stays, a tablet-only contract does not follow the parties' own agreement.
   - **Fix:** publish a new VZP version with a changed 12.8. Draft wording is in section 6. Contract template clauses 7.2/7.4 need the same change.
2. **B2B rentals (company renters).**
   - Between businesses, the Obchodný zákonník applies (§ 261). The "zmluva o nájme dopravného prostriedku" is in §§ 630–637 ObZ.
   - Several practitioner sources say this contract **requires written form**. We could not read the statute text to confirm it.
   - If it does, a tablet signature keeps written form only under the *first* sentence of § 40(4): content captured and signer identified. It does not get the automatic "always" of a QES, so it could be challenged.
   - **Safe default:** allow the company to choose "tablet" or "paper" separately for company renters (setting in section 5). The company template also gets a clause in which both parties expressly agree to electronic form and simple electronic signatures.
   - From 1 July 2027 the new code's informality principle reduces this risk for contracts signed after that date.
3. **Nothing else found** that forbids tablet signing of B2C rental contracts. Consumer law (zákon č. 108/2024 Z. z.) needs the information and a copy on a **durable medium** ("trvanlivé médium"); a PDF sent by e-mail meets that.

## 3. Mandatory vs. recommended

**Mandatory (law or the company's own terms)**
- The contract content must be fixed and readable before signing, and the signer must be identifiable (§ 40(4) first sentence).
- The renter gets a copy on a durable medium. The signed PDF goes by e-mail straight away, with paper on request (zákon 108/2024; VZP 3.5 / 12.7 logic).
- The accepted VZP version must be part of the contract and kept (VZP 3.5, 12.7). We already record this in `terms_acceptances` (migration 105).
- The company's own VZP must allow electronic form (section 2, item 1).
- GDPR:
  - Lawful basis: contract performance (art. 6(1)(b)), plus legitimate interest in evidence (art. 6(1)(f)).
  - Tell people how signing works: the privacy notice must mention it.
  - Store the signature **image only**. Pen speed, pressure and timing are biometric data (art. 4(14), art. 9) and are **not** collected.

**Recommended evidentiary safeguards (no QES, no provider, no subscription)**

| Safeguard | Why |
|---|---|
| Staff check the photo ID and driving licence on site and record that they did: document type, last 4 digits, the staff member's name, the time. | Ties the signature to a verified person; this is what a court looks for. |
| The renter sees the full final contract on the tablet before signing, and must tick a consent box ("I have read the contract and VZP version X and agree to sign electronically"). | Proves consent and that the signer saw what they signed. |
| Hash the exact PDF shown (SHA-256) *before* signing; hash the final signed PDF *after*. Store both. | Detects any later change to the document. |
| An audit page added to the PDF: signer names, roles, times (server clock), IP, device, ID check, both hashes, VZP version, contract id. | Self-contained evidence in the document itself. |
| Signed PDFs are write-once: no update or delete in storage; a signed contract row is locked; corrections only by voiding and re-signing (both logged). | Integrity and a clear history. |
| Append-only event log (`contract_events`): created, viewed, signed, emailed, voided. | Timeline of what happened. |
| The e-mail to the renter is sent from the company address and logged. | An independent copy the company cannot change. |
| *Optional, free:* an RFC 3161 timestamp of the final hash, and/or a PAdES seal with a company-held certificate. | Stronger proof of when; can be added later without changing the flow. |

## 4. What CamperFlow already has

| Piece | Status | Reuse |
|---|---|---|
| Templates, field filling, PDF rendering with signature images (`lib/contracts/*`, pdf-lib + Noto Sans) | Built (#40) | **As is.** Add an audit page and record the hash of the PDF before signing. |
| `contracts`, `contract_signatures`, `contract_events` (107): RLS by company; `signed` needs `pdf_path` + `pdf_sha256`; one open contract per booking; void flow | Built | **Yes.** Add the consent and ID-check fields. |
| Private bucket `booking-documents` with company/booking/contract folders | Built (107) | **Yes.** Confirm that signed files cannot be overwritten or deleted. |
| `start_contract` / `save_contract_draft` / `sign_contract` / `void_contract` RPCs, company-checked | Built | Extend `sign_contract` with the new evidence fields. |
| Online check-in: renter, drivers, ID number (106) | Built (#39) | Pre-fills the contract; staff confirm the ID on site. |
| Accepted VZP version per booking (`terms_acceptances`, 105) | Built | Goes into the contract and the audit page. |
| Resend e-mail, Vercel env set up | Built | Sends the signed PDF. |
| Signature pad UI, tablet signing screen, audit page, paper mode | **Missing** | PR C (section 5). |

## 5. Implementation proposal (PR C, split in 3)

**C1: database and server (migration 109 + rollback)**
- `company_settings.contract_signing_mode`: `tablet` | `paper`, for individual renters.
- `company_settings.contract_signing_mode_company`: the same, for company renters. The default for both is `tablet`; Epic stays on `paper` until its VZP 12.8 changes.
- `contract_signatures`:
  - add `consent_text`, `consent_at`, `presign_sha256`
  - add `id_document_type`, `id_document_last4`, `id_checked_by`
  - add `method` (`tablet` | `paper_scan`)
- `contract_events`: add `viewed` and `consented`.
- A trigger that locks signed contracts and signatures.
- Storage: no update or delete on signed files.
- An API route that does the work (session-scoped, company-checked, no service-role key):
  1. renders the final PDF with the audit page
  2. hashes it
  3. uploads it
  4. calls `sign_contract`
  5. e-mails the renter
- The driver age rule moves to migration **110**.

**C2: tablet signing at handover**
- A step in the handover checklist: Contract. It opens a full-screen review: the scrollable contract, prices to confirm, and the template's `ask.*` questions for staff to answer.
- ID check: staff tick that it was checked and enter the document type and last 4 digits.
- Renter: consent tick → signature pad (finger or stylus; Clear / Done) → name confirmed.
- Staff signature (staff name pre-filled).
- The signed PDF is shown and e-mailed; the contract status shows on the booking and in Operations.
- Works on the tablet sizes we test (Pixel 7, iPhone 13, desktop).

**C3: paper mode and follow-ups**
- Paper mode: print two copies, then photograph the signed pages. They are stored privately and the contract shows "signed (paper)".
- Resend / download a signed contract.
- Void and re-sign, with a reason.
- E2E tests for every path, in Alpine demo only.

Rough size: C1 25%, C2 50%, C3 25% of PR C. Each PR comes with Playwright tests on both mobile projects and desktop.

## 6. Draft VZP 12.8 wording (for the company to publish as a new version)

> **12.8** Tieto VZP upravujú všeobecné práva a povinnosti pri prenájme obytných vozidiel. Konkrétne údaje o
> nájomcovi, vozidle, období prenájmu, cene a kaucii sú v individuálnej nájomnej zmluve. Individuálna nájomná
> zmluva sa uzatvára pri prevzatí vozidla v elektronickej podobe; obe strany ju podpisujú vlastnoručným podpisom
> na dotykovej obrazovke zariadenia prenajímateľa po overení totožnosti nájomcu. Zmluvné strany sa výslovne
> dohodli na tejto forme uzavretia zmluvy. Nájomca dostane podpísanú zmluvu vo formáte PDF e-mailom bez
> zbytočného odkladu a na požiadanie aj v listinnej podobe. Na žiadosť nájomcu alebo podľa rozhodnutia
> prenajímateľa možno zmluvu vyhotoviť aj v listinnej podobe a podpísať vlastnoručne. Ak sa výslovne dohodnuté
> ustanovenie individuálnej nájomnej zmluvy líši od VZP, má prednosť, ak zákon neustanovuje inak.

Also:
- In **12.3**, allow amendments "v listinnej podobe alebo elektronicky podpísané oboma stranami podľa bodu 12.8".
- In **3.8**, keep the reference to 12.8.
- In the contract templates (7.2 / 7.4), replace "listinná podoba / vlastnoručný podpis" with the same text.
- Separately: in the SK VZP, 6.15 and 6.16 come before 6.14; renumber them.

## 7. Open points (none blocks development)

- Read the text of ObZ §§ 630–637 to confirm the B2B written-form question. The safe default (a per-renter-type setting) covers it either way.
- Read zákon 260/2026 Z. z. (new Civil Code) on electronic form before 1 July 2027, and update templates if useful.
- Retention period for signed contracts. Proposal: 10 years, in line with accounting records (zákon o účtovníctve), configurable per company.

### Sources
- [NBÚ – Aký elektronický podpis je dostatočný, aby bola zachovaná písomná forma (§ 40(4) OZ)](https://www.nbu.gov.sk/data/files/619_aky-elektronicky-podpis-je-dostatocny-aby-bola-zachovana-pisomna-forma-pravneho-ukonu-v-zmysle-%C2%A7404-obcianskeho-zakonnika.pdf)
- [Občiansky zákonník § 40 (Beck-online)](https://app.beck-online.sk/bo/chapterview-document.seam?documentId=pj5f6mjzgy2f6nbqfzygc4tbm5zgczrngq3daljwgu)
- [Zákon č. 108/2024 Z. z. o ochrane spotrebiteľa (Slov-Lex)](https://static.slov-lex.sk/pdf/SK/ZZ/2024/108/ZZ_2024_108.pdf)
- [Nový Občiansky zákonník (zákon 260/2026 Z. z.)](https://www.novyobcianskyzakonnik.sk/)
- [Havel & Partners – Nový Občiansky zákonník 2027](https://noz.havelpartners.sk/)
- [podnikajte.sk – Nový Občiansky zákonník od 1. 7. 2027](https://www.podnikajte.sk/pripravovane-zmeny-v-legislative/novy-obciansky-zakonnik-planovane-zmeny-od-1-7-2027)
- [Nájom dopravného prostriedku: Občiansky vs. Obchodný zákonník](https://ddadsstornala.sk/aktuality/zmluva-o-najme-dopravneho-prostriedku-obchod-obcan/)
- [Zelený delfín – Elektronický podpis (written form not only via QES)](https://zelenydelfin.sk/elektronicky-podpis-pri-financnom-sprostredkovani-v-slovenskej-republike/)
