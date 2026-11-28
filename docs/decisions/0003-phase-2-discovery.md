# 0003 — Phase 2: lead discovery

Date: 2026-11-28.

| Decision | Why |
|---|---|
| **Fixture-first.** The whole engine is built and tested on fictional OSM data, fictional websites and a fictional register. | The Algerian legal gate is unresolved. The owner said: if the restrictions prevent safe real-data processing, build and test with fictional fixtures and stop before real records. |
| **Two-key real-data gate** (`.env` key + Settings switch with a typed sentence, audit-logged), closed by default | An explicit admin setting, as asked, which also can't be switched on by accident from the UI alone. Removing the `.env` key closes it immediately. |
| The Phase 1 constant `realProspectDataAllowed` was replaced by the gate | It is now a runtime gate. Nothing was weakened: FICTIONAL/TEST records **always** pass the fictional-data guard (before, the guard could be switched off by the constant). REAL records need the open gate. |
| `DataOrigin` gained `REAL` | Needed for the capability. Creating, importing or discovering REAL records is refused while the gate is closed (tested). |
| **OSM via local Geofabrik extracts**, not Overpass | Overpass's usage guidance asks commercial users to self-host or pay. Nominatim forbids bulk use. |
| No geocoding service; built-in city centres | Avoids Nominatim; radius search is approximate on purpose. |
| Fixture records link to `.example` hosts | So a fictional `node/9000001` never points at a real, unrelated OSM object or company. |
| Website reader: robots.txt first, ≤ 3 pages, ≥ 2 s gap, 2 sites at once, 10 s / 1.5 MB limits, public IPs only | The owner's requirements, plus protection against server-side request forgery from URLs found in the data. |
| Companies House: website number + name agreement only | "Matching must be conservative". A similar name is at most a possible match. |
| **Scoring v2**: six commercial factors summing to 100; legal status removed from the score | Commercial fit and legal eligibility must stay completely separate. Every factor is shown, including zeros. Existing leads are re-scored with `npm run db:rescore`. |
| Duplicates v2: company number (95) and street address + postcode (80) added | The owner's list. A candidate is compared with the CRM and with the other results in the same job. |
| Review before import; three ways out: import as new, attach to an existing lead, reject | "Never silently merge" and "do not import every result without review". Attaching fills only empty fields and keeps every source. |
| pg-boss jobs: one collect job + one enrich job per business (singleton keys, retries with backoff, 2 at a time); pause/resume/cancel through job status | Survives restarts (claimed jobs time out and are retried; stale COLLECTING is reclaimed). Every step is idempotent. |
