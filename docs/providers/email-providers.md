# Email providers: research for Phase 3

**Status: no live provider is connected or recommended.** Phase 3 uses `FakeEmailProvider` only (`src/lib/outreach/provider.ts`).

Last checked: 28–29 November 2026. Policies change: re-read the live pages before any decision. These notes summarise each provider's own published policy. They are not legal advice, and one provider's policy says nothing about another's.

## The question

Can a provider be used to email UK salons that never opted in to hear from Lumière (cold B2B prospecting), even in small, targeted, hand-reviewed volumes?

There are two different kinds of service, and their policies answer different questions:
- **Sending services** (SendGrid, Mailgun, Postmark, Resend, Brevo, Amazon SES) send email for an application or a campaign.
- **Mailbox providers** (Google Workspace, Microsoft Exchange Online) host the owner's own mailbox, from which a person writes individual emails.

## Findings

| Provider | Kind | What its own policy says | Fit for cold B2B prospecting |
|---|---|---|---|
| Twilio SendGrid | Sending service | Affirmative consent is required for all non-transactional email. Consent can't come from a third party, a lead generator or a purchased list. Purchased or rented lists are prohibited. | No |
| Mailgun (Sinch) | Sending service | Non-transactional email only to people who gave clear, explicit, provable consent. Third-party, bought, rented or scraped lists are prohibited. | No |
| Postmark | Sending service | Unsolicited messages are grounds for suspension or termination (Terms, acceptable use). Its spam policy allows sending only to recipients who agreed to receive email from you, and bans purchased or rented lists. Re-checked 29 Nov 2026; no clause uses the words "cold outreach". | No |
| Resend | Sending service | Its AUP explicitly prohibits unsolicited messages, including cold outreach, purchased lists and scraped data. Re-checked 29 Nov 2026. | No |
| Brevo | Sending service | Scraped, acquired, purchased or third-party lists are forbidden; marketing needs opt-in consent. Re-checked 29 Nov 2026. | No |
| Amazon SES | Sending service | SES documentation: renting or purchasing lists violates the AWS AUP and isn't allowed under any circumstances. The AUP's own anti-spam wording was read only through a third-party copy on 29 Nov 2026: re-read aws.amazon.com/aup. | No |
| Azure Communication Services Email | Sending service | Built for transactional, bulk and marketing email. Needs an Azure subscription (paid). Its consent terms were not reviewed. | Unknown, not reviewed |
| Google Workspace (Gmail) | Mailbox provider | The Workspace AUP bans using the services to generate or facilitate **unsolicited bulk** commercial email. Gmail API outreach was already rejected in decision 0001. | **Bulk or automated sending: no.** Individual emails written by hand from the owner's mailbox are not what this clause addresses; they still need the legal answers below and must respect the provider's terms. |
| Microsoft Exchange Online | Mailbox provider | Exchange Online doesn't support bulk or high-volume email and applies an external-recipient rate limit; Microsoft points to Azure Communication Services for volume. | **Bulk sending: no.** Individual emails from the owner's mailbox are a different case, under the same conditions as above. |

## Conclusion

- **No sending service reviewed** permits sending to people who did not opt in.
- **The mailbox providers reviewed** ban bulk or high-volume unsolicited sending. Their policies don't prohibit a person writing an individual business email from their own mailbox. That is not permission to prospect: the law (UK PECR, UK GDPR, Algerian Law 18-07/25-11) decides that, and those answers are still pending.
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
- Postmark Terms of Service: https://postmarkapp.com/terms-of-service
- Postmark spam policy (Postmark-hosted page): http://pm.mtasv.net/
- Resend Acceptable Use Policy: https://resend.com/legal/acceptable-use
- Brevo Anti-Spam Policy: https://www.brevo.com/legal/antispampolicy/ and help article https://help.brevo.com/hc/en-us/articles/209405205
- Amazon SES sending review FAQs: https://docs.aws.amazon.com/ses/latest/DeveloperGuide/faqs-enforcement.html
- AWS Acceptable Use Policy: https://aws.amazon.com/aup
- Google Workspace and Cloud Identity Acceptable Use Policy: https://workspace.google.com/terms/use_policy.html
- Microsoft, Exchange Online external recipient rate limit: https://techcommunity.microsoft.com/blog/exchange/exchange-online-to-introduce-external-recipient-rate-limit/4114733
- Microsoft, Azure Communication Services email overview: https://learn.microsoft.com/azure/communication-services/concepts/email/email-overview
