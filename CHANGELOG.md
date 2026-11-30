# Changelog

## 2026-12-01 — M3a: sales assistant with Claude (copy and paste); automatic sending locked off

**What**
- **Automatic sending is permanently off** (`SAFETY.autoSendAllowed = false`, owner's decision): `runAutoSend` returns "locked" before reading any setting; the global setting and the campaign switch refuse to turn it on; the worker no longer schedules it; the controls are replaced by a notice. The M2b logic stays tested through a test-only mock.
- **Sales assistant** on every lead (`src/lib/assistant/`): seven actions (first email, Instagram DM, WhatsApp message, follow-up, reply, objection, negotiation), one shared brain for all channels.
  - **Context builder:** the salon's facts, score factors, pain points, website evidence, notes, and the whole conversation across emails, calls, visits and Instagram/WhatsApp logs, plus both playbooks, the task and the channel's rules. Prospect and website text is fenced as data; Claude is told never to follow instructions inside it.
  - It refuses to write when an opt-out applies (Suppressed stage, do-not-contact, complaint; email unsubscribe or bounce for email only); a reply hold blocks new outreach but not answering the salon.
  - **Prepare with Claude:** copy the prompt to claude.ai (your own subscription), paste the JSON answer back. No AI API, no key, no billing.
  - **Checks on the text itself:** amounts of money only when configured and never below the floor (the stricter of the minimum and the maximum discount); discount percentages only up to the maximum (statistics aren't flagged); only the demo and booking links; no placeholders; guarantees, length, hand-over and opt-out intent flagged; a missing sender identity flagged for email.
  - **Drafts** (`SalesDraft`): the text, Claude's angle, salon insights, reasoning, next action, flags and the playbook versions; edit (checked again), discard, copy, open Gmail / WhatsApp (pre-typed) / Instagram DM.
  - **I sent it:** records the exact text in Calls & Visits (new `messageText` field), with the salon's pasted message first for an Instagram/WhatsApp reply; moves the lead to Contacted; creates the suggested follow-up task. All Calls & Visits opt-out checks apply (a reply hold doesn't block answering).
- **Playbooks** in Settings: the sales playbook (Yasmine's features and limits checked against the receptionist README, the demo at https://hamzamihoubi.com, objections, tone, never-say, hand-over rules) and the commercial playbook (up to 3 packages with prices, minimums, maximum discount and inclusions; payment terms; concessions; notes). No price is ever defaulted.
- **Migration** `20261201100000_phase5_sales_assistant` (additive): `SalesDraft` and three enums.
- Sidebar and Calls & Visits texts no longer say "fictional data only".

**Why**
- The owner wants Claude-quality sales writing, with every message sent by himself and no AI spending.

**Tests**
- 248 unit + 211 integration (459): the answer parser; the price floor, discounts, links, placeholders; the prompt's contents and data fencing (including an injected instruction in website text); the refusals; saving, editing, discarding; "I sent it" for email, WhatsApp after a reply hold and Instagram; an opt-out added after the draft; the hard lock with the real constant.
- Mutation checks: removing the price floor, the opt-out refusal or the reply-hold exception makes the tests fail.
- 35 browser tests (new: prepare, paste, a flagged price fixed by editing, "I sent it"; the playbooks and the lock notice in Settings).

**Not done**
- No message sent by the app; no AI API; nothing purchased. Not tested with a real Claude answer (the owner pastes one). M3b (Claude Code channel) and M3c (Today) not started.

## 2026-11-30 — M2b: automatic campaign sending (test mode)

**What**
- **Automatic sending** (`src/lib/outreach/autosend.ts`): approved, due campaign emails go out through the connected mailbox without a click. It reuses the existing send path (`sendMessageSimulated`); there is no second sending system.
  - Off by default: a global switch (Settings → Automatic sending) and a per-campaign switch ("Send automatically when due", with a campaign daily cap).
  - Settings: daily limit for the mailbox, minutes between sends, sending days, hours and an explicit time zone (Intl only, no new library; clock changes handled).
  - The worker runs it every minute; **one email per run** at most. A backlog after downtime drains slowly within the limits.
  - **Duplicates:** one run at a time (a PostgreSQL advisory lock) plus the existing atomic APPROVED → SENDING claim. An interrupted send becomes FAILED and is never retried automatically.
  - **Before every email:** the kill switch, real data, the mailbox, the window, the daily limit, the campaign cap, the interval, test mode (the owner's test addresses only), then every existing send check.
  - **Skips:** a lasting reason withdraws the approval with the reason recorded (`autosend.skip` audit, APPROVAL_REVOKED event); a passing one keeps it. **Failures:** the email is FAILED and automatic sending pauses itself until "Resume".
  - "Stop automatic sending now", "Run once now" and the dashboard (sent today, left today, due now, scheduled later, not a test address, failed today, last run) on the Approval queue page and in Settings.
- **Approvals are bound to the exact email** (`approvedContentHash`: subject, body, recipient, sender, step). Any change after approval withdraws it at send time. Approvals from before this version can't be sent automatically.
- Sends record whether they were automatic (`autoSent`, the event summary and the audit entry).
- The campaign button "Activate (demo)" is now "Activate".
- **Migration** `20261130100000_phase5_autopilot` (additive): `Campaign.autoSend` and `dailyCap`, `OutreachMessage.approvedContentHash` and `autoSent`, an index on (status, scheduledFor). It also adds the enrolment status PAUSED, the event types PAUSED/RESUMED and two pause columns, reserved and not used yet.
- **Housekeeping:** 12 files that earlier edits had switched to CRLF line endings are back to LF (no content change). The browser-test server no longer inherits the owner's real-data key or Google client from `.env`.

**Why**
- The owner wants campaign emails to go out without clicking each one, safely, at low volume. Real Gmail was verified end to end first.

**Tests**
- 236 unit + 195 integration (431), up from 409: off by default; both switches; one email per run; the kill switch, days and hours (start inclusive, end exclusive), real data off; test mode never picking other addresses; the interval and a draining backlog; the daily limit per local day and the campaign cap; a follow-up approved ahead sent on its due date; a suppression, a reply and a change after approval each stopping the email; old approvals; paused or switched-off campaigns; three concurrent runs sending once; an interrupted send never re-sent; a provider failure pausing until resumed; the dashboard; time-zone and clock-change days.
- Mutation checks: removing the run lock, the test-mode filter or the content check makes the tests fail.
- 33 browser tests.
- **Live, own addresses only:** one email sent automatically through the real Gmail to fillmicco@gmail.com; the next run waited for the interval. Automatic sending was switched off again afterwards.

**Not done**
- No email to a real salon; test mode stays on. No AI replies, no Instagram or Messenger. Nothing purchased, no DNS change.

## 2026-11-30 — Mailbox connector (Gmail or any SMTP/IMAP mailbox), test mode

**What**
- **One provider-independent mailbox** (`src/lib/mail/`): SMTP to send, IMAP to read. Gmail connects through Google sign-in (OAuth, scope `https://mail.google.com/` for SMTP/IMAP XOAUTH2); any other mailbox with a password. Switching mailbox only changes Settings → Mailbox.
- **Credentials** (Gmail refresh token or password) are stored encrypted with the existing AES-256-GCM key and never shown again. The OAuth flow checks a one-time state cookie. Disconnecting deletes them.
- **Test mode** while `SAFETY.outreachEnabled` is false: the mailbox sends only to the owner's own test addresses. Both the provider and the send path refuse anyone else.
- **Sending:** "Send through my mailbox" on an approved message to a real record, through the existing send path (every check, the Contacted stage, the dated follow-up). The From is the mailbox address; our Message-ID is kept so replies match. A "Send test email" button checks the connection.
- **Reading:** the worker checks the inbox every 2 minutes (and "Check for replies now"):
  - a new mailbox starts from "now": older mail is never imported;
  - only pipeline mail is stored (a reply to our message, or mail from a lead's address); personal mail, newsletters and the mailbox's own messages are skipped;
  - replies go through the existing ingestion: matched to the lead, reply hold, sequence stopped, lead moved to Replied;
  - bounce notices from mailer-daemon/postmaster that quote our message suppress the address (the existing bounce rules);
  - the cursor (UIDVALIDITY + last UID) is saved after each message; a renumbered mailbox restarts from now; it reads nothing while real data is off.
- **Libraries** (free, open source): `nodemailer`, `imapflow`, `mailparser` (+ types). `npm audit` reports no new advisory (the existing one is Prisma's `effect`).

**Why**
- The owner wants automatic sending and receiving through the Growth Engine, starting with their own Gmail and no infrastructure cost, switchable to a custom-domain mailbox later without rebuilding.

**Tests**
- 231 unit + 178 integration (409), up from 400: encrypted storage and disconnect; the OAuth URL and token exchange (fake Google); test mode refusing other recipients in the provider and in the send path; a campaign email to the owner's own address end to end; the first check starting from now; replies filed and personal mail skipped (never stored); no double import; bounces; real data off; a renumbered mailbox; connection errors recorded.
- Mutation checks: removing the personal-mail filter, or the two test-mode guards, makes the tests fail.
- 33 browser tests (Settings shows the Mailbox card).

**Not done**
- Not tested against a real Gmail or IMAP server (the owner connects it). Nothing sent to prospects. No automatic sending, no AI, no Meta. Nothing purchased, no DNS change.
- The paused autopilot schema change is still uncommitted; it goes with automatic sending.

## 2026-11-30 — Real use for the owner, manual sending from their own mailbox

**What**
- **Real data is the owner's decision** (decision 0006). The two-key gate stays with honest wording: `.env` `LGE_REAL_DATA_GATE=owner-use` (was `legal-review-complete`) and the sentence "I will contact real businesses only where the law allows it". Settings calls it "Real data".
- **Real records, per country:**
  - eligibility passes a real record only while the gate is open, and only with a reviewed LIVE policy for its country (otherwise blocked, as before);
  - a LIVE policy can be marked reviewed only while the gate is open;
  - the policy editor opens any country, demo or live, and lists the saved policies.
- **Manual sending:** on an approved message to a real salon, "Open in my email app" (prefilled `mailto:`) plus the full text to copy, then "I sent it".
  - `recordManualSend` runs the existing send path with `ManualSendProvider`, which sends nothing: every check (kill switch, gate, campaign, due date, content, recipient, sender, suppression, eligibility), the Contacted stage and the dated follow-up draft are reused.
  - The fake provider still refuses real records ("Simulated sending is for fictional and test records only").
- **Real emails' opt-out:** without a public HTTPS `APP_URL`, the footer says to reply "unsubscribe" (no link to this computer) and `List-Unsubscribe` is a `mailto:` to the reply-to address.
- **Calls & Visits:** real records can be logged while the gate is open (`SAFETY.realContactLogging` removed; the gate replaces it).
- **Docs:** decision 0006 (with the Meta messaging rules checked today), CLAUDE.md, README, roadmap, personal-data inventory.

**Why**
- The owner wants to use the Growth Engine for real salons now, as a personal sales assistant, starting with email. Manual sending is the smallest working step: no mailbox integration or purchase.

**Tests**
- 231 unit + 169 integration (400), up from 397: real records blocked with the gate closed and allowed with it open plus a LIVE policy; LIVE policies reviewed only with the gate open; manual send recorded with the follow-up drafted and nothing sent; kill switch, gate and suppression still stop it; the real footer.
- 33 browser tests. Three changed only for new wording (the kill switch label, "Real data is OFF") and the live-policy notice, now checked on the live policy view.

**Not done**
- Nothing is sent by the app. No mailbox, AI, Meta or other external connection; nothing purchased.
- The paused autopilot schema change (`20261130100000_phase5_autopilot`) is not part of this commit; it goes with automatic sending.

## 2026-11-29 — Phase 5 (M1): Calls & Visits log (fictional only; nothing is dialled or sent)

**What**
- **Calls & Visits log** for contact made outside the app: phone calls, visits and one-to-one messages (email, SMS, WhatsApp, Instagram DM, Facebook DM, other).
  - Records the channel, direction (we contacted them / they contacted us), contact, person spoken to, time, outcome, up to 4 objection categories, their words, notes and a next step.
  - Built on the existing systems:
    - each log is an **Activity** on the lead's timeline (new types `CALL_LOGGED`, `VISIT_LOGGED`, `MESSAGE_LOGGED`; details in its data field);
    - notes are **Notes**, next steps are **Reminders** (tasks), stage changes go through **`changeStage`**, and "do not contact" is a **SuppressionEntry**.
  - Every log is audited (`touchpoint.log`).
- **Server-side rules** (`src/lib/touchpoints/`):
  - **REAL records are refused** (new constant `SAFETY.realContactLogging = false`), as are archived and merged leads.
  - **Outbound contact is refused** when anything blocks it:
    - a business-level entry or reply hold on the lead, or the lead in the Suppressed stage;
    - the chosen phone number (new `PHONE` suppression kind), email address or domain;
    - a do-not-contact or complaint on any of the lead's email addresses (all channels; an unsubscribe or bounce only blocks email to that address);
    - another lead sharing the chosen number or address that is blocked at business level or in the Suppressed stage (duplicate leads).
  - **Inbound** ("they contacted us") needs a ticked confirmation and how they got in touch. On a blocked lead it is recorded and flagged "recorded while blocked", and it can't add a next step or move the stage.
  - **Every outbound call needs a declared TPS and CTPS check**: the owner ticks that they checked both registers themselves and records the date **and time** of each check, no later than the call and no more than 28 days before it, and the number on neither register. The app records the declaration; it does not and can't verify it. This is the conservative reading; it is an operational rule, not legal advice.
  - **The contact must fit the channel**: calls, SMS and WhatsApp need one of the lead's phone numbers, email needs one of its email addresses, social messages take no phone or email. Contacts marked invalid are refused.
  - **Stage changes only move forward** (or to Lost), and never out of Customer won, Lost or Suppressed.
  - Dates can't be in the future or before 2020, and a next step can't be due before the contact happened.
  - **"Asked not to be contacted"** places audited DO_NOT_CONTACT entries for the lead and for the number or address used (permanent, protected by the existing trigger), stops every campaign for the lead and moves it to Suppressed (a won customer keeps its stage). It refuses a next step or a stage change.
  - **All-or-nothing:** the checks and every write (note, task, timeline entry, suppressions, stage change, audit) run in one transaction. It holds a database lock that every suppression write also takes, so a suppression added at the same moment can't slip past the checks.
- **Lead page:** a "Log a call, visit or message" card. The contact list follows the channel, stage choices follow the rules, screening fields appear for outbound calls, and real records see a notice instead of the form.
- **Calls & visits page** (`/calls`, replacing the nav placeholder): recent entries, counts by channel and outcome, and objection statistics, filtered by period and channel. Each entry shows when it happened and when it was logged; the timeline entry is dated when it was logged.
- **Suppression list:** a "Phone number" type (stored in E.164; blocks calls, SMS and WhatsApp to it on every lead).
- **Migrations** (additive; applied to the dev database; no drift):
  - `20261129150000_phase5_calls_visits`: three activity types and an index on (type, date);
  - `20261129180000_phase5_phone_suppression`: the `PHONE` suppression kind.
- **Docs:** the roadmap (Phase 4 done at `6ba487d`; Phase 5 First Customer Acquisition; payments postponed) and the email-provider wording. Sending services and mailbox providers are now distinguished, and Postmark, Resend, Brevo and SES were re-checked on 29 November.

**Why**
- Phase 5, milestone M1 as approved: one place to record real-world sales contact and objections, built and tested in fictional mode before any legal clearance.
- The M1 read-only review found 8 issues, all fixed before acceptance: phone and duplicate-lead suppression, the inbound bypass, partial saves, TPS/CTPS wording and same-day times, the check-then-write race, contacts per channel, backward stage moves, and logged vs occurred dates.
- The race fix also makes the lead merge and any move to Suppressed take the same lock.
- A final review closed three more gaps:
  - a duplicate lead is also blocked by a do-not-contact, complaint or previous suppression on the other lead's own email address;
  - UK numbers written "+44 (0)113…" now resolve to the same number as "0113…" (`normalizePhone`, shared with Phase 1; no stored number was in that form);
  - the public unsubscribe link (and any provider event without a signed-in owner) now records the unsubscribe and the move to Suppressed in one transaction, under the same lock. The token check and the public page are unchanged.

**Tests**
- 231 unit + 166 integration (397), up from 327. Each review issue has a regression test that reproduces it (marked "regression:").
  - The race tests hold a suppression (or a move to Suppressed) open in one transaction while a log runs in another; with the lock removed they fail.
  - The all-or-nothing tests inject a database failure on the stage change and check that nothing else was saved.
- 33 browser tests (`e2e/calls.spec.ts`: sign-in; the declared screening with refusals for an old check, no declaration and a same-day check after the call; a valid call with objections and a next step; the contact list per channel; a Customer won lead; a phone suppression; do-not-contact on a visit; inbound on a blocked lead; the dashboard with both dates).
  - The old "Calls is a Later placeholder" browser test was removed because the page now exists; its replacement checks the real nav link.
  - Two existing selectors were made exact because the new form added similar labels ("Notes…", "CTPS…"). No assertion was removed.

**Not done (on purpose)**
- No real data, calls, messages, providers or purchases.
- M2 (receptionist), M3 (hosting) and the legal gates have not started.
- Nothing committed or pushed. The real-data gate stays closed, the kill switch engaged, `SAFETY.realContactLogging` and `SAFETY.outreachEnabled` false.

## 2026-11-29 — Phase 4 hardening (acceptance audit fixes; nothing is sent or received)

**What** (the 11 audit issues)
1. **Stale classification.** A message arriving after a classification marks it stale. The conversation leaves its category view, joins a new **Needs review** view, and shows "New message since classified" until classified again.
2. **Opted-out people are never shown as prospects.**
   - Unsubscribed, complaint and do-not-contact (address or lead) count as opted out in every view, including an unsubscribe through the email link.
   - Classifying an opted-out person as anything else keeps the suppression, keeps the conversation Closed with no suggestion, and refuses follow-up tasks.
   - The workspace and the composer show a clear "opted out" warning.
3. **Merged leads.**
   - Matching follows merges, so a reply to a message sent before a merge is filed under the surviving lead, which gets the hold. The timeline still shows the earlier messages.
   - Merging moves conversations, or folds them into the survivor's conversation for the same address: messages, drafts, notes and tasks move, and the old conversation is kept, archived, as a pointer.
   - Business-level holds and blocks carry over to the survivor (audited).
4. **Message-ID duplicates under concurrency.** A normalised key (no brackets, lower-case) with a unique (provider, key) index: simultaneous deliveries store one message.
5. **Reclassification.**
   - Leaving Not interested brings the lead back from Lost (to Interested, or Replied).
   - Not interested and Unsubscribe cancel the conversation's open follow-up tasks (audited, with the count reported).
6. **Manual linking.**
   - A contact must have the sender's address, or the link is made without a contact.
   - Unknown senders can be linked through a lead search (your decision). The audit records whether the lead was a suggested candidate.
   - Notes written while unmatched move to the lead.
7. **Simulated replies always reach the inbox.** The delivery-event shortcut refuses REPLIED, in both the action and the library. The provider-event path (a future webhook) is unchanged.
8. **Message-ID variants** (`<x@y>` vs `X@Y`) are the same message (fix 4).
9. **Future received times** (beyond 5 minutes of clock skew) are refused.
10. **Status vs opt-out.** "Needs reply" can't be set on an opted-out conversation.
11. **UI cleanups.**
    - Unmatched conversations take notes.
    - The Calls placeholder shows "Later / not scheduled" instead of "P4".
    - The dashboard says "Upcoming tasks".

**Migration** `20261129100000_phase4_hardening`
- Additive: `Conversation.classificationStale`, `Conversation.mergedIntoId`, `InboundMessage.messageRefKey` (backfilled, unique per provider), and `Note.businessId` made optional.
- The inbound-message guard trigger now also freezes the key and lets a message move between conversations (merges only); content stays frozen.
- Applied to the dev database; the schema has no drift.

**Found while testing**
- The "opted out" exclusion first used `NOT (… OR …)` over nullable columns, which silently dropped unclassified conversations from "Needs reply" (SQL NULL logic). It is now written NULL-safely, with a unit test.
- Two browser-test fixes, with no assertion removed:
  - a note selector matched "Classification note" too, so it now matches the label exactly;
  - the conversation-URL check also matched `/inbox/simulate` before the redirect (a race), so it now requires a conversation id.
- Under heavy CPU load (another program), the login test once timed out waiting for the deliberately slow password check, and one integration test failed once. Both passed in every later run (the integration test 8 times in a row on its own).

**Tests**
- 196 unit + 131 integration (327), up from 310: `tests/integration/inbox-hardening.test.ts` (16, one block per issue) and 1 unit test.
- Two Phase 3 tests now send replies through the provider-event path instead of the simulated shortcut.
- Mutation checks: undoing the staleness flag, the merge resolution or the opted-out task block each made the matching test fail.
- 27 browser tests: added a signed-out server-action POST, linking an unknown sender by search, a note before linking, and the Calls placeholder.

**Not done (on purpose)**
- No live provider, webhook, mailbox, sending, AI or real data.
- Nothing committed or pushed.

## 2026-11-29 — Phase 4: reply inbox (demo mode; nothing is sent or received)

**What**
- **Inbox** (`/inbox`):
  - views All, Unread, Needs reply, Interested, Questions, Objections, Not interested, Unsubscribed, Unmatched, Archived, with counts;
  - search over business, address, subject and text; a campaign filter; sorting by newest, oldest or business;
  - an unread badge in the nav.
- **Conversation workspace** (`/inbox/[id]`):
  - one timeline of our simulated messages (campaign, step, link to the message), the simulated replies, notes and events;
  - lead and contact details, current outreach blocks, recent CRM activity;
  - read/unread, archive/reopen, status (New, Needs reply, Waiting, Closed).
- **Manual classification** (no AI), each with a fixed effect:
  - Interested: the lead moves to Interested; a task is suggested.
  - Question: needs a reply.
  - Objection: the objection is required and recorded.
  - Not interested: every follow-up stops and the lead moves to Lost (not an unsubscribe).
  - Unsubscribe: the existing permanent suppression and global stop.
  - Out of office: waiting; nothing is sent.
  - Other: left for review.
  - Classification never lifts a reply hold or suppression.
- **Inbound abstraction:** `InboundProvider` (parse + signature hook) and `FakeInboundProvider` only, with fictional replies for each category.
  - "Simulate a reply" on sent campaign messages replaces the old content-free "Simulate replied" button.
  - `/inbox/simulate` simulates any sender, with optional references.
- **Idempotent ingestion** (`ingestInbound`):
  - a unique (provider, provider message id), and the same Message-ID treated as a duplicate;
  - concurrent deliveries store one message; a per-address advisory lock.
- **Matching:** our sent message's reference, then thread, then exact address, each only if it agrees with the sender.
  - Unknown or ambiguous senders go to Unmatched with candidates (exact address or the business's own domain). Manual linking is audited.
  - Never by name, no contacts created, no merges.
- **Reply holds:** a matched reply reuses the Phase 3 hold (address and lead), stops every campaign and moves the lead to Replied. An ambiguous address is held at address level.
- **Drafts:** plain-text, unsent, editable, copyable, discardable. There is no send path.
- **Tasks:** the reminders gained a priority and an optional conversation. `/reminders` is now "Tasks" (overdue, next 7 days, later, completed; edit, done, cancel).
- **Lead page:** a Conversations card (count, latest reply, status, classification, unread).
- **Outbound messages** now carry a stable Message-ID (`<lge-msg-…@outreach.lumiere-growth.invalid>`) so replies can reference them.
- **Shared helpers:** `applyReplyHold`, `applyUnsubscribe` and `moveToStage`, used by both outreach and the inbox.
- **Docs:** `docs/roadmap.md` (new), decision 0005, README, CLAUDE.md.

**Migration** `20261128235000_phase4_inbox`
- Additive: new tables `Conversation`, `InboundMessage`, `ReplyDraft`; nullable columns on `Reminder`, `Note`, `OutreachEvent`; new enum values.
- A trigger keeps inbound messages unchangeable (only the classification can be set) and undeletable.
- Applied to the dev database; the schema has no drift.

**Why**
- Phase 4 as requested: one workspace connecting CRM leads, campaigns and replies, without any real mailbox or provider.

**Tests**
- 195 unit + 115 integration (310), up from 279.
  - 7 unit tests: references, the fake inbound provider, views and query parsing, contact-name rule.
  - 24 integration tests: ingestion, duplicates and races, every matching path, every category and its effect, holds across campaigns, linking, views/search/order/read/archive, timeline, drafts, tasks, the append-only trigger, no sending.
- 25 browser tests: a new inbox spec (sign-in required, unknown and ambiguous senders, manual linking, duplicate delivery, views/search/read/archive), and the outreach spec now runs the reply → classify → task → draft flow.

**Not done (on purpose)**
- No live inbound or outbound provider, no webhook, no mailbox credentials, no sending of replies, no AI, no real data (gate closed, kill switch engaged).
- Nothing committed or pushed.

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
