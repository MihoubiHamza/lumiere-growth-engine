// The provider-independent mailbox connector, with a fake SMTP transport, a fake
// IMAP session and a fake Google token endpoint: nothing leaves this computer.
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createLead, verifyLegalStatus } from "@/lib/leads/service";
import { createCampaign, enrollLeads, setCampaignStatus } from "@/lib/outreach/campaigns";
import { approveMessage, draftStep, sendThroughMailbox } from "@/lib/outreach/messages";
import { CONSERVATIVE_DEFAULT_RULES, savePolicy } from "@/lib/outreach/policy";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { ProviderRefused } from "@/lib/outreach/provider";
import { setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { findSuppressions } from "@/lib/outreach/suppression";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, setRealDataSetting } from "@/lib/real-data-gate";
import { sendMailboxTest } from "@/lib/mail/actions-core";
import { MailboxEmailProvider, type ImapSession, type MailTransport } from "@/lib/mail/connector";
import { buildAuthUrl, exchangeCode, refreshAccessToken, type Fetch } from "@/lib/mail/google-oauth";
import { checkMailbox } from "@/lib/mail/inbound";
import { disconnectMailbox, getMailbox, getMailboxSecret, getMailboxState, GMAIL_SERVERS, saveMailbox, setTestRecipients } from "@/lib/mail/settings";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
  process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client-id";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-client-secret";
});

const OWN = "owner.test@gmail.example";
const OTHER_OWN = "owner.second@gmail.example";
const SENDER = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: OWN };

/** A fake Google token endpoint. */
function fakeGoogle(): { fetch: Fetch; calls: URLSearchParams[] } {
  const calls: URLSearchParams[] = [];
  const idToken = ["x", Buffer.from(JSON.stringify({ email: OWN, email_verified: true })).toString("base64url"), "y"].join(".");
  const f = (async (_url: string, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body ?? ""));
    calls.push(body);
    const json = body.get("grant_type") === "authorization_code" ? { access_token: "a1", refresh_token: "refresh-secret-123", expires_in: 3600, id_token: idToken } : { access_token: "fresh-access", expires_in: 3600 };
    return new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as Fetch;
  return { fetch: f, calls };
}

/** A fake SMTP transport that records what would be sent. */
function fakeTransport() {
  const sent: Parameters<MailTransport["sendMail"]>[0][] = [];
  const factory = () => ({
    async sendMail(o: Parameters<MailTransport["sendMail"]>[0]) {
      sent.push(o);
      return { messageId: o.messageId };
    },
  });
  return { factory, sent };
}

/** A fake IMAP INBOX. */
function fakeImap(uidValidity = "77") {
  const box: { uid: number; source: Buffer }[] = [];
  let opened = 0;
  const open = async (): Promise<ImapSession> => {
    opened++;
    return {
      uidValidity,
      uidNext: (box.at(-1)?.uid ?? 0) + 1,
      async *fetchSince(from: number) {
        const list = box.filter((m) => m.uid >= from);
        // Like real IMAP, "n:*" returns the newest message even when n is past it.
        for (const m of list.length ? list : box.slice(-1)) yield m;
      },
      async close() {},
    };
  };
  const add = (raw: string) => box.push({ uid: (box.at(-1)?.uid ?? 0) + 1, source: Buffer.from(raw.replace(/\n/g, "\r\n")) });
  return { open, add, opened: () => opened };
}

function rawEmail(o: { from: string; to?: string; subject: string; body: string; inReplyTo?: string; messageId?: string }) {
  return [
    `From: ${o.from}`,
    `To: ${o.to ?? OWN}`,
    `Subject: ${o.subject}`,
    `Date: ${new Date(Date.now() - 60_000).toUTCString()}`,
    `Message-ID: ${o.messageId ?? `<${Math.random().toString(36).slice(2)}@mail.example>`}`,
    ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    o.body,
  ].join("\n");
}

