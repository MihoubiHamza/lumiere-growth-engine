# Lumière Growth Engine

A local sales CRM and lead-discovery tool for Lumière (AI receptionists for salons).
**Phase 1 (CRM) is done. Phase 2 (lead discovery) is built and tested on fictional data; real data is locked until the legal review.**

It is completely separate from the Lumière receptionist repository and from n8n. It runs on this computer only.

## What it does

### CRM (Phase 1)
- **Sign-in** with a password (scrypt) and optional two-factor codes (TOTP). Sessions are server-side, rate-limited and expire.
- **Lead database**: search, filters, sort, pagination, create, edit, archive.
- **Lead profile**:
  - details and contacts (generic business address vs. a person);
  - legal status, verified by hand;
  - sources, with per-field evidence (where and when each value was found);
  - the score with all its factors.
- **Duplicate detection**: website domain, email, phone, company number, street address + postcode, name + postcode or city. A review queue lets you merge or mark "not a duplicate".
- **CSV import** (preview first, then commit) and **CSV export** (formula-injection safe).
- **Sales pipeline** (14 stages), **timeline**, **notes**, **reminders**, **dashboard**, and an **append-only audit log**.
- Dark/light mode, responsive down to phone width.

### Lead discovery (Phase 2): "Find Leads"
- Start a job:
  - **area:** city + radius, postcode area/district, or address town;
  - **categories:** hairdressers, beauty salons, nail salons, and barbers (optional);
  - a maximum number of results.
- Watch its progress, then pause, resume or cancel it.
- **Sources:**
  - **OpenStreetMap** (local Geofabrik extracts; see `docs/data-sources/openstreetmap.md`);
  - each business's **own website**, which is robots.txt-aware and rate-limited (`docs/data-sources/website-enrichment.md`);
  - **Companies House**, optional and conservative (`docs/data-sources/companies-house.md`).
- **Statistics:** businesses discovered, with a website, with a public email, possible duplicates, successfully enriched, needing manual review.
- **Review before import.** Approve, reject, import as new, or attach to an existing lead. Nothing is imported automatically, and nothing is merged silently.
- **Provenance:** every value keeps its source URL, method and timestamp, and imported leads keep every source (OSM with ODbL licence, website, Companies House).
- **Qualification v2:** a transparent, rule-based score (not AI) built from six factors that add up to 100:
  - category relevance (20);
  - website (15);
  - public contact channels (20);
  - appointment services (15);
  - booking platform (15);
  - completeness (15).

  Every factor is shown. **Legal status is not part of the score**: commercial fit and legal eligibility are separate.
- Jobs run in the **background worker** (pg-boss), so they survive restarts. They retry with growing delays, block duplicate jobs, and read at most 2 websites at a time.

## Safety boundaries

- **No email, no outreach, no AI calls, no payments, no hosting.** These are constants in [`src/lib/safety.ts`](src/lib/safety.ts).
- **Real-data discovery is OFF** and needs two keys:
  1. `LGE_REAL_DATA_GATE=legal-review-complete` in `.env` (only after the legal review);
  2. the **Settings → Real-data discovery** switch, turned on with a typed sentence.

  While it's off, extract files, live websites and Companies House are never touched, and real (`REAL`) records can't be created or imported.
- **Fictional and test records** must always use example domains (`example.com`, `.example`, `.test`…) and Ofcom drama phone numbers (e.g. `07700 900123`).
- See `docs/compliance/` (Algerian law notes, personal-data inventory).

## Stack

Next.js 16 · TypeScript · PostgreSQL 17 (embedded, 127.0.0.1) · Prisma 7 · pg-boss 12 · Tailwind 4 + shadcn/ui · Vitest · Playwright. Discovery adds `osm-pbf-parser-node`, `node-html-parser` and `ipaddr.js`.

