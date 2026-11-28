# Changelog

## 2026-11-28 — Phase 3 hardening (acceptance audit fixes; nothing is sent)

**What** (the 12 audit issues)
1. **Concurrent sends.**
   - A send first claims the message atomically (APPROVED → SENDING); of simultaneous requests exactly one wins.
   - Every check runs again under the claim. A failed check releases it.
   - A provider error marks the message FAILED with the reason. An interrupted claim (over 5 minutes) becomes FAILED "outcome unknown", never back to APPROVED.
   - A failed message must go back to drafts and be approved again.
   - Each message has a stable idempotency key for a future provider. This is not a promise of exactly-once delivery.
2. **One address per campaign.**
   - Enrolments store the recipient address, trimmed and lower-case. A unique index on (campaign, address) refuses a second lead with the same address.
   - The send also refuses if another recipient of the campaign with that address was already messaged.
   - The migration excludes existing duplicates safely: the earliest keeps the address; the later ones are excluded and their unsent messages cancelled, with events.
3. **Replies are a global hold.**
   - A reply adds a REPLIED hold on the address and the business.
   - It stops every active campaign writing to either, and cancels their pending messages.
   - It is not an unsubscribe. Only the owner can lift it, with a reason (audited).
4. **Footer integrity.**
   - The editable body no longer contains the footer. The server builds it from Settings and a signed token at preview and send.
   - A footer, `--` signature line or unsubscribe/opt-out link typed into the body blocks approval.
   - Approval stores the sender-identity fingerprint and the recipient. A change withdraws the approval: through Settings, or at send if changed behind the app's back.
   - Drafts made before this change are flagged as legacy and must be refreshed or edited.
5. **Legal-basis review input.**
   - The server resolves the contact, the lead and the current policy.
   - It refuses a contact of another lead, a non-email contact, an unreviewed policy, and a stale or forged policy version.
6. **Condition-specific reviews.**
   - Each review answers one check: recipient type, provenance or legal basis.
   - It can't clear another check. Lost/won stage, archived/merged and unverified legal form can't be cleared by any review.
7. **Unknown legal form.** The policy schema only allows Review or Block for it, and the editor no longer offers Allow. An Allow stored by hand is still treated as Review.
8. **Unsupported claims block approval.**
   - Blocked: visited/read the website, tested the booking system, reviews or ratings, "I noticed"/"we checked that", our research, a previous conversation, guarantees, invented figures about their business.
   - Harmless wording (compliments, urgency, "!!", all-caps subjects) only warns.
   - Content is re-checked at approval and at send; stored warnings aren't trusted on their own.
9. **Safety flag enforced.** `assertProviderAllowed()` runs first in the send path. Any non-simulated provider is refused while `SAFETY.outreachEnabled` is false.
10. **Stale recipient address.**
    - Approval and send compare the stored recipient with the contact's current address. On a change, the approval is withdrawn and nothing is sent.
    - "Refresh drafts" updates the recipient (the one-address rule still applies). A removed contact blocks.
11. **Unsubscribe when already suppressed.** The global stop always runs, so no active enrolment or pending message is left. A repeat click records nothing new.
12. **Integrity gaps.**
    - Domain blocks cover subdomains by whole labels, never public suffixes (`co.uk`, `example`). Shared mailbox domains (gmail.com…) can't be domain-blocked.
    - Archiving records a CANCELLED event per message and a STOPPED event per recipient.
    - New foreign keys: outreach rows → Business (RESTRICT), → Contact (SET NULL), reviews → policy (RESTRICT), events → enrolment (RESTRICT).
    - A trigger blocks deleting suppression rows and changing them, except a single lift of a MANUAL or REPLIED entry with who, when and why.
- Unsubscribe tokens must be exactly `<id>.<32-char signature>` in canonical base64url (no padding, no extra segments).

**Migration** `20261128230000_phase3_hardening`
- Additive. Its enum and column steps are re-runnable.
- First apply failed partway: a `ON COMMIT DROP` temporary table vanished between statements. Only the new enum values and empty columns had been added, and the dev database held no outreach rows. The migration was rewritten with CTEs and `IF NOT EXISTS`, marked rolled back and re-applied.
- Proved on a scratch database (now dropped) with fictional duplicates and dangling contact links. The schema has no drift from the database.

**Tests**
- 188 unit + 91 integration (279), up from 230. 24 new unit tests (content tiers, tokens, condition-specific reviews, Unknown under every policy, safety gate, domain matching) and 25 new integration tests (`outreach-hardening.test.ts`, real database and triggers).
- Mutation checks: disabling the claim, the safety gate, the business-level reply stop, the recipient check or the send-time content check each made the matching test fail.
- 21 browser tests (the outreach spec now also checks the server-built footer, footer substitution and per-condition reviews).

**Not done (on purpose)**
- No live provider, no real emails, no real data (gate closed), no AI.
- The public-suffix list is a short built-in list, not the full Public Suffix List.
- TRUNCATE is not blocked by the new trigger (same as AuditLog).
- Nothing committed or pushed.

## 2026-11-28 — Phase 3: outreach engine (demo mode; nothing is sent)