async function connectGmail() {
  return saveMailbox(prisma, { config: { kind: "GMAIL_OAUTH", email: OWN, ...GMAIL_SERVERS, username: OWN, testRecipients: [OWN, OTHER_OWN] }, secret: "refresh-secret-123", actorId });
}

async function withRealData<T>(fn: () => Promise<T>): Promise<T> {
  process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
  try {
    await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId });
    return await fn();
  } finally {
    delete process.env[REAL_DATA_ENV_KEY];
  }
}

/** A real lead whose address is one of the owner's own (the own-address test). */
async function ownAddressCampaign(email = OTHER_OWN) {
  await savePolicy(prisma, {
    countryCode: "GB",
    scope: "LIVE",
    reviewed: true,
    rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW", CORPORATE_UNCLASSIFIED: "ALLOW" }, requireLegalBasis: false, requireContactProvenance: false },
    notes: "Own-address test policy",
    actorId,
  });
  await setSenderIdentity(prisma, SENDER, actorId);
  const { business } = await createLead(prisma, {
    input: lead({ name: "Own Address Salon", websiteUrl: "https://ownaddress.example", dataOrigin: "REAL" }),
    contacts: { emails: [{ value: email }] },
    source: { type: "MANUAL", sourceUrl: "https://directory.example/own" },
    actorId,
  });
  await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Test" }, actorId);
  const c = await createCampaign(prisma, { name: "Own-address test", countryCode: "GB" }, actorId, SAMPLE_STEPS);
  await enrollLeads(prisma, { campaignId: c.id, businessIds: [business.id], actorId });
  const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
  await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
  const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
  await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
  await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
  await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
  await setKillSwitch(prisma, false, actorId);
  return { business, c, m };
}

