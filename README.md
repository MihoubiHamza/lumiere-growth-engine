# Lumière Growth Engine

A local sales CRM and lead-discovery tool for Lumière (AI receptionists for salons).
**Phase 1 (CRM) and Phase 2 (lead discovery) are done. Phase 3 (outreach engine) is done in demo mode, and Phase 4 (reply inbox) is built in demo mode: fictional data, a fake outbound provider and a fake inbound provider, so nothing is ever sent or received. See [`docs/roadmap.md`](docs/roadmap.md). Real data is locked until the legal review.**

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

### Outreach engine (Phase 3, demo mode)
- **Campaigns:** create, edit, duplicate, archive; statuses draft, ready for review, active (demo), paused, archived. Nobody is enrolled automatically.
- **Audience:** CRM filters plus hand selection. Each lead shows eligible / needs review / blocked, with reasons. A lead can't be enrolled twice.
- **Sequence editor:** steps with subject, body, order and delay. Variables (business name, verified first name, working website, city, services, booking platform, sender) with fallbacks and sections. A per-recipient preview shows where each value came from.
- **No invented facts:** missing data uses a fallback or blocks the message. Claims like "I visited your website" or compliments raise a warning.
- **Eligibility, separate from the score:** country policy (per recipient type; Unknown can never be Allow), legal form, email provenance, condition-specific human reviews, suppression and record state. Default: blocked. See `docs/compliance/outreach-eligibility.md`.
- **Approval queue:** every message is reviewed, edited, approved (with an accuracy confirmation) or rejected. Factual claims we can't back up block approval. Content, recipient, sender and eligibility are checked again at approval and at send.
- **Safeguards:** global suppression list (email, domain and subdomains, business; history protected by the database), global kill switch (engaged by default), campaign pause, per-recipient exclusion, one address per campaign, a server-built footer (sender identity and signed unsubscribe link) the text can't change, one atomic send per message, append-only outreach events.
- **Simulated tracking:** "Send (simulated)" uses the fake provider. You can simulate delivered, replied, bounced, unsubscribed and complained events. A bounce, unsubscribe or complaint stops every campaign writing to that address. A reply puts the address and the business on hold everywhere until you lift it. No open tracking, no pixels.
- **Provider research:** `docs/providers/email-providers.md`. No sending service reviewed allows unsolicited email, and the mailbox providers reviewed ban bulk unsolicited sending, so none is connected.

> This system is an operational safeguard, not a claim of legal compliance.

### Calls & visits (Phase 5, M1, fictional only)
- Log contact made outside the app on the lead page: phone calls, visits and one-to-one messages, with the outcome, objections, their words, notes (lead notes), a next step (a task) and an optional stage change. Nothing is dialled or sent.
- Every outbound call needs a **declared** TPS and CTPS check: you tick that you checked both registers yourself and give the time of each check (before the call, within 28 days, number not listed). The app records the declaration; it can't verify it.
- Outbound contact is refused while anything blocks it: a suppression or reply hold on the lead, the number (new "Phone number" suppression type) or the address, an email do-not-contact on the lead, or a blocked duplicate lead sharing the number or address. "They contacted us" needs a confirmation; on a blocked lead it is recorded and flagged, without a next step or stage change.
- The contact must fit the channel (phone for calls, SMS and WhatsApp; email for email). A logged contact only moves a lead forward, never out of Customer won, Lost or Suppressed. Each log is all-or-nothing.
- "Asked not to be contacted" adds permanent, audited do-not-contact entries for the lead and the number or address used, and stops every campaign.
- **Calls & visits** page: recent entries, channel and outcome counts, objection statistics.
- Real records are refused until the legal questions have written answers.

