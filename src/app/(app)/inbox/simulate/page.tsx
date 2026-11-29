import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { toLocalInputValue } from "@/lib/format";
import { FAKE_REPLIES } from "@/lib/inbox/fixtures";
import { getSenderIdentity } from "@/lib/outreach/settings";
import { PageHeader } from "@/components/badges";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { simulateInboundAction } from "../actions";
import { ReplyExamples } from "../reply-examples";

export const metadata: Metadata = { title: "Simulate an incoming email" };

export default async function SimulateInboundPage() {
  await requireUser();
  const sender = await getSenderIdentity(prisma);
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Simulate an incoming email"
        description="For testing the inbox with fictional data. The fake inbound provider builds the message here; nothing is fetched from a mailbox and nothing is really received."
        actions={
          <Link href="/inbox" className="text-sm underline">
            Back to the inbox
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Message</CardTitle>
            <CardDescription>To reply to a campaign message, use &ldquo;Simulate a reply&rdquo; on that message instead: it fills in the reference for you.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={simulateInboundAction} className="grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="From" htmlFor="from">
                  <Input id="from" name="from" required placeholder="someone@salon.example" />
                </Field>
                <Field label="To" htmlFor="to">
                  <Input id="to" name="to" defaultValue={sender?.replyTo ?? "owner@lumiere.example"} />
                </Field>
              </div>
              <Field label="Subject" htmlFor="subject">
                <Input id="subject" name="subject" defaultValue="Re: AI receptionist" maxLength={300} />
              </Field>
              <Field label="Example" htmlFor="sim-example">
                <ReplyExamples targetId="sim-body" />
              </Field>
              <Field label="Text" htmlFor="sim-body">
                <Textarea id="sim-body" name="body" rows={6} required defaultValue={FAKE_REPLIES.QUESTION.body} />
              </Field>
              <Field label="Received (UK time)" htmlFor="receivedAt">
                <Input id="receivedAt" name="receivedAt" type="datetime-local" defaultValue={toLocalInputValue(new Date())} />
              </Field>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">References (optional)</summary>
                <div className="mt-2 grid gap-3">
                  <Field label="Provider message id" htmlFor="providerMessageId" hint="Reuse one to test duplicate rejection.">
                    <Input id="providerMessageId" name="providerMessageId" />
                  </Field>
                  <Field label="Message-ID" htmlFor="messageRef">
                    <Input id="messageRef" name="messageRef" />
                  </Field>
                  <Field label="In-Reply-To" htmlFor="inReplyTo" hint="A Message-ID of one of our sent messages, e.g. <lge-msg-…@outreach.lumiere-growth.invalid>">
                    <Input id="inReplyTo" name="inReplyTo" />
                  </Field>
                  <Field label="Thread id" htmlFor="threadRef">
                    <Input id="threadRef" name="threadRef" />
                  </Field>
                </div>
              </details>
              <div>
                <SubmitButton>Simulate incoming email</SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
        <Card className="content-start">
          <CardHeader>
            <CardTitle>How it is matched</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm text-muted-foreground">
            <p>1. A reference to one of our sent messages, if that message went to the sender.</p>
            <p>2. A thread already in the inbox, if it belongs to the sender.</p>
            <p>3. The exact sender address, if exactly one lead uses it.</p>
            <p>Anything else goes to Unmatched, where you link it by hand (audited). Nothing is matched by business name, and no contact or lead is created.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
