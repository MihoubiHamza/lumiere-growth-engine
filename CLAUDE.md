# CLAUDE.md — Lumière Growth Engine

Local sales CRM for Lumière. Separate from the receptionist repo and n8n. See `README.md`.
Next.js 16 has breaking changes: read `AGENTS.md` and `node_modules/next/dist/docs/` before writing Next.js code.

## Boundaries (do not weaken without the user's explicit approval)

- Real email goes only through the connected mailbox, in TEST MODE (owner's test addresses only) while `SAFETY.outreachEnabled` is false. Fictional/test records use `FakeEmailProvider`; `ManualSendProvider` records an email the owner sent themselves. Every email needs an approval bound to its exact content (`approvedContentHash`).
- Automatic sending is PERMANENTLY LOCKED OFF (`SAFETY.autoSendAllowed = false`, owner's decision): the owner personally sends every email, Instagram DM and WhatsApp message; no automatic sends, replies or follow-ups. `runAutoSend` returns "locked", the settings and the campaign switch refuse to turn it on, and the worker never schedules it. The M2b logic stays tested only through a test-only mock. Never lift the lock.
- Sales assistant (`src/lib/assistant/`): Claude writes through the owner's own Claude subscription (copy/paste now; a Claude Code channel later). No AI API key, no billing, no credential handling. One context builder and one set of playbooks for every channel. Prospect text is fenced as data in the prompt. Claude's answer is checked by code against the playbooks (prices and discounts within the configured floors, only the demo/booking links, no placeholders); with no prices configured, any amount is flagged. "I sent it" only records through the Calls & Visits log, with all its opt-out checks; nothing is sent.
- Outreach safeguards stay default-closed: the kill switch is engaged when no setting exists; a missing or unreviewed policy blocks; REAL records are blocked while the real-data gate is closed, and need a reviewed LIVE policy for their country (which can only be marked reviewed while the gate is open); the fake provider refuses REAL records; suppression beats eligibility. Eligibility never reads the score.
- Mailbox (`src/lib/mail/`): provider-independent SMTP + IMAP (Gmail OAuth or a password). It stays in TEST MODE while `SAFETY.outreachEnabled` is false: `MailboxEmailProvider.send` and `sendMessageSimulated` both refuse any recipient outside the owner's test addresses. Credentials are stored encrypted and never logged or shown. The IMAP check starts from "now", stores only pipeline mail (replies to our messages or mail from a lead's address; personal mail is skipped, never stored) and runs only while real data is on. Tests use fakes only.
- Inbox (Phase 4): `FakeInboundProvider` for simulated mail plus the mailbox check above. No webhook route, no sending of replies (drafts have no send path). Ingestion stays idempotent; matching never uses business names, never creates contacts and never merges leads. Classification never lifts a reply hold or suppression, and opted-out recipients are never shown as prospects. Matching follows lead merges. The `InboundMessage` guard trigger stays (content frozen; only classification, or the conversation on a merge, may change).
- Calls & Visits log (Phase 5): records only, never dials or sends. REAL records can only be logged while the real-data gate is open; the declared TPS/CTPS rule and the suppression checks stay server-side, inside one transaction holding the suppression lock (`lockSuppressions`, also taken by every `addSuppression`); it reuses Activity, Note, Reminder, changeStage and SuppressionEntry (no second activity system).
- No open-tracking pixels or HTML email. The `OutreachEvent` append-only trigger and the `SuppressionEntry` guard trigger stay.
- Every send goes through `assertProviderAllowed()` and the atomic APPROVED → SENDING claim in `sendMessageSimulated()`. The footer is built by the server (`composeText`), never stored in the editable body. Reviews answer one condition each; Unknown legal form is never Allow.
- No AI API calls from the app (`SAFETY.externalAiCalls`). Scoring is `DeterministicScorer` (`src/lib/leads/scoring.ts`); writing uses Claude through the owner's subscription (see the sales assistant).
- Real prospect data only through the two-key real-data gate (`src/lib/real-data-gate.ts`): the `.env` key (`LGE_REAL_DATA_GATE=owner-use`, added by the owner by hand) plus the Settings switch with its typed sentence. Both are off by default. FICTIONAL/TEST records always pass `src/lib/leads/fictional-guard.ts`.
- Fictional fixtures (`src/lib/discovery/fixtures/`) use only `.example` hosts and Ofcom drama numbers, including their source URLs.
- Discovery: no public Overpass or Nominatim; no scraping of Google Maps, Fresha, Treatwell, Booksy or LinkedIn; robots.txt and the limits in `docs/data-sources/website-enrichment.md`; Companies House matches only by the number on the business's own site.
- Commercial score and legal eligibility stay separate: the scorer never reads legal status.
- No payment integration, no hosting, no deployment, no purchases.
- Never touch the receptionist repo, n8n, its Docker container, or the other client's bots.
- Real data is the owner's decision (decision 0006, 2026-11-30): it is used only while the owner has opened the gate, and each country needs an owner-reviewed LIVE policy. The open Algerian Law 18-07/25-11 questions stay recorded in `docs/compliance/algeria-law-18-07.md`; never describe the gate as a completed legal review.
- The flags in `src/lib/safety.ts` are constants. Changing one needs a code change, a test change and a CHANGELOG entry.
- Tests never contact external websites or APIs: use the fixtures and local test servers.
- The `AuditLog` trigger stays. Never add code that updates or deletes audit rows.

## Rules for code

- All lead writes go through `src/lib/leads/service.ts` (timeline + audit + rescore + duplicate check).
- Every server action calls `requireUser()` and validates input with Zod.
- `src/lib/auth/*` and `src/lib/leads/*` must not import Next.js, so they stay testable.
- Dates are shown in `Europe/London` (`src/lib/format.ts`).
- Secrets live only in `.env` (git-ignored). Never print them. `npm run setup` generates them.

## Commands (PowerShell)

```powershell
npm run db            # terminal 1: local PostgreSQL on 127.0.0.1:54329
npm run dev           # app on http://127.0.0.1:3000
npm run worker        # background jobs (reminders, discovery)
npm test              # unit + integration (throwaway database)
npm run test:e2e      # Playwright against a production build + throwaway database
npm run typecheck; npm run lint
```

When the test count changes, update it in `README.md`. Every change gets a dated `CHANGELOG.md` entry: what, why, tests, and what was **not** done.

## Commits

Only with the owner's approval.

Imperative summary naming the area ("Leads: …", "Auth: …", "Import: …"), body with the why and the test count.
