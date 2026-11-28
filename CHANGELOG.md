# Changelog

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
