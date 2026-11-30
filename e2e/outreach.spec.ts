import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Phase 3: the whole outreach flow, simulated end to end on fictional seed data.
// Nothing leaves the computer: the app only has the fake email provider.
test.describe.configure({ mode: "serial" });

const creds = () =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".data", "e2e", "credentials.json"), "utf8")) as { email: string; password: string };

async function login(page: Page) {
  const { email, password } = creds();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

const status = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
const alert = (page: Page, text: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: text })).toBeVisible();

let campaignUrl = "";
let messageUrl = "";
let unsubscribeLink = "";

test("outreach starts locked: kill switch engaged, no policy, every lead blocked", async ({ page }) => {
  await login(page);
  await page.goto("/settings#outreach");
  await expect(page.getByText("Engaged: all sending is stopped.")).toBeVisible();
  await expect(page.getByText("Status: not configured")).toBeVisible();
  // No mailbox: Gmail needs the owner's own OAuth client first; the password form is offered.
  await expect(page.getByText(/Needs a free OAuth client from your own Google Cloud project/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save mailbox" })).toBeVisible();
  // Real records: the live policy can only be drafted while real data is off.
  await page.goto("/settings?policyCountry=GB&policyScope=LIVE#outreach");
  await expect(page.getByText("Outreach policy: GB, real records (live)")).toBeVisible();
  await expect(page.getByText("Real data is off (Settings → Real data): a live policy can be drafted but not marked reviewed")).toBeVisible();

  await page.goto("/campaigns");
  await expect(page.getByText("Kill switch engaged:")).toBeVisible();
});

test("configure the sender identity and a reviewed GB demo policy", async ({ page }) => {
  await login(page);
  await page.goto("/settings#outreach");
  await page.getByLabel("Your name").fill("Demo Sender");
  await page.getByLabel("Business name").fill("Lumière Demo Ltd");
  await page.getByLabel("Postal address").fill("1 Example Street, Testville, ZZ1 1ZZ");
  await page.getByLabel("Reply-to email").fill("hello@lumiere.example");
  await page.getByRole("button", { name: "Save sender identity" }).click();
  await status(page, "Sender identity saved.");

  // Marking it reviewed needs notes.
  await page.getByLabel("Company (verified) · generic business address").selectOption("ALLOW");
  await page.getByLabel(/I have reviewed these rules/).check();
  await page.getByRole("button", { name: "Save policy" }).click();
  await alert(page, "20+ characters");

  await page.getByLabel("Company (verified) · generic business address").selectOption("ALLOW");
  await page.getByLabel("Review notes").fill("E2E: fictional demo policy. Generic company addresses allowed; everything else needs review.");
  await page.getByLabel(/I have reviewed these rules/).check();
  await page.getByRole("button", { name: "Save policy" }).click();
  await status(page, "Policy saved and marked reviewed.");
  await page.reload();
  await expect(page.getByText(/Status: reviewed · version 1/)).toBeVisible();
});

test("create a campaign with the sample sequence and enrol a lead", async ({ page }) => {
  await login(page);
  await page.goto("/campaigns");
  await page.getByLabel("Campaign name").fill("E2E spring intro");
  await page.getByRole("button", { name: "Create campaign" }).click();
  await expect(page).toHaveURL(/\/campaigns\/[^/?]+\?tab=sequence/);
  campaignUrl = page.url().split("?")[0];
  await expect(page.getByRole("heading", { name: /E2E spring intro/ })).toBeVisible();
  await expect(page.getByText("Introduction").first()).toBeVisible();
  await expect(page.getByText("Final follow-up").first()).toBeVisible();

  await page.goto(`${campaignUrl}?tab=audience`);
  await page.getByLabel("Search").fill("Mersey");
  await page.getByRole("button", { name: "Apply and save filter" }).click();
  // Wait for the filter redirect to finish before acting on the list.
  await expect(page).toHaveURL(/q=Mersey/);
  await expect(page.getByText("1 lead(s) match")).toBeVisible();
  await page.getByLabel("Select Mersey Mane").check();
  await page.getByRole("button", { name: "Enrol selected" }).click();
  await status(page, /Enrolled 1 /);

  // Enrolling again does nothing: the lead is already in this campaign.
  await page.reload();
  await expect(page.getByLabel("Select Mersey Mane")).toBeDisabled();
});

test("record the per-contact legal-basis review, then draft and approve step 1", async ({ page }) => {
  await login(page);
  await page.goto(`${campaignUrl}?tab=recipients`);
  // One form per check that needs a human; each review answers its own check only.
  const forms = page.getByLabel(/: what you checked$/);
  await expect(forms.first()).toBeVisible();
  for (let i = 0; i < 3 && (await forms.count()) > 0; i++) {
    const before = await forms.count();
    await forms.first().fill("E2E: fictional company record, generic business address from the seed data.");
    await page.getByRole("button", { name: "Allow", exact: true }).first().click();
    await expect(forms).toHaveCount(before - 1);
  }
  await expect(page.getByText("Legal basis review recorded (allowed)")).toBeVisible();
  await expect(page.getByText(/Eligible/).first()).toBeVisible();

  await page.goto(`${campaignUrl}?tab=messages`);
  await page.getByRole("button", { name: "Draft step 1" }).click();
  await status(page, /Drafted 1 message/);
  await page.reload();
  await page.getByRole("link", { name: /Mersey Mane/ }).first().click();
  await expect(page).toHaveURL(/\/outreach\/messages\//);
  messageUrl = page.url();

  const body = await page.locator("#body").inputValue();
  expect(body).toContain("Mersey Mane");
  expect(body).not.toMatch(/\{\{|\[missing/);
  // The footer is built by the server and isn't part of the editable text.
  expect(body).not.toContain("/unsubscribe/");
  const footer = (await page.locator("#footer").textContent()) ?? "";
  expect(footer).toContain("Demo Sender, Lumière Demo Ltd");
  unsubscribeLink = footer.match(/https?:\/\/\S+\/unsubscribe\/\S+/)?.[0] ?? "";
  expect(unsubscribeLink).not.toBe("");

  // A footer or unsubscribe link typed into the text blocks approval.
  await page.locator("#body").fill(`${body}\n\nUnsubscribe here: https://evil.example/unsubscribe/x`);
  await page.getByRole("button", { name: "Save edits" }).click();
  await expect(page.getByText(/Remove the footer or unsubscribe link/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toBeDisabled();
  await page.locator("#body").fill(body);
  await page.getByRole("button", { name: "Save edits" }).click();
  await expect(page.getByRole("button", { name: "Approve" })).toBeEnabled();

  // Never approved just because it was generated: the confirmation is required.
  await page.getByRole("button", { name: "Approve" }).click();
  await alert(page, "Confirm that you've read the message");
  await page.getByLabel(/every statement in it is accurate/).check();
  await page.getByRole("button", { name: "Approve" }).click();
  // The approve form is replaced by the send form once approved.
  await expect(page.getByRole("button", { name: "Send (simulated)" })).toBeVisible();
});

test("the kill switch and campaign status stop a send; releasing both allows a simulated send", async ({ page }) => {
  await login(page);
  await page.goto(messageUrl);
  await page.getByRole("button", { name: "Send (simulated)" }).click();
  await alert(page, "kill switch is engaged");

  await page.goto("/settings#outreach");
  await page.getByRole("button", { name: "Release kill switch" }).click();
  await alert(page, "Tick the box");
  await page.getByLabel(/I understand this allows sending/).check();
  await page.getByRole("button", { name: "Release kill switch" }).click();
  await expect(page.getByText("Released: simulated sends, and real emails you send from your mailbox, can be recorded.")).toBeVisible();

  await page.goto(campaignUrl);
  await page.getByRole("button", { name: "Mark ready for review" }).click();
  await expect(page.getByRole("button", { name: "Activate (demo)" })).toBeVisible();
  await page.getByRole("button", { name: "Activate (demo)" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  await page.goto(messageUrl);
  await page.getByRole("button", { name: "Send (simulated)" }).click();
  await expect(page.getByText("Sent (simulated: nothing left this computer)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Simulate a reply" })).toBeVisible();

  // The follow-up is drafted automatically but still waits for approval.
  await page.goto("/outreach/queue");
  await expect(page.getByText(/Mersey Mane/).first()).toBeVisible();
});

test("a simulated reply lands in the inbox, stops the sequence, and is classified by hand", async ({ page }) => {
  await login(page);
  await page.goto(messageUrl);
  await page.getByLabel("Example reply").selectOption("INTERESTED");
  await page.getByRole("button", { name: "Simulate a reply" }).click();

  // The reply opens as a conversation, clearly labelled simulated, next to our simulated message.
  await expect(page).toHaveURL(/\/inbox\/c[a-z0-9]{20,}$/);
  const conversationUrl = page.url();
  await expect(page.getByRole("heading", { name: /Mersey Mane/ })).toBeVisible();
  await expect(page.getByText("Simulated reply · not really received")).toBeVisible();
  await expect(page.getByText("Simulated send · not really sent").first()).toBeVisible();
  await expect(page.getByText(/reply hold/).first()).toBeVisible();

  // Classify: Interested moves the lead, and suggests (but doesn't create) a task.
  await page.getByLabel("Category").selectOption("INTERESTED");
  await page.getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByText(/Suggested: Follow up with the interested salon/)).toBeVisible();
  await page.getByRole("button", { name: "Create task" }).click();
  await status(page, "Task created.");

  // An unsent draft: saved, never sent.
  await page.getByLabel("New draft").fill("Thanks for your reply. Would Tuesday at 10:00 suit you for a short call?");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page.getByText(/Draft · unsent/)).toBeVisible();

  // The pending follow-up was cancelled by the reply hold.
  await page.goto(`${campaignUrl}?tab=messages`);
  await expect(page.getByText("Cancelled").first()).toBeVisible();

  // The inbox, the lead and the task list all show it.
  await page.goto("/inbox?view=interested");
  await expect(page.getByRole("link", { name: /Mersey Mane/ })).toBeVisible();
  await page.goto("/reminders");
  await expect(page.getByText("Follow up with the interested salon: offer a short demo call")).toBeVisible();
  await page.goto(conversationUrl);
  await page.getByRole("link", { name: "Mersey Mane", exact: true }).click();
  await expect(page.getByText(/Conversations/).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /hello@merseymane\.example/ })).toBeVisible();
});

test("the public unsubscribe link needs a click, then suppresses the address everywhere", async ({ page, browser }) => {
  const anon = await browser.newContext();
  const p = await anon.newPage();
  const url = new URL(unsubscribeLink);
  await p.goto(url.pathname);
  await expect(p.getByText("Confirm and we won't email this address again.")).toBeVisible();
  await p.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(p.getByText("You're unsubscribed.")).toBeVisible();

  await p.goto("/unsubscribe/not-a-real-token");
  await expect(p.getByText("This link isn't valid.")).toBeVisible();
  await anon.close();

  await login(page);
  await page.goto("/suppressions");
  // Two entries for the address: the reply hold (liftable) and the unsubscribe (permanent).
  await expect(page.getByText("hello@merseymane.example", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Replied: outreach on hold").first()).toBeVisible();
  await expect(page.getByText("Unsubscribed", { exact: true })).toBeVisible();
  // Mersey Mane's address hold can be lifted; its unsubscribe can't (it has no lift form).
  await expect(page.getByLabel("Why lift the block on hello@merseymane.example")).toHaveCount(1);
});
