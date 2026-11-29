# Outreach eligibility: how it works and what is unresolved

> **This system is an operational safeguard, not a claim of legal compliance.**
> It enforces the rules the owner configures and records why each decision was made. It doesn't decide what the law allows.

## Two separate questions

- **The sales score** (`src/lib/leads/scoring.ts`) says how good a commercial fit a lead is. It never makes a lead eligible.
- **Eligibility** (`src/lib/outreach/eligibility.ts`) says whether this system lets a message be approved and (simulated) sent. It never reads the score.

## UK: PECR and UK GDPR are different laws

They are not interchangeable. Both can apply to the same email.

- **PECR (Privacy and Electronic Communications Regulations)** governs *sending* electronic marketing.
  - The rules depend on the recipient's **subscriber type**.
  - Corporate subscribers (limited companies, LLPs, Scottish partnerships, public bodies) are treated differently from individual subscribers (sole traders, and partnerships in England, Wales and Northern Ireland).
  - Every message must identify the sender and give a valid contact address for opting out.
- **UK GDPR** governs *processing personal data*, including a named person's work email at a company.
  - It needs a lawful basis (for example legitimate interests, with a documented assessment), transparency (privacy information), and respect for objections.
  - An objection to direct marketing is absolute.

So a generic company address (`info@company`) and a named employee's address (`jane@company`) are separate cases. A sole trader's address is a separate case again.

## How the app decides

Each check gives *pass*, *review* or *block*. The worst result wins.

1. **Suppression first.** An email, its domain or the business on the suppression list → blocked. This beats everything, in every campaign.
2. **Record state.** Archived, merged or suppressed-stage leads are blocked. Lost and won customers need review.
3. **Data origin.** REAL records are always blocked in this version ("live outreach is not available").
4. **Country policy.**
   - No policy, or a policy not marked reviewed → blocked.
   - Policies are per country and scope: DEMO (fictional/test records) and LIVE (real records).
   - A LIVE policy can't be marked reviewed in Phase 3.
5. **Email address.** No usable address → blocked.
6. **Recipient type** (from the legal form and the contact kind):
   - company with a generic business address;
   - company with an address that identifies a person;
   - company with an unclassified address;
   - sole trader;
   - partnership (England, Wales, NI);
   - unknown or unverified legal form.

   The policy sets Allow / Review / Block for each type. The conservative default is Review for all, and Block for unknown.
   An unknown or unverified legal form can only be Review or Block: the policy schema refuses Allow, and an Allow stored by hand is treated as Review.
7. **Legal form verified by hand** (if the policy requires it). No review can replace this: verify the legal form on the lead page.
8. **Provenance of the email address**: a recorded source (if required).
9. **Per-contact legal-basis review** (if required).

### Human reviews are specific

- A review answers exactly one check: recipient type, provenance or legal basis.
- *Allow* turns that check from "review" into "pass". *Block* turns it into "block". It never touches another check, and never clears a block.
- These can't be cleared by any review: suppression, the lead record (archived, merged, suppressed, Lost, Customer won), data origin, country, policy, email, and an unverified legal form.
- The server resolves the lead, the contact and the current policy itself. It refuses a contact of another lead, a non-email contact, an unreviewed policy, and a stale or forged policy version.
- Changing the policy creates a new version, so earlier reviews stop applying.

Eligibility is checked when a lead is enrolled, again when a message is approved, and again just before it's sent.

## Other safeguards

- **Global kill switch.** Engaged by default (no setting = engaged). While engaged, nothing can be sent, not even a simulation.
- **Campaign pause and archive.** Sending needs an active campaign. Archiving cancels pending messages.
- **Per-recipient exclusion**, with a reason.
- **Approval queue.** Every message needs a person to approve it, with an explicit "every statement is accurate" confirmation. Generation never approves anything.
- **Content checks.** Two tiers.
  - *Block* (the accuracy tick can't override them): visiting or reading their website or pages, testing their booking system, reviews or ratings, "I noticed" or "we checked that", our research or records, a previous conversation, guarantees, invented figures about their business, a footer or unsubscribe link typed into the text, leftover placeholders or missing data.
  - *Warn*: compliments, opinions about their business, urgency, "!!", all-caps subjects.
  - The text is re-checked at approval and at send.
- **Personalisation is traceable.** Each variable records the CRM field and source URL it came from. A first name is used only for a verified named contact. Missing data uses a generic fallback or blocks.
- **Footer.** Every message carries the sender identity (name, business, postal address) and an unsubscribe link (HMAC-signed).
  - The server builds it at preview and send; it is never part of the editable text.
  - Approval is refused until the sender identity is set. Changing the identity withdraws earlier approvals.
- **Recipient.** Approval and send compare the stored recipient with the contact's current address. On a change, the approval is withdrawn and nothing is sent.
- **One address per campaign**, enforced by a unique database index.
- **Sending.** One atomic claim per message, so simultaneous clicks send once. A provider failure or an interrupted send becomes FAILED and needs a fresh approval. A non-simulated provider is refused while `SAFETY.outreachEnabled` is false.
- **Stop events, across all campaigns.**
  - A bounce suppresses the address and stops every campaign writing to it.
  - An unsubscribe or complaint suppresses the address permanently and stops every campaign writing to it or to the business.
  - A reply puts the address and the business on hold (not an unsubscribe) and stops every campaign. Only the owner can lift the hold, with a reason, and the lift is audited.
- **Suppression history** can't be deleted or edited (database trigger). The only change allowed is lifting a manual block or reply hold once, with who, when and why.
- **Domain blocks** cover subdomains by whole labels. They can't be set on a public suffix (`co.uk`) or a shared mailbox provider (`gmail.com`).
- **Audit.** Policy saves, reviews, approvals, rejections, sends, kill-switch changes and suppressions are written to the append-only `AuditLog`. Outreach history is in the append-only `OutreachEvent` table (a DB trigger rejects updates and deletes).

## Unresolved (blocking any real outreach)

- **Algeria, Law 18-07 as amended by Law 25-11.** Lumière is based in Algeria. Processing UK contacts from Algeria, and any transfer of personal data abroad (hosting, email providers, AI), are open questions (art. 37 on prospecting, art. 44 on transfers). See `algeria-law-18-07.md`. An Algerian lawyer or the ANPDP must answer them first.
- **UK review.**
  - Which recipient types may be contacted at all, and on what basis.
  - A written legitimate-interests assessment.
  - Privacy information for contacts.
  - Whether the UK GDPR's territorial scope (Art. 3(2)) requires a UK representative.
- **Provider.** No sending service reviewed permits unsolicited email; the mailbox providers reviewed (Google Workspace, Microsoft) ban bulk unsolicited sending (`docs/providers/email-providers.md`).
- **Unsubscribe link.** It's a local page that needs a click to confirm. A public URL and true one-click (RFC 8058 POST) handling don't exist yet.

## Where it lives

- `src/lib/outreach/policy.ts`, `eligibility.ts`, `suppression.ts`, `settings.ts`
- Settings → Outreach (kill switch, sender identity, GB demo policy)
- Campaign → Recipients (checks per lead, legal-basis review, exclusion)
