// Hard-coded Phase 1 boundaries. These are constants on purpose: turning any of
// them on needs a code change, a review and a CHANGELOG entry, not a setting.
// See docs/decisions/0001-phase-0-corrections.md.
export const SAFETY = {
  /**
   * No live email provider is connected: the app itself never sends real email.
   * Messages to real salons are sent by the owner from their own mailbox and
   * recorded with ManualSendProvider (it sends nothing).
   */
  outreachEnabled: false,
  /**
   * Automatic sending is PERMANENTLY OFF (owner's decision, M3a): the owner
   * personally sends every email, Instagram DM and WhatsApp message. No
   * automatic sends, replies or follow-ups. runAutoSend refuses, the setting
   * can't be switched on, and the worker doesn't schedule it.
   */
  autoSendAllowed: false,
  /**
   * No AI API is called by the app (no API key, no billing). Lead scoring is
   * deterministic; message writing uses Claude through the owner's own
   * subscription, by copy and paste (src/lib/assistant/).
   */
  externalAiCalls: false,
  /** No payment provider is connected. */
  paymentsEnabled: false,
  /** No hosting: the app and database listen on 127.0.0.1 only. */
  localOnly: true,
} as const;

// Real prospect data is not a constant: it is the two-key real-data gate in
// src/lib/real-data-gate.ts (an .env key plus a Settings switch), closed by default.
// It also governs logging contact with real records and recording manual sends.

export const SCORE_DISCLAIMER =
  "A lead score is a rule-based sales-fit estimate (not AI). It is not evidence that a business may lawfully receive marketing.";