describe("mailbox settings and Gmail sign-in", () => {
  it("stores the secret encrypted, never in clear, and deletes it on disconnect", async () => {
    await connectGmail();
    const raw = JSON.stringify(await prisma.appSetting.findMany());
    expect(raw).not.toContain("refresh-secret-123");
    expect(await getMailboxSecret(prisma)).toBe("refresh-secret-123");
    expect((await getMailbox(prisma))?.email).toBe(OWN);
    await disconnectMailbox(prisma, actorId);
    expect(await getMailbox(prisma)).toBeNull();
    expect(await getMailboxSecret(prisma)).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: { in: ["mailbox.connect", "mailbox.disconnect"] } } })).toBe(2);
  });

  it("asks Google for offline access to Gmail with a state, and exchanges the code for a refresh token and the address", async () => {
    const url = new URL(buildAuthUrl({ clientId: "cid", state: "st4te", redirectUri: "http://127.0.0.1:3000/api/mail/google/callback" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe("https://mail.google.com/ openid email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("st4te");
    const g = fakeGoogle();
    expect(await exchangeCode({ code: "c0de", clientId: "cid", clientSecret: "sec", redirectUri: "http://127.0.0.1:3000/x" }, g.fetch)).toEqual({ refreshToken: "refresh-secret-123", email: OWN });
    expect((await refreshAccessToken({ refreshToken: "r", clientId: "cid", clientSecret: "sec" }, g.fetch)).accessToken).toBe("fresh-access");
    expect(g.calls.map((c) => c.get("grant_type"))).toEqual(["authorization_code", "refresh_token"]);
  });
});

describe("sending through the mailbox (test mode)", () => {
  it("the provider itself refuses anyone who isn't one of the owner's test addresses", async () => {
    const config = await connectGmail();
    const t = fakeTransport();
    const p = new MailboxEmailProvider(config, { user: OWN, accessToken: "a" }, t.factory);
    const email = { messageId: "m1", to: "someone@salon.example", from: { name: "Sam", email: OWN }, replyTo: OWN, subject: "Hi", text: "Hello", headers: { "Message-ID": "<lge-msg-1@outreach.lumiere-growth.invalid>" }, dataOrigin: "REAL" as const, idempotencyKey: "lge-msg-1" };
    await expect(p.send(email)).rejects.toBeInstanceOf(ProviderRefused);
    expect(t.sent).toHaveLength(0);
    const r = await p.send({ ...email, to: OTHER_OWN });
    expect(r.providerMessageId).toBe("<lge-msg-1@outreach.lumiere-growth.invalid>");
    expect(t.sent[0]).toMatchObject({ to: OTHER_OWN, from: { address: OWN }, messageId: "<lge-msg-1@outreach.lumiere-growth.invalid>" });
    expect(t.sent[0].headers["Message-ID"]).toBeUndefined();
  });

  it("an approved campaign email to the owner's own address goes out with every check, and schedules the follow-up", async () => {
    await withRealData(async () => {
      await connectGmail();
      const { business, c, m } = await ownAddressCampaign();
      const t = fakeTransport();
      const provider = new MailboxEmailProvider((await getMailbox(prisma))!, { user: OWN, accessToken: "a" }, t.factory);
      const sent = await sendThroughMailbox(prisma, { messageId: m.id, actorId, provider });
      expect(sent).toMatchObject({ status: "SENT", simulated: false, provider: "mailbox" });
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0].text).toMatch(/just reply "unsubscribe"/);
      expect(t.sent[0].headers["List-Unsubscribe"]).toBe(`<mailto:${OWN}?subject=unsubscribe>`);
      expect((await prisma.business.findUniqueOrThrow({ where: { id: business.id } })).stage).toBe("CONTACTED");
      expect(await prisma.outreachMessage.count({ where: { campaignId: c.id, status: "DRAFT" } })).toBe(1);
    });
  });

  it("a campaign email to a prospect is refused in test mode and stays approved", async () => {
    await withRealData(async () => {
      await connectGmail();
      const { m } = await ownAddressCampaign("bookings@realsalon.example");
      const t = fakeTransport();
      const provider = new MailboxEmailProvider((await getMailbox(prisma))!, { user: OWN, accessToken: "a" }, t.factory);
      await expect(sendThroughMailbox(prisma, { messageId: m.id, actorId, provider })).rejects.toThrow(/Test mode/);
      expect(t.sent).toHaveLength(0);
      expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("APPROVED");
    });
  });

  it("the test email goes only to a test address, with a fresh Google access token", async () => {
    await connectGmail();
    const g = fakeGoogle();
    const t = fakeTransport();
    await expect(sendMailboxTest(prisma, { to: "stranger@salon.example", actorId, fetch: g.fetch, transport: t.factory })).rejects.toThrow(/own test addresses/);
    await sendMailboxTest(prisma, { to: OWN, actorId, fetch: g.fetch, transport: t.factory });
    expect(t.sent[0]).toMatchObject({ to: OWN, subject: "Lumière Growth Engine: mailbox test" });
    expect(g.calls[0].get("grant_type")).toBe("refresh_token");
    await setTestRecipients(prisma, { recipients: ["Owner.Second@Gmail.Example", "not-an-address"], actorId });
    expect((await getMailbox(prisma))?.testRecipients).toEqual([OTHER_OWN]);
  });
});

