# 0001 — Corrections to the Phase 0 plan

Date: 2026-11-28. Decided by the owner after reviewing the Phase 0 report.

## 1. Email: no Gmail API cold-outreach sender

- Gmail's Program Policies prohibit using Gmail to distribute spam or unsolicited commercial mail (owner's review). The Phase 0 idea of sending outreach from a Workspace mailbox through the Gmail API is **dropped**.
- Most transactional providers also forbid it: Resend's acceptable-use policy names cold outreach and scraped contacts; Brevo has zero tolerance for unsolicited mail; Amazon SES forbids bought lists.
- Phase 3 builds campaigns, AI drafts, an approval queue, follow-up scheduling and suppression/unsubscribe logic, with a **fake email provider** only.
- **Gate:** a real provider is chosen only after its current official acceptable-use policy is checked and explicitly permits targeted B2B prospecting of the kind we intend. Record the policy URL, the date and the exact clause.

## 2. Algerian law is a blocking requirement

- UK PECR compliance alone does not make outreach lawful from Algeria.
- Law 18-07 as amended by Law 25-11 (24 July 2025) must be reviewed. Research notes and open questions: [`../compliance/algeria-law-18-07.md`](../compliance/algeria-law-18-07.md).
- **Gate:** no real-data imports into foreign services and no real outreach until an Algerian legal professional or the ANPDP has reviewed those questions.
- The schema has no "real data" origin, and the app rejects real-looking contact details (see `src/lib/leads/fictional-guard.ts`).

## 3. Payments

- **Paddle** is a candidate only, not a confirmed solution. Our offering is an AI receptionist subscription **with setup and integration work**. Paddle says it is "not a good fit" when the primary offering is human services. Describe the real offering to Paddle and get written confirmation before building on it.
- **Lemon Squeezy is removed** as a candidate. The owner checked its documentation: new sign-ups are closed and the service shuts down on 31 March 2027.
- No real payment integration. The payments phase starts with a manual payment-recording interface.

## 4. Lead discovery

- No systematic or bulk use of the public Nominatim API (its usage policy forbids bulk geocoding and scraping).
- Research OSM data extracts, licensing, attribution and permitted use before building discovery: [`../data-sources/openstreetmap.md`](../data-sources/openstreetmap.md).
- Companies House enrichment and website checks stay planned, with **manual** verification of legal status.

## 5. Phase 1 scope

Local only, fictional data, the approved stack (Next.js, TypeScript, PostgreSQL, Prisma, pg-boss, Tailwind/shadcn, Vitest, Playwright). Stop at the end of Phase 1 for review. Phase 2 does not start automatically.
