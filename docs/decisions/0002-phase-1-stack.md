# 0002 — Phase 1 technical choices

Date: 2026-11-28.

| Choice | Why |
|---|---|
| **embedded-postgres** for the local database (PostgreSQL 17 from npm) | Docker Desktop wasn't running, and starting it would also start the live n8n container. This runs real PostgreSQL from the project folder, on 127.0.0.1 only. A Docker Compose file can be added for hosting later. |
| Clusters created with `--encoding=UTF8 --locale=C` | The first cluster picked up Windows-1252, which can't store "Lumière" or Arabic reliably. |
| Prisma 7 with the `@prisma/adapter-pg` driver | Prisma 7's supported setup; `prisma.config.ts` holds the connection. `src/lib/db.ts` refuses any non-loopback database in Phase 1. |
| Next.js **Cache Components off** | The template turns it on. Every page here is private and per-user, so always-dynamic rendering is simpler and safer. Revisit when Next.js makes it mandatory. |
| Own auth (scrypt + server sessions + TOTP) instead of a library | Small, fully tested surface; no third-party service; works offline. scrypt N=2^17, r=8, p=1 (OWASP). Session tokens stored as SHA-256 only. TOTP secrets AES-256-GCM encrypted. |
| `proxy.ts` only checks that a cookie exists | Real checks happen in every page and action (`requireUser()`), as the Next.js docs recommend. |
| Native `<select>` in forms | Works without JavaScript, posts with the form, accessible. shadcn's Base UI select is kept for later. |
| System fonts, no Google Fonts | No external request at build or run time. |
| Deterministic scorer behind a `LeadScorer` interface | No AI API in Phase 1; an AI scorer can plug in later with a fake provider in tests. |
| Fictional-data guard by domain and phone | The boundary "no real prospect data" is enforced in code, not only in the UI. Reserved domains: RFC 2606/6761. Phones: Ofcom drama ranges. |
| pg-boss for jobs | Uses the same PostgreSQL, no Redis. Phase 1 jobs: due reminders (every minute), session cleanup (daily). |
| Tests against real PostgreSQL | Integration and e2e tests each start their own throwaway cluster and run the real migrations, like the receptionist's real-JSON emulator tests. |