describe("reading replies from the mailbox", () => {
  it("starts from now, files replies to our emails, skips personal mail, handles bounces, and never imports twice", async () => {
    await withRealData(async () => {
      await connectGmail();
      const g = fakeGoogle();
      const imap = fakeImap();
      imap.add(rawEmail({ from: "friend@personal.example", subject: "Old personal mail", body: "Not for the CRM" }));
      // First check: the existing mail is never imported.
      expect(await checkMailbox(prisma, { open: imap.open, fetch: g.fetch })).toMatchObject({ status: "started", imported: 0 });

      const { business, m } = await ownAddressCampaign();
      const t = fakeTransport();
      const provider = new MailboxEmailProvider((await getMailbox(prisma))!, { user: OWN, accessToken: "a" }, t.factory);
      const sent = await sendThroughMailbox(prisma, { messageId: m.id, actorId, provider });

      imap.add(rawEmail({ from: OTHER_OWN, subject: "Re: your email", body: "Yes, tell me more about the receptionist.", inReplyTo: sent.providerMessageId! }));
      imap.add(rawEmail({ from: "newsletter@shop.example", subject: "Sale!", body: "50% off" }));
      imap.add(rawEmail({ from: OWN, subject: "Note to self", body: "Own message" }));
      const r = await checkMailbox(prisma, { open: imap.open, fetch: g.fetch });
      expect(r).toMatchObject({ status: "ok", imported: 1, bounces: 0, skipped: 2 });

      const inbound = await prisma.inboundMessage.findMany();
      expect(inbound).toHaveLength(1); // personal mail is never stored
      expect(inbound[0]).toMatchObject({ fromEmail: OTHER_OWN, simulated: false, provider: "mailbox", matchMethod: "REFERENCE" });
      expect((await prisma.business.findUniqueOrThrow({ where: { id: business.id } })).stage).toBe("REPLIED");
      expect(await prisma.outreachMessage.count({ where: { businessId: business.id, status: "DRAFT" } })).toBe(0); // follow-up cancelled
      expect(await prisma.campaignEnrollment.findFirstOrThrow({ where: { businessId: business.id } })).toMatchObject({ status: "STOPPED" });

      // Running again finds nothing new.
      expect(await checkMailbox(prisma, { open: imap.open, fetch: g.fetch })).toMatchObject({ imported: 0, skipped: 0 });
      expect(await prisma.inboundMessage.count()).toBe(1);
      const state = await getMailboxState(prisma);
      expect(state).toMatchObject({ uidValidity: "77", lastUid: 4, lastError: null });
    });
  });

  it("a bounce notice quoting our email suppresses the address and stops the sequence", async () => {
    await withRealData(async () => {
      await connectGmail();
      const imap = fakeImap();
      await checkMailbox(prisma, { open: imap.open, fetch: fakeGoogle().fetch });
      const { m } = await ownAddressCampaign();
      const provider = new MailboxEmailProvider((await getMailbox(prisma))!, { user: OWN, accessToken: "a" }, fakeTransport().factory);
      const sent = await sendThroughMailbox(prisma, { messageId: m.id, actorId, provider });
      imap.add(rawEmail({ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", body: `Your message wasn't delivered.\n\nMessage-ID: ${sent.providerMessageId}` }));
      expect(await checkMailbox(prisma, { open: imap.open, fetch: fakeGoogle().fetch })).toMatchObject({ bounces: 1 });
      expect((await findSuppressions(prisma, { email: OTHER_OWN })).map((s) => s.reason)).toContain("BOUNCED");
      expect(await prisma.outreachEvent.count({ where: { type: "BOUNCED", simulated: false } })).toBe(1);
    });
  });

  it("does nothing while real data is off; a renumbered mailbox restarts from now; connection errors are recorded", async () => {
    await connectGmail();
    const imap = fakeImap();
    expect(await checkMailbox(prisma, { open: imap.open, fetch: fakeGoogle().fetch })).toMatchObject({ status: "real-data-off" });
    expect(imap.opened()).toBe(0);
    await withRealData(async () => {
      await checkMailbox(prisma, { open: imap.open, fetch: fakeGoogle().fetch });
      imap.add(rawEmail({ from: "x@salon.example", subject: "s", body: "b" }));
      const renumbered = fakeImap("78");
      renumbered.add(rawEmail({ from: "y@salon.example", subject: "s", body: "b" }));
      expect(await checkMailbox(prisma, { open: renumbered.open, fetch: fakeGoogle().fetch })).toMatchObject({ status: "started" });
      expect((await getMailboxState(prisma)).uidValidity).toBe("78");
      const broken = async () => {
        throw new Error("Invalid credentials (Failure)");
      };
      expect(await checkMailbox(prisma, { open: broken, fetch: fakeGoogle().fetch })).toMatchObject({ status: "error" });
      expect((await getMailboxState(prisma)).lastError).toMatch(/Invalid credentials/);
    });
  });
});