**What**
- **Campaigns:** create, edit, duplicate (copies steps and filter, not recipients), archive; statuses draft, ready for review, active (demo), paused, archived. No auto-enrolment.
- **Audience:** CRM filters (saved on the campaign) plus hand selection. Live eligible / review / blocked counts and reasons. Double enrolment is impossible (unique key + check).
- **Sequence editor:** steps with name, subject, body, delay (0–90 days) and order. Logic-less templates (`{{var}}`, `{{var|fallback}}`, sections). Sample 3-step sequence. Per-recipient preview with the CRM field and source URL of every value.
- **Personalisation rules:**
  - a first name only for a verified named contact;
  - the website only when it works;
  - missing values fall back or block;
  - unverifiable claims (visited website, tested booking, compliments, reviews, "I noticed"…) are flagged.
- **Eligibility, separate from the score** (`src/lib/outreach/eligibility.ts`):
  - checks suppression, record state, data origin, country policy, email, recipient type, legal form, provenance and a per-contact legal-basis review;
  - worst result wins, and the default is blocked;
  - a recorded review clears review items only;
  - policy versions invalidate older reviews;
  - REAL records are always blocked, and a LIVE policy can't be marked reviewed.
- **Settings → Outreach:**
  - global kill switch (engaged by default, audited);
  - sender identity (required before approval);
  - GB demo policy editor with review notes.
- **Suppression list:** email, domain or business; reasons unsubscribed, do-not-contact, bounced, complaint, manual, previously suppressed. Global, beats eligibility, only manual blocks can be lifted.
- **Approval queue** and message page:
  - edit, approve (with an accuracy confirmation), reject with a reason;
  - eligibility re-checked at approval and at send;
  - sources, checks and warnings shown.
- **Fake provider and simulated tracking:**
  - `EmailProvider` interface, `FakeEmailProvider` (refuses REAL records and HTML);
  - manual "Send (simulated)", List-Unsubscribe headers;
  - simulated delivered / replied / bounced / unsubscribed / complained events. Stop events end the sequence and cancel pending messages. Bounces, unsubscribes and complaints are suppressed;
  - follow-ups are drafted after a send but need approval;
  - no open tracking.
- **Unsubscribe:** HMAC-signed link in every footer. A local public page `/unsubscribe/[token]` needs a click to confirm (link scanners change nothing) and is idempotent.
- **Audit:** append-only `OutreachEvent` table (DB trigger) plus `AuditLog` entries for every owner action.
- **Nav:** Campaigns, Approval queue (with a count of drafts) and Suppression list.
- **Docs:**
  - `docs/providers/email-providers.md` (SendGrid, Mailgun, Postmark, Google Workspace, Microsoft, plus the earlier Resend/Brevo/SES findings): no provider recommended;
  - `docs/compliance/outreach-eligibility.md` (PECR vs UK GDPR, unresolved Algerian and UK questions);
  - decision 0004.

**Why**
- Phase 3 as requested. The engine can be built and demonstrated without contacting anyone. No reviewed provider allows unsolicited email, and the legal reviews are open, so live sending stays out.

**Found while testing**
- The e2e run showed that confirmation messages vanished when a form was replaced on success (legal-basis review). The recipient card now shows the recorded review permanently.
- Token check hardened: a non-ASCII signature could make `timingSafeEqual` throw; lengths are now compared as bytes.

**Tests**
- 164 unit + 66 integration (230), up from 178. Includes 28 new unit and 24 new integration tests for outreach.
- 21 browser tests, up from 14, including the full simulated outreach flow and the public unsubscribe page.
- Typecheck, lint and production build clean.

**Not done (on purpose)**
- No live email provider, no credentials, no accounts, no real emails, no automated sending (the worker never sends).
- No AI copywriting or AI spend.
- No real data: the real-data gate is still closed.
- Only a GB policy is editable. No public unsubscribe endpoint (RFC 8058) and no reply inbox (Phase 4).
- Nothing committed or pushed.

## 2026-11-28 — Phase 2: lead discovery (fictional data; real data locked)

**What**
- **Find Leads** page and job page:
  - area, categories (barbers optional) and a maximum;
  - progress, pause, resume and cancel;
  - the six statistics;
  - filters;
  - review: approve, reject, import, attach to an existing lead;
  - provenance and score factors for every result.
- **OpenStreetMap source.**
  - Reads local Geofabrik `.osm.pbf` extracts (two streaming passes) and uses OSM-wiki tag mapping.
  - Honest flags for missing names, missing contacts, old records and brands.
  - Licence `ODbL-1.0` and the source URL are stored; attribution is shown.
  - The public Overpass and Nominatim services are not used.
- **Website enrichment.**
  - robots.txt first; at most 3 pages; at least 2 s between requests; 2 sites at a time.
  - 10 s and 1.5 MB limits; HTML only; public IPs only.
  - Extracts name, email, phone, address, services, booking platform and URL (19 platforms), social links, contact page and company number, each with its source URL and timestamp. Emails are never guessed.
