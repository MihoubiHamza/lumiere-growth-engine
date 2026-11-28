// Hard-coded Phase 1 boundaries. These are constants on purpose: turning any of
// them on needs a code change, a review and a CHANGELOG entry, not a setting.
// See docs/decisions/0001-phase-0-corrections.md.
export const SAFETY = {
  /** No email provider is connected. Nothing can be sent. */
  outreachEnabled: false,
  /** Lead scoring is deterministic and local; no external AI API is called. */
  externalAiCalls: false,
  /** Only fictional/test records; real prospect data is blocked until legal review. */
  realProspectDataAllowed: false,
  /** No payment provider is connected. */
  paymentsEnabled: false,
  /** No hosting: the app and database listen on 127.0.0.1 only. */
  localOnly: true,
} as const;

export const SCORE_DISCLAIMER =
  "A lead score is a sales-fit estimate only. It is not evidence that a business may lawfully receive marketing.";