### Reply inbox (Phase 4, demo mode)
- **Inbox views:** All, Unread, Needs review, Needs reply, Interested, Questions, Objections, Not interested, Unsubscribed, Unmatched, Archived. Search, campaign filter, sorting, unread badge in the nav.
- **Conversation workspace:**
  - one timeline of our simulated messages (with campaign and step), the simulated replies, notes and events;
  - lead and contact details, outreach blocks, recent CRM activity.
  - Every simulated message is labelled "not really sent" or "not really received".
- **Matching:** a reference to our sent message, a thread, or the exact sender address, and only if it agrees with the sender. Unknown or ambiguous senders go to Unmatched with candidates (same address or the business's own domain), and you link them by hand (audited). Never by name; no contacts created; no leads merged.
- **Manual classification** (no AI): Interested, Question, Objection, Not interested, Unsubscribe, Out of office, Other.
  - Each has a fixed effect: pipeline stage, needs-reply, the objection or reason recorded, stopping follow-ups, permanent suppression.
  - Not interested is not an unsubscribe. Classification never lifts a reply hold or a suppression.
- **Reply holds:** a matched reply puts the address and the lead on hold and stops every campaign. Only an audited lift on the Suppression list removes it.
- **Opted-out people** (unsubscribed, complaint, do-not-contact) are never shown as prospects: they stay in Unsubscribed and Closed, with no suggestions or tasks, whatever the classification.
- **Merged leads:** replies follow the merge to the surviving lead, and conversations, notes, tasks and holds move with it.
- **Drafts:** plain-text, unsent replies you can edit, copy or discard. Nothing can be sent from the inbox.
- **Tasks:** the reminders, now with priority and a link to the conversation. Overdue, next 7 days, later, completed. Created only by you.
- **Fake inbound provider:** "Simulate a reply" on a sent campaign message, or "Simulate an incoming email" for any sender. Duplicate deliveries record nothing new. No webhook or mailbox exists.

## Safety boundaries

- **The app sends no real email itself, and makes no AI calls, payments or hosting.** These are constants in [`src/lib/safety.ts`](src/lib/safety.ts). Fictional records use `FakeEmailProvider` (simulated). To a real salon, you send the approved email from your own mailbox ("Open in my email app"), then click **I sent it**: the app records it and schedules the follow-up.
- **Outreach kill switch** (Settings → Outreach) is engaged by default. Real (`REAL`) records are blocked while real data is off, and each country needs a reviewed **live** policy (Settings → Outreach, Records: Real) before its salons are eligible.
- **Real data is OFF** by default and needs two keys:
  1. `LGE_REAL_DATA_GATE=owner-use` in `.env`, added by you by hand;
  2. the **Settings → Real data** switch, turned on with a typed sentence ("I will contact real businesses only where the law allows it").

  While it's off, extract files, live websites and Companies House are never touched, real (`REAL`) records can't be created, imported, logged or contacted. The Algerian legal questions remain open (`docs/compliance/algeria-law-18-07.md`); the gate is your decision, not a legal review.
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

## Trying outreach (simulated)

1. **Settings → Outreach:** save a sender identity. Set the GB demo policy (for example, allow companies with a generic address), write review notes, tick "reviewed" and save.
2. **Campaigns:** create a campaign with the sample 3-step sequence.
3. **Choose recipients:** filter, tick a lead (try Mersey Mane) and enrol it. Under **Recipients**, record a legal-basis review if one is needed.
4. **Messages:** press **Draft step 1**, open the draft, read it, tick the confirmation and approve.
5. Release the kill switch in Settings, then **Mark ready for review** and **Activate** on the campaign.
6. Press **Send (simulated)** on the message. Step 2 is drafted for 4 days later and waits in the **Approval queue**.
7. Press **Simulate replied**: the sequence stops and the follow-up is cancelled. The unsubscribe link in the footer opens a local confirmation page.

## Trying the inbox (simulated)

1. Follow "Trying outreach" up to a simulated send.
2. On the sent message, pick an example under **Simulate a reply** and submit. The conversation opens in the inbox.
3. Classify it (for example Interested), create the suggested task, and save a draft. The lead moves to Interested, and the pending follow-up is cancelled by the reply hold.
4. Try **Inbox → Simulate an incoming email** with `hello@velvetvine.example`: two leads share it, so it goes to Unmatched until you link it.

## Connecting a mailbox (test mode)

The app sends and reads email through one mailbox: Gmail now, or any mailbox with SMTP and IMAP later (for example `hello@yourdomain`). Switching only changes Settings → Mailbox. **Test mode:** it sends only to your own test addresses.

**Gmail (Google sign-in, no password stored):**
1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (free). Configure the OAuth consent screen: External, Testing, and add your own Gmail address as a test user.
2. Create an OAuth client ID. The redirect address must be exactly `http://127.0.0.1:3000/api/mail/google/callback` (shown in Settings). Google decides which client type accepts that address; try "Web application" first.
3. Put the client id and secret in `.env` as `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`, then restart the app and the worker.
4. Settings → Mailbox → **Connect Gmail**. Google warns that the app is unverified (it is your own app): continue. The refresh token is stored encrypted.
5. Add your second address under **Your own test addresses**, then **Send test email**.

**Own-address test of the whole flow:** switch real data on, review a live policy for the lead's country, add a real lead whose email is one of your test addresses, enrol it in an active campaign, approve the first email, and press **Send through my mailbox**. Reply to it from that address, then **Check for replies now** (or wait for the worker): the reply lands in the Inbox, the lead moves to Replied and the follow-up is cancelled.

**Other mailbox:** fill in the address, password, SMTP and IMAP hosts and ports.

## Sales assistant (Claude, copy and paste)

On every lead, the **Sales assistant** writes with Claude, using everything the CRM knows: the salon's research and score, the whole conversation (emails, logged calls, visits, Instagram and WhatsApp messages) and your two playbooks. **You send every message yourself.**

1. Choose what to write: first email, Instagram DM, WhatsApp message, follow-up, reply, objection response or negotiation response (and the channel). For an Instagram or WhatsApp reply, paste their message.
2. **Prepare with Claude**, **Copy prompt**, **Open claude.ai**, paste it into your own Claude chat.
3. Copy Claude's whole answer back and press **Save Claude's answer as a draft**.
4. The app checks it: prices and discounts must be ones you configured (never below your minimums), only your demo and booking links, no placeholders, length per channel. Problems show in red ("Fix before sending") or amber ("Check"). Claude's angle, what the salon needs, its reasoning and the next step are shown with the draft.
5. Edit if you like (checked again), then **Copy message** and **Open in Gmail** / **Open WhatsApp** (message pre-typed) / **Open Instagram DM**, and send it there.
6. Tick and press **I sent it**: it's recorded in Calls & Visits with the exact text (and their pasted message for an Instagram/WhatsApp reply), the lead moves to Contacted, and a follow-up task is created when Claude suggested one.

**Playbooks (Settings → Sales playbook):** what Yasmine does and can't do (checked against the receptionist project), the demo (https://hamzamihoubi.com), objections, tone, what never to say, when to hand over to you; and your **packages, minimum prices, maximum discount, payment terms and allowed concessions**. With no package configured, Claude may not state any price, and any amount it writes is flagged.

**Automatic sending is permanently off**: nothing is ever sent, replied to or followed up automatically.

## Tests

```powershell
npm test
npm run test:e2e
```

- `npm test`: **248 unit + 211 integration tests (459)**. Integration tests use a throwaway PostgreSQL and real pg-boss queues.
- `npm run test:e2e`: **35 browser tests** against a production build with its own database, the sample data and a running worker.
- No test touches an external website or API: discovery tests use fictional fixtures and a local test server, outreach tests use the fake provider, and mailbox tests use a fake SMTP transport, a fake IMAP inbox and a fake Google token endpoint.
- Also: `npm run typecheck`, `npm run lint`, `npm run build`.

## Project layout

| Path | What it is |
|---|---|
| `prisma/` | Schema and migrations (the first adds the audit-log trigger) |
| `src/lib/leads/` | Lead service (all writes), normalisation, duplicates, scoring, services vocabulary, fictional-data guard, queries |
| `src/lib/discovery/` | OSM tags/parsing/area/sources, website fetcher and extractor, Companies House, analysis, pipeline, review/import, worker handlers, fictional fixtures |
| `src/lib/outreach/` | Campaigns, sequences, personalisation, eligibility, policies, suppression, messages/approval, fake provider, kill switch |
| `src/lib/touchpoints/` | Calls & Visits log: vocabulary, TPS/CTPS screening rule, statistics (`rules.ts`) and logging on the existing Activity/Note/Reminder/Suppression systems (`service.ts`) |
| `src/lib/inbox/` | Fake inbound provider and fixtures, idempotent ingestion and matching, conversations (views, classification, linking, notes, drafts, tasks), timeline |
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
- Outreach (Phase 3):
  - Sending is simulated only. No provider is connected: no sending service reviewed allows unsolicited email, and the mailbox providers ban bulk unsolicited sending.
  - Only a GB policy can be edited in Settings. Other countries have no policy, so they're blocked.
  - The unsubscribe page is local (127.0.0.1) and needs a click; there's no public RFC 8058 one-click endpoint.
  - Simulated events come from buttons, not from a provider webhook.
- Sales assistant:
  - Copy and paste through claude.ai: Claude's quality, your subscription's usage limits. One-click generation through a Claude Code session is the next step (M3b).
  - The checks catch prices, discounts, links and placeholders in the text; they can't judge whether an argument is true. Read every draft.
  - Instagram and WhatsApp replies are pasted in by hand (no Meta or WhatsApp connection).
  - Drafts stay on a lead that is later merged into another one.
- Automatic sending: permanently off (`SAFETY.autoSendAllowed`); the M2b code is kept but can't run.
- Mailbox (test mode):
  - Tested only with fakes. The real Gmail and IMAP connections are untested until you connect your mailbox.
  - It sends only to your own test addresses; sending to prospects is a separate, later change.
  - Replies are read every 2 minutes only while the worker runs; nothing is read while the computer or worker is off. A new mailbox starts from "now".
  - Only replies to our emails, or mail from a lead's address, are stored. Bounce notices are recognised only when they quote our message id.
  - Gmail in "Testing" consent mode: Google may expire the sign-in after about a week; reconnect when the mailbox check reports an error.
  - "Reply unsubscribe" stops the sequence (every reply does) but is not yet classified automatically: classify it by hand.
- Inbox (Phase 4):
  - Inbound messages are simulated unless a mailbox is connected. Replies can't be sent from the inbox yet (drafts are copied by hand).
  - An unmatched conversation takes notes but not tasks until it is linked (tasks belong to a lead). It can't be linked to a lead that already has a conversation with the same address.
  - Suggested candidates come from the exact address or the business's own domain only. You can also search leads by name, city or address and choose one yourself; that choice is audited.
  - Classification is manual. Re-classifying never undoes a suppression, hold or history. Leaving Not interested brings a lead back from Lost; other stage changes stay.
  - Due emails are sent at their time only with automatic sending on (see above); otherwise each send is a click.
  - Domain blocks use a short built-in public-suffix list, not the full Public Suffix List.
  - A message idempotency key exists for a future provider. Exactly-once delivery depends on that provider's own guarantee.
  - Templates are plain text only.
- Revenue and payments arrive with Phases 4–5.
- No automated backups yet. Data lives in `.data/pg-dev` (git-ignored).
- `npm audit` reports a ReDoS advisory in a dependency of Prisma's CLI (`effect`). It affects the dev-time schema tool, not the app; the suggested "fix" downgrades Prisma. Not changed.

See [`docs/decisions/`](docs/decisions/) and [`CHANGELOG.md`](CHANGELOG.md).
