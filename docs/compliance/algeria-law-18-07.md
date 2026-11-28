# Algerian Law 18-07 (as amended by Law 25-11): research notes and open questions

**Status: blocking.** No real-data imports into foreign services and no real outreach until an Algerian legal professional or the ANPDP has answered the questions below.

**This is not legal advice.** These notes come from secondary sources (law-firm guides, compliance sites, an academic article). I could not read the consolidated official text in the Journal officiel. The first job for the lawyer is to confirm the article numbers and wording.

## What the sources say

### Scope and the 2025 amendment
- Law 18-07 of 10 June 2018 protects natural persons in the processing of personal data. The national authority is the ANPDP.
- Law 25-11 of 24 July 2025 **amends** 18-07 and does not replace it. Reported changes: a mandatory data protection officer (new art. 41 bis), a register of processing, logging, impact assessments, breach notification, new definitions, regional bodies, and the repeal of arts. 10 and 11.
- Sources disagree on whether Law 25-11 changed the transfer rules. One cross-border tracker lists transfer provisions entering into force on 24 July 2025; other guides describe the 18-07 regime as still in place.

### Article 37: direct prospecting
- Reported wording: direct prospecting by an automated calling system, fax, **email** or similar technology that uses, in any form, the **contact details of a natural person** who has not given **prior consent** is prohibited.
- Reported exception: email prospecting is allowed when the details were collected from the recipient during a sale or a similar service by the same person, with a free and easy way to refuse at collection and in every message.
- Consent is described as a free, specific and informed expression of will.

### Article 44 (and 45): transfers abroad
- A controller may transfer personal data to a foreign state only **with the authorisation of the national authority**, and only if that state ensures a **sufficient level of protection** (judged on its law, security measures, purpose and duration, and the nature and origin of the data).
- Reported derogations (often placed in art. 45): express consent of the person, protection of life or the public interest, an international agreement Algeria is party to, or ANPDP authorisation where the processing respects the law.
- Transfers harmful to public security or the state's vital interests are always prohibited.
- Reported penalty (art. 67, not verified): 1–5 years' imprisonment and a fine of 500,000–1,000,000 DA.

### Prior formalities
- Guides describe prior **declaration** to (or, for some processing, **authorisation** by) the ANPDP before processing starts, plus the new DPO and register duties.

## How this maps onto our data

| Data | Natural person's contact details? | Notes |
|---|---|---|
| Generic company address of a **limited company** (`info@`, `bookings@`) | Probably not, but **to confirm** | The app stores this as `GENERIC_BUSINESS`. |
| Generic address of a **sole trader** or a partnership | Likely yes: the business *is* a person | Also an "individual subscriber" under UK PECR. |
| Named employee or owner address (`sam@…`), personal mobile | Yes | Stored as `NAMED_PERSON`. |
| Owner/director names (e.g. from Companies House) | Yes | Not collected in Phase 1. |

## Questions for the Algerian lawyer or the ANPDP

1. **Territorial scope.** Does Law 18-07 apply to an Algeria-based controller processing data about **UK** business contacts who are not in Algeria? (We assume yes, unless told otherwise.)
2. **Article 37.**
   - Does it cover B2B email to a generic address of a UK limited company?
   - Does it cover a sole trader's business address, or a named employee's work address?
   - Is there any B2B or "legal person" carve-out?
   - Does the "sale or similar service" exception cover anything we could rely on?
3. **Article 44/45 transfers.** Is it a "transfer abroad" when an Algerian controller stores or processes these contacts:
   - in a database hosted outside Algeria (EU/UK VPS or managed platform);
   - through a foreign AI API (Anthropic, OpenRouter);
   - through a foreign email provider;
   - through a foreign payment provider (Paddle)?
   And if the data was never in Algeria to begin with (collected directly from UK public sources onto foreign hosting), does that change the answer?
4. **Authorisation in practice.**
   - What is the current ANPDP procedure and timeline?
   - Is the UK considered "sufficient protection"?
   - Is one authorisation per recipient or per purpose needed?
5. **Prior formalities.** Do we need a declaration or an authorisation before processing any real prospect data? Do we need a DPO and a register as a one-person business (auto-entrepreneur or company)?
6. **Consent route.** If consent is required, what form satisfies art. 37 (e.g. an inbound "request a demo" form)?
7. **Our own customers.** Does processing salon customers' data through the receptionist (salon = controller, Lumière = processor?) need its own formalities?

## What the app already does about it

- Real prospect data can't be entered: see `src/lib/leads/fictional-guard.ts`; `DataOrigin` has only `FICTIONAL` and `TEST`.
- Contacts are classified `GENERIC_BUSINESS` / `NAMED_PERSON` / `UNKNOWN`, so a future eligibility engine can treat them differently.
- Legal form is verified by hand, and "unknown" never means "allowed".

## Sources (secondary; verify against the Journal officiel)
- DLA Piper, Data Protection Laws of the World — Algeria: https://www.dlapiperdataprotection.com/index.html?c=DZ&t=law
- Digital Policy Alert, Law 25-11 cross-border provisions: https://digitalpolicyalert.org/change/15711-cross-border-data-transfer-regulation-in-law-law-no-25-11-amending-data-protection-law-no-18-07
- Digital Policy Alert, Law 25-11 entry into force: https://digitalpolicyalert.org/event/32469-law-law-no-25-11-amending-data-protection-law-no-18-07-entered-into-force
- Upgrowth, Loi 18-07 summary: https://www.upgrowth.dz/journal-officiel/loi-18-07-protection-donnees-personnelles
- Upgrowth, Loi 25-11 summary: https://www.upgrowth.dz/journal-officiel/loi-25-11-delegue-protection-donnees-personnelles
- 3As News, transfer abroad (text excerpt): https://www.3as-dz.com/news.php?id=17
- Journal of M'sila University, Algeria's transfer rules compared with the GDPR (Dec 2025): https://journals.univ-msila.dz/index.php/JTRLPS/article/view/6347
- ARPCE, Law 25-11 page: https://www.arpce.dz/en/pub/s5o2j6
