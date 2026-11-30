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
  /** Lead scoring is deterministic and local; no external AI API is called. */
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
