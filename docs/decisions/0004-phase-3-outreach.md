# 0004: Phase 3, outreach engine in demo mode

Date: 28 November 2026. Status: built, not committed.

## Context

The owner asked for campaigns, sequences, personalisation, eligibility, suppression, approval, tracking and a provider interface, with:
- fictional data only;
- no real emails, no live provider, no automated outreach;
- no AI spend.

## Decisions

1. **Fake provider only.**
   - `EmailProvider` is an interface. `FakeEmailProvider` keeps an in-memory outbox and refuses REAL records and HTML/tracking images.
   - No reviewed sending service allows unsolicited email, and the mailbox providers reviewed ban bulk unsolicited sending (`docs/providers/email-providers.md`).
2. **Sending is manual.**
   - "Send (simulated)" is a button on an approved message.
   - The worker never sends. Follow-ups are drafted automatically after a send, but each one needs approval.
3. **Default closed.**
   - The kill switch is engaged when no setting exists.
   - A missing or unreviewed policy blocks every lead.
   - REAL records are blocked outright.
   - The LIVE policy can't be marked reviewed in this version.
4. **Eligibility is separate from the score** and is recomputed at enrolment, at approval and at send. The approval stores the eligibility it saw.
5. **Suppression is global and wins over eligibility.**
   - It works by email, domain or business.
   - Only manual blocks can be lifted, with a reason.
6. **Policy versions.** Saving a policy bumps its version, so per-contact reviews made under an older version no longer count.
7. **No open tracking.**
   - Messages are plain text with no pixels.
   - Events are DELIVERED, BOUNCED, REPLIED, UNSUBSCRIBED and COMPLAINED, and each one is labelled simulated.
   - The unsubscribe link is the only real (non-simulated) event, and it is local.
8. **Templates are logic-less**: `{{var}}`, `{{var|fallback}}`, `{{#var}}…{{/var}}`, `{{^var}}…{{/var}}`.
   - Unknown variables and missing values without a fallback block approval.
   - Every value used is recorded with its CRM field and source.
9. **Append-only `OutreachEvent`** (DB trigger), plus `AuditLog` for owner actions.
10. **No AI copywriting.** Templates are written by the owner. Any AI drafting would be a separate, costed proposal.

## Hardening after the acceptance audit (28 November 2026)

- **Sending:** an atomic APPROVED → SENDING claim, re-checks under the claim, FAILED on provider errors or interrupted sends, and a stable idempotency key.
- **Addresses:** one address per campaign (unique index). The recipient is re-checked against the contact at approval and send.
- **Stops:** a reply is a global, liftable hold on the address and the business. Bounces, unsubscribes and complaints stop every campaign for that address.
- **Footer:** the footer lives outside the editable body and is rebuilt by the server. Approvals are tied to the sender identity and the recipient.
- **Reviews:** condition-specific and resolved on the server. Unknown legal form is never Allow.
- **Claims:** factual claims we can't back up block approval; harmless wording only warns.
- **Safety flag:** `assertProviderAllowed()` enforces `SAFETY.outreachEnabled` for any non-simulated provider.
- **Database:** suppression history is protected by a trigger, and outreach rows have foreign keys to businesses, contacts and policies.

## Consequences

- The whole flow can be demonstrated and tested end to end without anything leaving the computer.
- Going live later needs:
  - a provider decision;
  - a LIVE policy review path;
  - the legal reviews;
  - a public unsubscribe endpoint (RFC 8058).

  Each of those is a separate approval.