PostgreSQL runs from the project folder with [`embedded-postgres`](https://github.com/leinelissen/embedded-postgres), with no Docker, so the n8n container is never touched. Run PowerShell as a **normal user**: PostgreSQL refuses to start as Administrator.

## First run (PowerShell, from this folder)

```powershell
npm install
npm run setup
```

Terminal 1 (keep open):

```powershell
npm run db
```

Terminal 2:

```powershell
npm run db:migrate
npm run user:create
npm run db:seed
npm run dev
```

Terminal 3 (needed for Find Leads and reminders):

```powershell
npm run worker
```

Open http://127.0.0.1:3000. After a scoring change (Phase 2 introduced scoring v2), run `npm run db:rescore` once to update existing scores.

## Trying lead discovery (fictional)

1. Make sure `npm run worker` is running.
2. Open **Find Leads**. Keep "Fictional demo data", Manchester, 10 km and the default categories, then press **Start discovery**.
3. The job page refreshes on its own. In under a minute you should see 18 businesses: 13 with websites, 5 with public emails, several duplicates, and some failed sites (timeout, oversized page, robots.txt block, PDF, private-address redirect).
4. Open "Score factors and sources" on a result to see where each value came from.
5. Approve one, press **Import approved**, and open the new lead: it has OSM, website and Companies House sources, and legal status is still "not verified".
6. "Velvet & Vine Hair Studio" is already in your CRM, so it shows **Attach to this lead**.

## Tests

```powershell
npm test
npm run test:e2e
```

- `npm test`: **136 unit + 42 integration tests (178)**. Integration tests use a throwaway PostgreSQL and real pg-boss queues.
- `npm run test:e2e`: **14 browser tests** against a production build with its own database, the sample data and a running worker.
- No test touches an external website or API: discovery tests use fictional fixtures and a local test server.
- Also: `npm run typecheck`, `npm run lint`, `npm run build`.

## Project layout

| Path | What it is |
|---|---|
| `prisma/` | Schema and migrations (the first adds the audit-log trigger) |
| `src/lib/leads/` | Lead service (all writes), normalisation, duplicates, scoring, services vocabulary, fictional-data guard, queries |
| `src/lib/discovery/` | OSM tags/parsing/area/sources, website fetcher and extractor, Companies House, analysis, pipeline, review/import, worker handlers, fictional fixtures |
| `src/lib/real-data-gate.ts` | The two-key real-data gate |
| `src/lib/queue.ts`, `src/worker/` | pg-boss queues and the background worker |
| `src/lib/auth/`, `src/lib/csv/` | Auth; CSV import/export |
| `src/app/` | Pages and server actions |
| `scripts/` | Local database, setup, account, seed, rescore, e2e server |
| `docs/` | Decisions, compliance, data sources, providers, validation plan |

## Known limits (honest list)

- One owner account. No roles yet.
- `x-forwarded-for` is trusted for the login rate limit; that must change before hosting. Cookies become `Secure` automatically with an `https://` `APP_URL`.
- The CSP allows `'unsafe-inline'` scripts.
- The audit trigger blocks UPDATE/DELETE, not TRUNCATE.
- Discovery:
  - It has only been run on fictional data. Real accuracy is unknown until the Manchester validation (`docs/validation/`).
  - Radius search uses approximate city centres from a built-in list; other places use a postcode or the address town.
  - OSM relations are skipped.
  - Websites that need JavaScript yield little.
  - Free-text addresses are limited to the postcode.
  - The private-address check runs before the request, so DNS rebinding is not fully prevented.
  - Reading a whole-country extract takes minutes; use regional extracts.
- The fictional-data guard can't tell whether a business *name* is real; it checks domains and phone numbers.
- Outreach metrics and revenue arrive with Phases 3–5.
- No automated backups yet. Data lives in `.data/pg-dev` (git-ignored).
- `npm audit` reports a ReDoS advisory in a dependency of Prisma's CLI (`effect`). It affects the dev-time schema tool, not the app; the suggested "fix" downgrades Prisma. Not changed.

See [`docs/decisions/`](docs/decisions/) and [`CHANGELOG.md`](CHANGELOG.md).
