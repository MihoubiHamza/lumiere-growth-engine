# 0005: Phase 4, reply inbox in demo mode

Date: 29 November 2026. Status: built, not committed.

## Context

The owner asked for a reply inbox connecting CRM leads, Phase 3 campaigns and incoming replies, with:
- fictional data only;
- a fake inbound provider only;
- no sending, no webhooks, no mailbox credentials, no AI.

## Decisions

1. **Reuse, don't copy.**
   - Conversations point at the existing lead, contact and campaign.
   - Tasks are the existing reminders, with a priority and an optional conversation.
   - Notes are the existing notes, with an optional conversation.
   - History goes into the existing `OutreachEvent` (append-only) and `AuditLog`.
2. **Provider-independent ingestion.** `InboundProvider` (`parse`, `verifySignature`) feeds `ingestInbound()`. Only `FakeInboundProvider` exists, and its signature check always fails, so no webhook could ever pass it.
3. **Idempotent ingestion.**
   - The database refuses a second message with the same (provider, provider message id).
   - A second Message-ID from the same provider is also treated as a duplicate.
   - Simultaneous deliveries store one message; a per-address advisory lock prevents two conversations being opened at once.
4. **Matching must agree with the sender.** In order:
   1. a reference to our sent message, whose recipient is the sender;
   2. a thread already in the inbox, belonging to the sender;
   3. the exact normalised address on exactly one lead.

   Everything else is Unmatched, and the owner links it by hand (audited). Never by name; no contacts created; no leads merged.
5. **The reply hold is the Phase 3 one.**
   - A matched reply holds the address and the lead and stops every campaign.
   - An ambiguous address is held at address level.
   - Classification never lifts a hold or a suppression.
6. **Classification is manual and has fixed effects.** Not interested stops follow-ups but is not an unsubscribe. Unsubscribe uses the existing permanent suppression.
7. **Drafts have no sending path.** They live in their own table, can be copied by hand, and can be discarded.
8. **Inbound messages are a record.** A trigger blocks deletion and any change except the classification.

## Hardening after the acceptance audit (29 November 2026)

- A new message after a classification marks it stale (Needs review).
- Opted-out recipients are treated as such in every view and action, whatever the classification.
- Matching and merges follow the surviving lead. Conversations fold together on merge, and holds carry over.
- Message-IDs are normalised and unique per provider.
- Linking requires a contact with the sender's address. A lead search is available for unknown senders, and the choice is audited.
- Simulated replies can only enter through the inbox.
- Future received times are refused.

## Consequences

- The full sales-conversation flow can be demonstrated with nothing leaving or entering the computer.
- A live mailbox later needs:
  - a provider decision and the legal reviews;
  - an authenticated webhook that verifies signatures and queues ingestion;
  - a separate approval for sending replies.
