# Changelog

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
