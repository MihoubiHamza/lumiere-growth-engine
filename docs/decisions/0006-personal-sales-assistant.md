# 0006: A personal AI sales assistant, real use by the owner

Date: 30 November 2026. Decided by the owner.

## Context

The Growth Engine is the owner's own local tool for finding and winning salon clients internationally. The owner wants one simple assistant that:
- finds and qualifies salons;
- sends personalised email at low volume and follows up;
- reads replies and answers them with one shared AI responder, handing anything uncertain to the owner;
- later handles Instagram and Messenger conversations the same way.

## Decisions

1. **Real data is the owner's decision.** The two-key gate stays, with honest wording:
   - `.env`: `LGE_REAL_DATA_GATE=owner-use` (was `legal-review-complete`);
   - the Settings sentence: "I will contact real businesses only where the law allows it".
   The open Algerian Law 18-07/25-11 questions stay recorded; the gate is not a legal review.
2. **Per-country control stays.** A real lead is eligible only with a reviewed LIVE policy for its country. A LIVE policy can be marked reviewed only while the gate is open. Countries without one stay blocked.
3. **First step: manual sending.** The app prepares and checks the email; the owner sends it from their own mailbox and clicks "I sent it". `ManualSendProvider` records it (it sends nothing), so every send check, the follow-up scheduling and the history are reused unchanged.
4. **Real emails get a working opt-out.** Without a public HTTPS `APP_URL`, the footer asks the recipient to reply "unsubscribe" instead of showing a link to the owner's computer, and `List-Unsubscribe` is a `mailto:`.
5. **Order:** email first (connector, then automatic sending at low volume), one shared AI responder, then Instagram and Messenger.
6. **No purchases** (mailbox, API credits, domains) without the owner's approval. Development uses the owner's Claude subscription; the app's own AI uses a fake AI in tests until the owner buys API credits.

## Meta (Instagram and Messenger), checked on 30 November 2026

From Meta's developer documentation (not legal advice; re-check before building the connectors):

- **No cold DMs through the API.** Instagram: an app can send a message "only after an Instagram user has sent" one to the account. Messenger: the standard window opens when the person messages the Page (or clicks a button, a plugin, or a Click-to-Messenger ad).
- **Windows, kept separate per channel:**
  - Instagram: 24 hours after the person's last message (up to 7 days after a Click-to-Direct ad message).
  - Messenger: 24 hours for most user actions.
  - The 7-day **Human Agent** window is for a person replying by hand. The assistant never uses it for AI replies: AI replies only inside the 24-hour window, and after it the conversation goes to the owner.
- **Automation:** disclose that replies are automated where the law requires it (Meta recommends it always), and offer a path to a human.
- **Polling or webhooks:**
  - The Conversations API can read conversations and messages, but Meta describes it for inbox syncing; it returns only the 20 most recent messages of a conversation and skips Requests-folder conversations inactive for 30 days. Instagram's limit is 2 calls per second per account.
  - Webhooks are the real-time mechanism: a public HTTPS endpoint with a valid certificate (no self-signed), the verify-token handshake, `X-Hub-Signature-256` checks, a 200 response within 5 seconds. After an hour of failed deliveries Meta unsubscribes the app.
  - **Plan:** start with polling (works on this computer, no hosting), deduplicate by message id, and move to webhooks only if polling proves unreliable. Webhooks would need a public HTTPS tunnel or host.
- **Access:**
  - Standard Access is enough for an app used only by people with a role on it; for Instagram, "Standard Access is all your app needs" when it serves only your own professional account.
  - Advanced Access needs App Review and Business Verification, required when people without a role use the app.
  - **Unresolved:** whether receiving DMs from the public on your own Page under Standard Access is enough for Messenger (the docs are explicit only for Instagram), whether an individual can complete Business Verification, and what Live mode requires (privacy policy and data-deletion URLs). These are checked in the Meta developer dashboard before the connectors are built.
