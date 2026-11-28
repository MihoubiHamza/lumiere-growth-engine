# Lumière Growth Engine

A local sales CRM for Lumière (AI receptionists for salons). **Phase 1: CRM foundation.**

It is completely separate from the Lumière receptionist repository and from n8n.
It runs on this computer only, with fictional sample data.

## What Phase 1 does

- **Sign-in** with a password (scrypt) and optional two-factor codes (TOTP). Sessions are server-side, rate-limited and expire.
- **Lead database**: search, filters, sort, pagination, create, edit, archive.
- **Lead profile**: details, contacts (generic business address vs. a person), legal status verified by hand, sources and per-field evidence (where and when each value was found).
- **Qualification**: a local, rule-based score (0–100) with an explanation, pain points, value proposition, outreach angle and missing information. It is **not** marketing eligibility.
- **Duplicate detection**: website domain, email, phone, name + postcode or city. Review queue with merge or "not a duplicate".
- **CSV import** (preview first, then commit) and **CSV export** (formula-injection safe).
- **Sales pipeline**: the 14 stages, moved by hand, every move logged.
- **Activity timeline and notes** on every lead.
- **Follow-up reminders**, with a background worker (pg-boss) that flags due reminders.
- **Dashboard**: totals, stages, weekly discoveries, score spread, conversion milestones.
- **Audit log**: append-only (the database rejects UPDATE and DELETE).
- Dark/light mode, responsive down to phone width.

## What Phase 1 does not do (on purpose)

- No email is sent. No email provider is connected.
- No external AI API is called.
- No real prospect data: websites and emails must use reserved example domains (`example.com`, `.example`, `.test`…), and phones must be in Ofcom's drama ranges (e.g. `07700 900123`). Real-looking values are rejected.
- No payments, no hosting, no deployment.

These are constants in [`src/lib/safety.ts`](src/lib/safety.ts), not settings.

## Stack

Next.js 16 (App Router) · TypeScript · PostgreSQL 17 · Prisma 7 · pg-boss 12 · Tailwind 4 + shadcn/ui · Vitest · Playwright.

PostgreSQL runs from the project folder with [`embedded-postgres`](https://github.com/leinelissen/embedded-postgres) (real PostgreSQL binaries from npm). No Docker, so the n8n container is never touched. Everything listens on `127.0.0.1`.

## First run (PowerShell, from this folder)

```powershell
npm install
npm run setup
```

`setup` writes `.env` with a random local database password and encryption key. Nothing is printed.

Then, in **terminal 1** (keep it open):

```powershell
npm run db
```

In **terminal 2**:

```powershell
npm run db:migrate
npm run user:create
npm run db:seed
npm run dev
```

Open http://127.0.0.1:3000 and sign in. `user:create` asks for your email, name and password (12+ characters, hidden). `db:seed` loads 25 fictional salons.

If a score ever looks out of date (for example after changing the scoring rules), run `npm run db:rescore`.

Optional, **terminal 3**: `npm run worker` (marks due reminders every minute, cleans old sessions daily).

Turn on two-factor in **Settings**.

## Tests

```powershell
npm test
npm run test:e2e
```

- `npm test`: 51 unit + 28 integration tests (79). Integration tests start a throwaway PostgreSQL on a random local port and run the real migrations.
- `npm run test:e2e`: 12 browser tests. They build the app, start it on port 3100 with its own throwaway database, a generated test account and the sample data.
- Also: `npm run typecheck`, `npm run lint`.

## Project layout

| Path | What it is |
|---|---|
| `prisma/schema.prisma`, `prisma/migrations/` | Database schema; the first migration adds the audit-log trigger |
| `src/lib/leads/` | Lead service (all writes), normalisation, duplicates, scoring, fictional-data guard, queries |
| `src/lib/auth/` | Passwords, TOTP, sessions, login (no Next.js imports, so they're tested directly) |
| `src/lib/csv/` | Import (preview/commit) and export |
| `src/lib/reminders.ts`, `src/worker/` | Reminders and the background worker |
| `src/app/` | Pages and server actions |
| `scripts/` | Local database, setup, account, seed, e2e server |
| `docs/` | Decisions, compliance research, data-source and provider notes |

## Known limits (honest list)

- One owner account. No roles yet.
- `x-forwarded-for` is trusted for the login rate limit. That is fine on 127.0.0.1; it must be restricted to a trusted proxy before hosting.
- Session cookies are not `Secure` on plain `http://127.0.0.1`. They switch to `Secure` and `__Host-` automatically when `APP_URL` is `https://`.
- The CSP allows `'unsafe-inline'` scripts (Next.js hydration without nonces).
- The audit trigger blocks UPDATE/DELETE, not TRUNCATE by the database owner.
- Duplicate detection compares against up to 1,000 candidates per lead (fine for Phase 1 volumes).
- The fictional-data guard can't tell whether a business *name* is real. It only checks domains and phone numbers.
- Scoring is a rule-based placeholder, not AI.
- Outreach metrics (sent, delivered, replies…) and revenue are not on the dashboard yet; they arrive with Phases 3–5.
- Backups: none automated yet. The data lives in `.data/pg-dev` (git-ignored).

See [`docs/decisions/`](docs/decisions/) for why things are the way they are, and [`CHANGELOG.md`](CHANGELOG.md).
