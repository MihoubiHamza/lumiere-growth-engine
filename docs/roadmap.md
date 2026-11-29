# Roadmap

Every phase is built and tested on fictional data first. Real data, real email and live providers each need a separate, explicit approval and the legal reviews in `docs/compliance/`.

| Phase | What | Status |
|---|---|---|
| 0 | Plan, corrections, legal and provider constraints | Done (decision 0001) |
| 1 | CRM: leads, contacts, pipeline, notes, reminders, import/export, audit log | Done |
| 2 | Lead discovery: OpenStreetMap extracts, website enrichment, Companies House | Done, fictional only (real-data gate closed) |
| 3 | Outreach engine: campaigns, sequences, eligibility, suppression, approval, fake provider | Done, simulated only (decision 0004) |
| 4 | Reply inbox: conversations, matching, manual classification, drafts, tasks | Built and hardened after the acceptance audit, simulated only, awaiting review (decision 0005) |
| 5 | Payments | Not started. Paddle is a candidate only (decision 0001) |
| 6 | Analytics | Not started |

## Not scheduled (each needs its own approval)

- A live email provider (outbound or inbound). None reviewed allows unsolicited email (`docs/providers/email-providers.md`).
- Public webhooks, a public unsubscribe endpoint (RFC 8058), hosting.
- Real prospect data (the two-key real-data gate, after the Algerian legal review).
- AI assistance (drafting or classification): a separate, costed proposal.
- Calls: the nav shows a "Later" placeholder; it is not part of any built phase.
