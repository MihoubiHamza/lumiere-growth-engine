import { prisma } from "@/lib/db";
import { googleClient, redirectUri } from "@/lib/mail/google-oauth";
import { getMailbox, getMailboxState } from "@/lib/mail/settings";
import { formatDateTime } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { checkMailboxNowAction, connectPasswordMailboxAction, disconnectMailboxAction, sendMailboxTestAction, testRecipientsAction } from "./mailbox-actions";

const NOTICES: Record<string, string> = {
  connected: "Gmail connected.",
  "no-client": "Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in .env first, then restart the app.",
  "bad-state": "The Google sign-in couldn't be verified (it expired or came from elsewhere). Try again.",
  denied: "Google access was not granted.",
  failed: "Google sign-in failed. Check the OAuth client settings and try again.",
};

export async function MailboxSettings({ notice }: { notice?: string }) {
  const [mailbox, state] = await Promise.all([getMailbox(prisma), getMailboxState(prisma)]);
  const hasGoogle = googleClient() !== null;

  return (
    <Card id="mailbox">
      <CardHeader>
        <CardTitle>Mailbox</CardTitle>
        <CardDescription>
          The mailbox the app sends from and reads replies from: Gmail (Google sign-in) or any mailbox with SMTP and IMAP (for example a
          custom-domain address later). Switching only changes these settings. <strong>Test mode:</strong> it sends only to your own test addresses
          below. Replies are read every 2 minutes while the worker runs (<code>npm run worker</code>); nothing is checked while it is stopped. Only
          replies from leads are stored; the rest of your mail is never imported.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {notice && NOTICES[notice] ? <p className="rounded border px-2 py-1 text-xs">{NOTICES[notice]}</p> : null}
        {mailbox ? (
          <>
            <p>
              <span className="font-medium">Connected:</span> {mailbox.email} ({mailbox.kind === "GMAIL_OAUTH" ? "Gmail, Google sign-in" : `password · SMTP ${mailbox.smtpHost}:${mailbox.smtpPort} · IMAP ${mailbox.imapHost}:${mailbox.imapPort}`})
            </p>
            <p className="text-xs text-muted-foreground">
              Last check: {state.lastCheckAt ? formatDateTime(new Date(state.lastCheckAt)) : "never"}
              {state.lastResult ? ` · ${state.lastResult}` : ""}
              {state.lastError ? <span className="text-destructive"> · Error: {state.lastError}</span> : null}
            </p>
            <ActionForm action={testRecipientsAction} className="grid gap-2">
              <Field label="Your own test addresses" htmlFor="recipients" hint="One per line. In test mode the mailbox sends only to these.">
                <Textarea id="recipients" name="recipients" rows={2} defaultValue={mailbox.testRecipients.join("\n")} />
              </Field>
              <div>
                <SubmitButton variant="outline" size="sm">
                  Save test addresses
                </SubmitButton>
              </div>
            </ActionForm>
            <div className="flex flex-wrap items-end gap-3">
              <ActionForm action={sendMailboxTestAction} className="flex flex-wrap items-end gap-2">
                <Field label="Send a test email to" htmlFor="to">
                  <Input id="to" name="to" type="email" defaultValue={mailbox.testRecipients[0] ?? ""} className="h-8 w-64" />
                </Field>
                <SubmitButton size="sm">Send test email</SubmitButton>
              </ActionForm>
              <ActionForm action={checkMailboxNowAction}>
                <SubmitButton size="sm" variant="outline">
                  Check for replies now
                </SubmitButton>
              </ActionForm>
              <ActionForm action={disconnectMailboxAction}>
                <SubmitButton size="sm" variant="destructive">
                  Disconnect
                </SubmitButton>
              </ActionForm>
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-1">
              <p className="font-medium">Gmail</p>
              {hasGoogle ? (
                <a href="/api/mail/google/start" className="w-fit rounded-md border px-3 py-1.5 font-medium hover:bg-muted">
                  Connect Gmail
                </a>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Needs a free OAuth client from your own Google Cloud project, in .env: <code>GOOGLE_OAUTH_CLIENT_ID</code> and{" "}
                  <code>GOOGLE_OAUTH_CLIENT_SECRET</code>. Its redirect address: <code>{redirectUri()}</code>. See README → Mailbox.
                </p>
              )}
            </div>
            <ActionForm action={connectPasswordMailboxAction} className="grid gap-2 rounded-lg border p-3">
              <p className="font-medium">Other mailbox (SMTP + IMAP with a password)</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Email address" htmlFor="mb-email">
                  <Input id="mb-email" name="email" type="email" required />
                </Field>
                <Field label="Login (if not the address)" htmlFor="mb-user">
                  <Input id="mb-user" name="username" />
                </Field>
                <Field label="Password" htmlFor="mb-pass" hint="Stored encrypted; never shown again.">
                  <Input id="mb-pass" name="password" type="password" required autoComplete="off" />
                </Field>
                <span />
                <Field label="SMTP host" htmlFor="mb-smtp">
                  <Input id="mb-smtp" name="smtpHost" placeholder="smtp.example.com" required />
                </Field>
                <Field label="SMTP port" htmlFor="mb-smtp-port">
                  <Input id="mb-smtp-port" name="smtpPort" type="number" defaultValue={465} required />
                </Field>
                <Field label="IMAP host" htmlFor="mb-imap">
                  <Input id="mb-imap" name="imapHost" placeholder="imap.example.com" required />
                </Field>
                <Field label="IMAP port" htmlFor="mb-imap-port">
                  <Input id="mb-imap-port" name="imapPort" type="number" defaultValue={993} required />
                </Field>
              </div>
              <div>
                <SubmitButton variant="outline" size="sm">
                  Save mailbox
                </SubmitButton>
              </div>
            </ActionForm>
          </>
        )}
      </CardContent>
    </Card>
  );
}
