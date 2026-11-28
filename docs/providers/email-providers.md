# Email providers: research for Phase 3

**Status: no live provider is connected or recommended.** Phase 3 uses `FakeEmailProvider` only (`src/lib/outreach/provider.ts`).

Last checked: 28 November 2026. Policies change: re-read the live pages before any decision. These notes summarise each provider's own published policy. They are not legal advice.

## The question

Can a provider be used to email UK salons that never opted in to hear from Lumière (cold B2B prospecting), even in small, targeted, hand-reviewed volumes?

## Findings

| Provider | What its own policy says | Fit for cold B2B prospecting |
|---|---|---|
| Twilio SendGrid | Affirmative consent is required for all non-transactional email. Consent can't come from a third party, a lead generator or a purchased list. Purchased or rented lists are prohibited. | No |
| Mailgun (Sinch) | Non-transactional email only to people who gave clear, explicit, provable consent. Third-party, bought, rented or scraped lists are prohibited. | No |
| Postmark | Earlier finding: no unsolicited email. **Not re-confirmed today**: re-read postmarkapp.com/terms before relying on it. | No (pending re-check) |
| Google Workspace (Gmail) | The Workspace AUP bans using the services to generate or facilitate unsolicited bulk commercial email. Gmail API outreach was already rejected in decision 0001. | No |
| Microsoft Exchange Online | Microsoft says Exchange Online doesn't support bulk or high-volume email and adds an external-recipient rate limit. It points to Azure Communication Services for volume. | No |
| Azure Communication Services Email | Built for transactional, bulk and marketing email. Needs an Azure subscription (paid). Its consent terms were not reviewed. | Unknown, not reviewed |
| Resend (Phase 0) | Its AUP forbids cold outreach. | No |
| Brevo (Phase 0) | Zero-tolerance anti-spam policy, consent required. | No |
| Amazon SES (Phase 0) | Purchased or third-party lists are banned. | No |

## Conclusion

- No mainstream transactional or marketing provider reviewed so far permits sending to people who did not opt in.
- So Phase 3 builds the architecture (the `EmailProvider` interface, List-Unsubscribe headers, event handling, suppression) and tests it with the fake provider only.
- Choosing a provider is a **separate decision** that needs:
  - a current policy that explicitly allows the intended use (URL, date and clause recorded here);
  - the UK PECR / UK GDPR review and the Algerian Law 18-07/25-11 review (`docs/compliance/`);
  - the owner's approval of the provider, the cost, the campaign, the recipients and the sending limits.
- Possible routes to evaluate later, without assuming any is allowed:
  - sending from the owner's own business mailbox, one message at a time (the mailbox provider's own terms still apply);
  - a provider built for B2B prospecting (needs a full AUP and legal review first).

## Sources

- Twilio SendGrid, Email Opt-in and Opt-out Requirements: https://support.sendgrid.com/hc/en-us/articles/4404315959835-Email-Opt-in-and-Opt-out-Requirements
- Twilio SendGrid, Email Prohibited Content Types and Uses: https://support.sendgrid.com/hc/en-us/articles/4404316003483-Email-Prohibited-Content-Types-and-Uses
- Twilio Email Policy: https://www.twilio.com/en-us/legal/service-country-specific-terms/email
- Mailgun Acceptable Use Policy: https://www.mailgun.com/legal/aup/
- Google Workspace and Cloud Identity Acceptable Use Policy: https://workspace.google.com/terms/use_policy.html
- Microsoft, Exchange Online external recipient rate limit: https://techcommunity.microsoft.com/blog/exchange/exchange-online-to-introduce-external-recipient-rate-limit/4114733
- Microsoft, Azure Communication Services email overview: https://learn.microsoft.com/azure/communication-services/concepts/email/email-overview
- Resend Acceptable Use Policy: https://resend.com/legal/acceptable-use
- Brevo Anti-Spam Policy: https://www.brevo.com/legal/antispampolicy/
- AWS Acceptable Use Policy: https://aws.amazon.com/aup
