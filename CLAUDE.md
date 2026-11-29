# CLAUDE.md — Lumière Growth Engine

Local sales CRM for Lumière. Separate from the receptionist repo and n8n. See `README.md`.
Next.js 16 has breaking changes: read `AGENTS.md` and `node_modules/next/dist/docs/` before writing Next.js code.

## Boundaries (do not weaken without the user's explicit approval)

- No real emails, no live email provider, no automated outreach. Outreach uses `FakeEmailProvider` only; every send is a manual click on an approved message, and the worker never sends.
- Outreach safeguards stay default-closed: the kill switch is engaged when no setting exists; a missing or unreviewed policy blocks; REAL records are blocked; a LIVE policy can't be marked reviewed; suppression beats eligibility. Eligibility never reads the score.
- Inbox (Phase 4): `FakeInboundProvider` only. No webhook route, no mailbox credentials, no sending of replies (drafts have no send path). Ingestion stays idempotent; matching never uses business names, never creates contacts and never merges leads. Classification never lifts a reply hold or suppression, and opted-out recipients are never shown as prospects. Matching follows lead merges. The `InboundMessage` guard trigger stays (content frozen; only classification, or the conversation on a merge, may change).
- Calls & Visits log (Phase 5): records only, never dials or sends. `SAFETY.realContactLogging` stays false until the legal answers; the declared TPS/CTPS rule and the suppression checks stay server-side, inside one transaction holding the suppression lock (`lockSuppressions`, also taken by every `addSuppression`); it reuses Activity, Note, Reminder, changeStage and SuppressionEntry (no second activity system).
- No open-tracking pixels or HTML email. The `OutreachEvent` append-only trigger and the `SuppressionEntry` guard trigger stay.
- Every send goes through `assertProviderAllowed()` and the atomic APPROVED → SENDING claim in `sendMessageSimulated()`. The footer is built by the server (`composeText`), never stored in the editable body. Reviews answer one condition each; Unknown legal form is never Allow.
- No external AI API calls. Scoring is `DeterministicScorer` (`src/lib/leads/scoring.ts`).
- Real prospect data only through the two-key real-data gate (`src/lib/real-data-gate.ts`): the `.env` key plus the Settings switch. Both are off until the legal review. FICTIONAL/TEST records always pass `src/lib/leads/fictional-guard.ts`.
- Fictional fixtures (`src/lib/discovery/fixtures/`) use only `.example` hosts and Ofcom drama numbers, including their source URLs.
- Discovery: no public Overpass or Nominatim; no scraping of Google Maps, Fresha, Treatwell, Booksy or LinkedIn; robots.txt and the limits in `docs/data-sources/website-enrichment.md`; Companies House matches only by the number on the business's own site.
- Commercial score and legal eligibility stay separate: the scorer never reads legal status.
- No payment integration, no hosting, no deployment, no purchases.
- Never touch the receptionist repo, n8n, its Docker container, or the other client's bots.
- Real-data imports and outreach stay blocked until Algerian Law 18-07/25-11 questions are reviewed by an Algerian lawyer or the ANPDP (`docs/compliance/algeria-law-18-07.md`).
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