- **Companies House** (optional). A match is recorded only when the number on the business's own website agrees with the register. Name-only matches are "possible, verify by hand". Legal status is never set automatically.
- **Duplicates v2:** company number and street address + postcode, checked against the CRM and within the job.
- **Scoring v2:** six commercial factors (100), each explained. Legal status was removed from the score.
- **pg-boss pipeline:**
  - a collect job, then one enrich job per business;
  - singleton keys; retries with backoff (3 runs); 2 at a time;
  - a stale collect is reclaimed after a crash.
- **Two-key real-data gate** (`.env` key + Settings switch with a typed sentence, audit-logged). Closed by default. `DataOrigin` gained `REAL`; REAL records and imports are refused while it's closed.
- **The fictional-data guard is now unconditional** for FICTIONAL/TEST records. The old `realProspectDataAllowed` constant was removed, so nothing is weaker.
- Docs:
  - personal-data inventory;
  - OSM, website and Companies House notes;
  - decision 0003;
  - Manchester validation plan (not run).

**Why**
- Phase 2 as requested. The Algerian legal questions are unresolved, so everything is built and tested on fictional fixtures and stops before real records.

**Found while testing**
- Fixture records first linked to real `openstreetmap.org` / Companies House URLs. That could point at real, unrelated objects, and the fictional guard rightly refused it. Fixtures now use `.example` hosts.
- pg-boss rejects `retryDelayMax` without backoff. This would have failed a whole collect step; fixed in `enqueueEnrich`.
- A duplicate collect message could run a job twice at once. A collect job is now claimed atomically.
- Dynamic file paths made the production build trace the whole project; fixed with Turbopack ignore hints.
- In `npm run dev`, the database client cached across hot reloads didn't know the new tables, so Find Leads returned a 500 in the owner's running app. `src/lib/db.ts` now tags the cached client with the schema's model list and replaces a stale one (verified in the running app without a restart).

**Tests**
- 136 unit + 42 integration (178) and 14 browser tests pass. Typecheck, lint and the build are clean, with no warnings.
- Mutation check: forcing the gate open makes all 3 gate tests fail.

**Not done**
- No real data was read: no extract downloaded, no real website or API contacted.
- No email, outreach, AI, payments or deployment.
- **Nothing committed** (the owner asked to approve commits).
- `npm run db:rescore` was not run on the owner's database; it's in the README steps.
- The Phase 2 migration was applied to the owner's local database (additive only).

## 2026-11-28 — Fixes from the owner's first hands-on test

**What**
- Theme button: fixed accessible label ("Toggle dark mode"). The old label depended on the visitor's theme, which the server can't know, so dev mode showed a hydration-mismatch warning on every page.
- Sample data: salons that come with a verified legal status are now re-scored after it is set. Before, 7 of them showed "Legal status not verified" under Qualification while the Legal status box said "verified" (score 90 instead of 95).
- New `npm run db:rescore`: re-scores every active lead; unchanged leads are left alone. It was run once on the owner's local database (7 scores changed).

**Tests**: the seed test now checks that verified legal status and the latest score agree (it fails without the fix). 79 unit + integration and 12 browser tests pass. Typecheck and lint clean.

**Not done**: no Phase 2 work, no real-data access, nothing deployed.

## 2026-11-28 — Phase 1: CRM foundation

**What**
- New, separate repository (`D:\lumiere-growth-engine`), local git only.
- Next.js 16 + TypeScript + PostgreSQL 17 (embedded, 127.0.0.1) + Prisma 7 + pg-boss 12 + Tailwind/shadcn.
- Sign-in with scrypt passwords, server-side sessions, login rate limiting, optional TOTP 2FA (secret encrypted at rest, replay-protected).
- Lead database, lead profile, contacts (generic vs. person), manual legal-status verification, sources and field evidence.
- Deterministic scoring placeholder (no AI API), duplicate detection with merge/dismiss, CSV import (preview → commit) and export.
- 14-stage pipeline, timeline, notes, reminders and a background worker, dashboard analytics.
- Append-only audit log (database trigger).
- Fictional-data guard: only reserved example domains and Ofcom drama phone numbers are accepted.
- Phase 0 corrections recorded in `docs/decisions/0001-phase-0-corrections.md`.

**Why**
- Phase 1 as approved: a working, tested CRM on fictional data before any discovery, outreach or payments.

**Found while testing**
- React resets a form after a server action, so a validation error wiped what the user had typed. Actions now send the values back and the forms refill. A browser test guards it.
- The first local cluster was created with the Windows-1252 encoding. Clusters are now created as UTF-8.

**Tests**: 51 unit + 28 integration (79) and 12 browser tests, all passing. Typecheck and lint clean.
A mutation check (turning the real-data guard off) made 7 tests fail, as intended.

**Not done**
- Nothing deployed or hosted. No GitHub remote created (the `gh` CLI isn't installed).
- No email provider, AI provider or payment provider connected. No paid service used.
- No real prospect data. No change to the receptionist repo, n8n or the other client's bots.
- Manual payment recording (Phase 0 correction 3) is left for the payments phase, since it isn't in the Phase 1 list.
