# Digital booking-to-handover flow: plan

Status: plan only, nothing built. Written 2026-12-04.
Scope: every rental company on CamperFlow (multi-tenant, white-label). Epic Travel's VZP and two contract types (individual and company) are the first real templates.

The flow:

1. The guest books in the widget on the company's website.
2. They accept that company's terms (VZP).
3. They sign the rental contract digitally.
4. They upload ID and driving licence for every driver before pickup.
5. Staff record photos and damage at handover and return.
6. Everything ends up in one evidence package per booking.

> Legal points below are an engineering summary, not legal advice. Items marked **⚖ check with lawyer** need a Slovak lawyer's confirmation before launch.

---

## 1. What already exists (reuse map)

| Area | What is there today | Verdict |
|---|---|---|
| **Booking widget** | The `/[locale]/widget/[companyId]` iframe, an embed snippet with auto-height (PR #30), the availability calendar, prices and extras/packages (093–098), and the request-to-book form. The form goes through `submit_booking_request` (anon definer, rate limits, overlap guard, 097). Emails go to the company and the guest (Resend). The staff Requests inbox confirms a request into a normal booking (099). It is all gated by the `online_booking` add-on (101). | **Reuse.** T&C acceptance goes into this form, and the confirmation step creates the contract. |
| **Guest portal** | `/[locale]/guest/*` (booking, pickup, return, help, FAQ, emergency, feedback), company branding and 5 languages. Access is booking code + secret token (`get_guest_booking(code, token)`, 086–088), or code + email (`get_guest_access_token`). Guests are **anonymous**; there is no account. | **Reuse.** The guest signs the contract and uploads documents here. Every new guest action needs a token-checked definer function. |
| **Guest checklists / content** | Guest checklist templates. Per-company guest content in `company_settings` (text columns plus `guest_content_i18n` JSONB, 032a), edited in Staff → Guest content. | **Pattern only.** Fine for short texts, but not for legal documents, which need versions, hashes and an audit trail. Legal documents get their own table. |
| **Handover/return evidence** | Checklist photos are uploaded to bucket `checklist-evidence` at `companyId/bookingId_surname/type/group/…jpg`. Photo groups are `general`, `damage` and `id`. Paths are stored in `bookings.staff_metadata` (`handover_evidence_photos`, `return_evidence_photos`). The completion lock (080) makes answers immutable after completion, with append-only extra evidence in `checklist_completion_activity`. Guests see general/damage photos only (081). | **Reuse** for vehicle photos and damage. Extend for guest-added photos (optional). |
| **Evidence PDF + ZIP** | `/api/staff/bookings/[id]/evidence-pdf` (pdf-lib + fontkit) and `/evidence-zip`. Contents: booking info, checklist completion, late/express handover, odometer, handover and return photos. | **Extend** into the final package: add the contract, the T&C acceptance record, the driver list and a hash page. |
| **PDF tooling** | `pdf-lib` and `@pdf-lib/fontkit` (with Unicode fonts for Slovak characters) are already used. | **Reuse** to render contracts and T&C PDFs. |
| **Email** | Resend (`EMAIL_FROM`, `RESEND_API_KEY`). Request, confirm and decline emails exist (`lib/booking/requestEmails.ts`, `answerEmail.ts`). | **Reuse.** Add attachments (T&C PDF, signed contract). |
| **Stripe** | Used for CamperFlow's own SaaS billing only (subscriptions, webhooks, billing portal). There are **no guest payments or deposits**. Deposits are tracked manually in checklist items. | **Missing** for guests. Out of scope here; listed as a later option. |
| **i18n / branding** | next-intl with en/de/sk/pl/cs, and per-company logo, colours and guest languages (075). | **Reuse.** Legal documents are stored per language. |
| **Push notifications** | PRs #32/#34 (staff pushes). | **Reuse** for "contract signed", "documents uploaded" and "documents missing before pickup". |
| **Storage buckets** | `checklist-evidence` (**public**), `company-logos` (public), `staff-photos`. | **Needs a fix first.** See the risk below. |

### ⚠ Found during discovery: evidence storage is not private

Migration 022 created `checklist-evidence` as a **public bucket**. Anyone who has a photo's URL can open it without logging in, and that includes the `id` photo group (ID documents photographed at handover). Paths contain the company id, the booking id and the guest's surname, so they are hard to guess but not secret. They also appear in PDFs, ZIPs and browser history.

Its upload, update and delete policies check `auth.jwt() -> 'user_metadata' ->> 'role' = 'staff'`. **`user_metadata` can be changed by the signed-in user themself.** So any account that can sign in can mark itself "staff" and then write to or delete from any company's folder. Today every account is a staff account, so the realistic risk is one company's staff touching another company's files. That still breaks tenant isolation.

This must be fixed **before** we store ID cards and licences (Phase 0). It is also worth fixing on its own, whether or not this project goes ahead.

---

## 2. Gaps (what is missing)

1. **Versioned legal documents per company.** That means T&Cs (VZP) and contract templates, per language and per variant (individual / company). Each version needs a hash and a publish date.
2. **T&C acceptance records.** Which exact version was accepted, by whom, when, from which IP and browser, and proof that a copy was emailed.
3. **Contracts.** Each one rendered from a template with booking data, signed by the guest (and optionally countersigned by staff), with an audit trail and a tamper-evident hash.
4. **Drivers.** Today a booking has one customer (name, email, phone). There is no list of drivers.
5. **Guest documents.** ID and licence per driver, in **private** storage, with consent, staff verification, a retention period and automatic deletion.
6. **Guest write access.** The guest portal is read-only today. Signing and uploading need token-checked write paths.
7. **The final package.** One PDF with contract, terms acceptance, protocol and photos, plus a hash page.

---

## 3. Architecture

### 3.1 Data model (all tables carry `company_id` and have RLS)

```
legal_documents        one row per published version
  id, company_id, kind ('terms' | 'contract' | 'privacy'),
  variant ('individual' | 'company' | null), locale, version (int),
  title, source_pdf_path (terms: the company's own PDF),
  template_body (contracts: text with {{merge_fields}}),
  sha256, published_at, retired_at, created_by
  UNIQUE (company_id, kind, variant, locale, version)
  -- a published version is immutable (trigger), like the completion lock in 080

terms_acceptances
  id, company_id, booking_request_id?, booking_id?, legal_document_id,
  document_sha256, guest_email, guest_name, locale,
  accepted_at, ip, user_agent, emailed_at, email_message_id

contracts
  id, company_id, booking_id, legal_document_id (template version),
  variant, status ('draft' | 'sent' | 'signed' | 'countersigned' | 'void'),
  rendered_pdf_path, rendered_sha256,
  signed_pdf_path, signed_sha256,
  sent_at, signed_at, countersigned_at, voided_at, void_reason

contract_signatures
  id, company_id, contract_id, signer_role ('guest' | 'staff'),
  signer_name, signer_email, method ('typed' | 'drawn'),
  signature_image_path?, otp_channel ('email' | 'sms'), otp_verified_at,
  ip, user_agent, signed_at

contract_events        append-only audit trail (no update/delete for anyone)
  id, company_id, contract_id, event ('created' | 'sent' | 'opened' | 'otp_sent' |
  'otp_ok' | 'signed' | 'countersigned' | 'voided' | 'downloaded'),
  at, ip, user_agent, detail jsonb

booking_drivers
  id, company_id, booking_id, is_main, full_name, email, phone,
  date_of_birth?, licence_number?, licence_country?, licence_expiry?,
  verified_by, verified_at

guest_documents
  id, company_id, booking_id, driver_id,
  kind ('id_front' | 'id_back' | 'licence_front' | 'licence_back'),
  storage_path (private bucket), sha256, consent_id,
  uploaded_at, verified_by, verified_at, delete_after, deleted_at

guest_consents
  id, company_id, booking_id, driver_id?, purpose ('id_copy' | 'licence_copy' | 'photos'),
  text_version, granted_at, ip, user_agent, withdrawn_at
```

- **Storage:** a new **private** bucket, `booking-documents`, for T&C copies, contracts, signatures and guest documents. Paths are always `company_id/booking_id/...`, so the storage policies can check the company. Reading is only through short-lived signed URLs.
- **Guest access** follows the existing pattern: anon-callable definer functions that take `(booking_code, token)` and check the token. Examples: `guest_get_contract`, `guest_sign_contract`, `guest_add_driver`, `guest_register_document`.
- **Uploads** without the service-role key are a decision for you (D7). Either a storage policy that calls a definer check function, or a narrowly scoped server route that issues signed upload URLs.

### 3.2 T&C acceptance (Phase 1)

- In the widget request form: one **unticked, mandatory** checkbox, with "I have read and accept the [Terms]" linking to that company's current VZP in the guest's language. If no translation exists, it falls back to the company's main language.
- Storing it: `submit_booking_request` gets `p_terms_document_id`. The function checks that it is the company's **current** version and writes a `terms_acceptances` row with the document hash, time, IP (from the API route) and browser.
- **Durable medium:** the guest's confirmation email gets the exact accepted VZP PDF as an attachment, and we record the Resend message id.
- If a request has no acceptance, it is refused once the company has published terms. Companies without terms keep working as today.
- Staff screen: Company settings → "Terms & contracts". Upload a VZP PDF per language, publish a new version (old versions stay viewable), and see which version each booking accepted.
- ⚖ **Check with lawyer:** Slovak consumer rules (Act 108/2024, in force since 2024-07-01, replacing 102/2014) need pre-contract information and a copy on a durable medium. Vehicle rental for a specific date is normally **exempt from the 14-day withdrawal right**. The terms should say so explicitly.

### 3.3 Digital signature: in-house vs provider

| | (a) In-house simple e-signature | (b) Provider (Signi, Dokobit, DocuSign) |
|---|---|---|
| What the guest does | Opens the contract in the guest portal, types their name or draws a signature, and confirms with a 6-digit code sent by email (SMS optional) | Redirected to the provider's signing page (or an embedded iframe) |
| eIDAS level | **Simple electronic signature (SES)**, made strong by the audit trail: OTP, IP, time, document hash, and a sealed PDF emailed to both sides | SES or **advanced (AdES)**. Qualified (QES) needs a bank ID or eID and isn't practical for guests |
| Legal validity (SK) | A rental contract for a movable thing (camper) has **no form requirement**, so an SES is valid. Electronic form counts as written form when the content is captured and the signer can be identified (Civil Code §40(4)). The question in a dispute is evidence, which the audit trail provides. ⚖ **Check with lawyer.** | Same validity. Stronger evidence (an independent third party and its certificate) |
| White-label | Fully: company branding and 5 languages | Partly: the provider's look; some languages missing |
| Cost | No per-signature fee (email OTP is free via Resend; SMS ~€0.05–0.08 per code) | Signi from roughly €10–30/month per company or about €0.5–1 per envelope via API; Dokobit about €0.5–1.5 per signature; DocuSign API plans from roughly €50+/month. *Prices approximate; to confirm.* |
| Effort | About 6–8 days (render, OTP, signature, seal, audit, emails) | About 4–6 days plus provider onboarding, a contract per company or a reseller deal, and webhooks |
| Dependencies | None new | An external account, API keys, and a data processor agreement (GDPR) |

**Recommendation: (a) in-house simple e-signature**, built so that a provider can be plugged in later as a paid "advanced signature" option.

- Rental contracts need no special form. The evidence (OTP, hash, sealed PDF, audit trail) covers what courts look at in practice.
- It stays fully white-label and multi-tenant with no per-company provider contracts, and costs nothing per signature.

**How sealing works:**
- Render the PDF and compute its SHA-256 before signing.
- After signing, add a final "Signature certificate" page with: signer, time, IP and browser, OTP channel, the document hash, and the event log.
- Compute the hash again and store both hashes. Email the signed PDF to the guest and the company.
- Optional later: a PAdES seal with a CamperFlow document-signing certificate, so PDF readers show "signed, not altered since".

### 3.4 ID and licence upload (Phase 3)

- **Drivers:** the guest adds every driver (name, date of birth, licence expiry) in the guest portal. The main driver is pre-filled from the booking.
- **Upload:** front and back photos per document. They are compressed in the browser, stored in the private bucket, hashed, and only staff of that company can see them, through signed URLs. Staff mark each driver "verified" at handover.
- **Encryption:** Supabase storage encrypts data at rest. Optionally, we can add app-level encryption for documents (a per-company key) so a leaked storage URL or backup alone shows nothing.
- **Retention:**
  - Documents get an automatic `delete_after` date (proposal: **30 days after return**), extended only if a damage or claim case is open on the booking.
  - A daily job deletes the files and keeps a stub row (who, what, when deleted).
  - The document number and expiry date can be kept longer as plain data if the legal basis allows.
- ⚖ **Slovak rules on copying ID documents (important):**
  - Act 18/2018 §78(6) says a controller may **copy, scan or otherwise record an official document (ID card, passport, driving licence) only with the person's written consent, or where a special law allows it**. Car rental has no such special law.
  - So uploads need a **separate, explicit, unticked consent** per driver: what is copied, why (identification, protection of the vehicle), how long it is kept, and who sees it. The consent must be as easy to withdraw.
  - "Must upload or you can't book" makes the consent hard to call freely given. The safer design is a choice: **upload now (faster pickup) or show the documents in person at pickup**.
  - **Verify instead of store** is the lower-risk default. At pickup, staff check the documents and record only the licence number, expiry, country and "verified by / when", with no copy. Copies are kept only where the guest consents, or for company drivers when the company contract requires it.
  - The company remains the controller and CamperFlow is the processor. The company's privacy notice must mention it, and our DPA must cover it.

### 3.5 Photos and damage (Phase 4)

- Staff evidence stays as it is (checklists, photo groups, completion lock). It moves to the private bucket with signed URLs as part of Phase 0.
- **Guest photos (recommended, optional per company):** the guest can add their own photos at pickup and return through the guest portal. They are stored as `photo_group = 'guest'` and are append-only, with the time and the token-checked booking. That's useful evidence in damage disputes, from the guest's side too.
- The handover protocol is linked to the contract. The handover checklist records the contract id and hash, and the protocol pages state which contract they belong to.

### 3.6 Final signed package

`evidence-pdf` is extended into **one PDF per booking**:

1. Cover page: company, booking, vehicle, guest, drivers (verified yes/no)
2. Signed contract, embedded unchanged, with its certificate page
3. T&C acceptance record (version, hash, time, IP), plus the VZP itself as an attachment
4. Handover protocol (checklist answers, odometer, fuel, damage), then the photos
5. Return protocol, then the photos and any new damage
6. Final page: the SHA-256 of every included file, and the package hash

ID and licence copies are **never** included in the package. The package lists only "documents verified on …".

---

## 4. Phased roadmap (smallest useful step first)

| Phase | What you get | DB | Rough effort |
|---|---|---|---|
| **0. Private evidence storage** (prerequisite, and worth doing anyway) | A new private bucket with company-folder policies (no `user_metadata`), signed URLs in the staff screens, guest portal, PDF and ZIP, and existing files moved over | 1 migration | 1–2 PRs, ~2 days |
| **1. Terms acceptance** | Per-company versioned VZP (PDF per language). A mandatory checkbox in the widget, an acceptance record, and the PDF attached to the confirmation email. A staff page to manage versions | 1 migration | 2 PRs, ~3–4 days |
| **2. Digital contract** | Contract templates (individual / company), rendered at confirm. The guest signs in the portal (typed or drawn signature plus email OTP). Sealed PDF, audit trail, emails, optional staff countersign. Staff see the status per booking | 1–2 migrations | 3 PRs, ~6–8 days |
| **3. Drivers and documents** | A driver list in the guest portal. Per driver, either upload with consent or "show at pickup". Staff verification at handover, retention and automatic deletion, and a push when documents are missing 2 days before pickup | 1 migration | 2–3 PRs, ~4–5 days |
| **4. Guest photos and final package** | Optional guest pickup/return photos, and one signed evidence package per booking with a hash page | 1 migration | 2 PRs, ~3–4 days |
| *Later* | Provider AdES signature (Signi or Dokobit) as a paid option; Stripe deposits and payments for guests; SMS OTP | – | separate plans |

Each phase is its own add-on-gated feature: "Digital contracts" is a natural paid add-on next to "Online booking". It ships with e2e tests on both mobile projects, and on desktop for the guest pages.

---

## 5. Risks

- **Tenant isolation**
  - Every table has `company_id` and RLS, and every guest function checks booking code + token. Storage paths start with `company_id` and the policies check it.
  - The Phase 0 fix comes first.
  - Accepted risk today: anon can read guest checklist templates of every company. This plan adds no similar exceptions.
- **GDPR**
  - ID copies are the most sensitive part (see 3.4). We collect the minimum, use a separate consent, keep it short and delete automatically, keep documents out of PDFs, ZIPs and emails, and log every access.
  - We need a DPA with every company, and Supabase and Resend need to be listed as sub-processors.
- **Legal validity**
  - The SES is valid for rental contracts, but the audit trail has to be strong: unique per-booking signing link, OTP to the guest's email, hash before and after, an immutable event log, and a copy emailed straight away. ⚖ Confirm with a lawyer, including whether company (B2B) contracts need a statutory representative's signature.
- **Template errors**
  - A wrong merge field becomes a wrong contract. Published versions are immutable, there's a preview before publishing, and required merge fields are checked.
- **Guest friction**
  - Too many steps lose bookings. Terms are accepted in the booking form, the contract is signed after confirmation, and documents can be uploaded or shown at pickup.
- **Storage cost**
  - Photos are compressed in the browser (already done for staff photos) and documents are deleted after the retention period.

---

## 6. Decisions for you

1. **Signature:** in-house simple e-signature (recommended) or a provider from the start? If a provider, which one: Signi (SK/CZ) or Dokobit?
2. **OTP channel:** email only (free, recommended to start) or SMS as well (~€0.05–0.08 per code)?
3. **ID copies:** "verify, don't store" by default with optional upload and consent (recommended), or always require uploads?
4. **Retention:** how long after return documents are kept (proposal 30 days; longer only while a damage case is open)?
5. **Staff countersignature:** does staff need to countersign, or is the company's acceptance at confirmation enough?
6. **Guest photos:** allow guests to add pickup/return photos (recommended, switchable per company)?
7. **Uploads without the service-role key:** a storage policy with a definer check (no master key; more work) or one narrowly scoped server route using the service-role key only to create signed upload URLs (simpler; needs your OK under rule 1)?
8. **Commercial:** a separate paid add-on "Digital contracts", or part of "Online booking"?
9. **Lawyer:** who checks the VZP wording, the consent text for ID copies and the signature approach before launch?
10. **Epic Travel templates:** which files are final? Each of the VZP, individual contract and company contract exists in two versions (`… zmeny` and without). For Phase 1 I need the final VZP as a **PDF per language**. For Phase 2 I need the contract **text** (DOCX is fine) so I can turn the variable parts (names, dates, vehicle, price, deposit) into merge fields.
11. **Order:** start with Phase 0 (storage fix) now, even before deciding the rest (recommended)?
