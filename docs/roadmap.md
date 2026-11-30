# Roadmap

Every phase is built and tested on fictional data first. Real data, real email and live providers each need a separate, explicit approval and the legal reviews in `docs/compliance/`.

| Phase | What | Status |
|---|---|---|
| 0 | Plan, corrections, legal and provider constraints | Done (decision 0001) |
| 1 | CRM: leads, contacts, pipeline, notes, reminders, import/export, audit log | Done |
| 2 | Lead discovery: OpenStreetMap extracts, website enrichment, Companies House | Done, fictional only (real-data gate closed) |
| 3 | Outreach engine: campaigns, sequences, eligibility, suppression, approval, fake provider | Done, simulated only (decision 0004, commit `843fd18`) |
| 4 | Reply inbox: conversations, matching, manual classification, drafts, tasks | Done, simulated only (decision 0005, commit `6ba487d`) |
| 5 | First customer acquisition: the personal AI sales assistant (decision 0006) | In progress: Calls & Visits log done (`adcf671`). Real use for the owner and manual sending from their mailbox done. Mailbox connector (Gmail or SMTP/IMAP, test mode) done and verified with real Gmail. Automatic sending built then permanently locked off (owner sends everything). Sales assistant with Claude by copy/paste done (M3a). Next: Claude Code channel for one-click generation (M3b), then a Today list (M3c) |
| — | Payments integration | Postponed until a paying customer justifies it. Paddle is a candidate only (decision 0001) |
| — | Analytics | Postponed |

## Not scheduled (each needs its own approval)

- A live email provider (outbound or inbound). No sending service reviewed allows unsolicited email; the mailbox providers reviewed (Google Workspace, Microsoft) ban bulk unsolicited sending (`docs/providers/email-providers.md`). Individual emails from the owner's own mailbox still need the legal answers.
- Public webhooks, a public unsubscribe endpoint (RFC 8058), hosting.
- Real prospect data (the two-key real-data gate, after the Algerian legal review).
- AI assistance (drafting or classification): a separate, costed proposal.
- Calls & visits: the log (Phase 5, M1) records contact made outside the app. Logging contact with real records stays off until the legal answers.
