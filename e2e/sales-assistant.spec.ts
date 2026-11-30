import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Phase 5 (M3a): the sales assistant on a fictional seed lead. (Named to run after
// calls.spec.ts, which expects an empty Calls & Visits log.) Claude's answer is
// a canned paste; the app sends nothing.
test.describe.configure({ mode: "serial" });

const creds = () => JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".data", "e2e", "credentials.json"), "utf8")) as { email: string; password: string };

async function login(page: Page) {
  const { email, password } = creds();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

const NAME = "Leith Walk Hair Rooms";
const answer = (message: string) =>
  "```json\n" +
  JSON.stringify({
    language: "en",
    salonInsights: ["Curly cuts specialist", "No online booking"],
    angle: "Curly-cut clients ask detailed questions out of hours",
    subject: "Out-of-hours questions at Leith Walk",
    message,
    reasoning: "Specific to their speciality.",
    theirIntent: "none",
    nextAction: "Follow up in 4 days",
    followUpInDays: 4,
    pricesQuoted: [],
    discountPercentOffered: null,
    escalate: false,
    escalationReason: "",
  }) +
  "\n```";

test("prepare with Claude, paste the answer, fix a flagged price, and record the email as sent by you", async ({ page }) => {
  await login(page);
  await page.goto("/leads");
  await page.getByLabel("Search").fill(NAME);
  await page.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("link", { name: NAME, exact: true }).click();
  await expect(page.getByRole("heading", { name: NAME })).toBeVisible();

  const card = page.locator("#assistant");
  await expect(card.getByText("nothing is ever sent from here")).toBeVisible();
  await card.getByRole("radio", { name: "Generate first email" }).click();
  await card.getByRole("button", { name: "Prepare with Claude" }).click();
  const prompt = card.getByLabel("Prompt for Claude");
  await expect(prompt).toHaveValue(/Name: Leith Walk Hair Rooms/);
  await expect(prompt).toHaveValue(/NO PRICES ARE CONFIGURED/);
  await expect(card.getByRole("link", { name: "Open claude.ai" })).toHaveAttribute("href", "https://claude.ai/new");

  await card.getByLabel(/Paste Claude's whole answer here/).fill(answer("Hi there, curly-cut clients often message after hours. Yasmine answers them for just £29 a month. Worth a 2-minute demo?"));
  await card.getByRole("button", { name: "Save Claude's answer as a draft" }).click();
  await expect(card.getByText(/Draft saved with 1 problem\(s\) to fix before sending/)).toBeVisible();
  const draft = card.getByTestId("sales-draft").first();
  await expect(draft.getByText(/Fix before sending: States an amount \(29\) but no prices are configured/)).toBeVisible();
  await expect(draft.getByText("Curly-cut clients ask detailed questions out of hours")).toBeVisible();

  await draft.getByLabel("Message", { exact: true }).fill("Hi there, curly-cut clients often message after hours. Yasmine answers them and books into your calendar. Worth a 2-minute demo?");
  await draft.getByRole("button", { name: "Save edits" }).click();
  await expect(card.getByText("Edits saved and checked again.")).toBeVisible();
  await expect(draft.getByText(/Fix before sending/)).toHaveCount(0);
  await expect(draft.getByText(/just reply "unsubscribe"/)).toBeVisible();
  await expect(draft.getByRole("link", { name: "Open in Gmail" })).toHaveAttribute("href", /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&to=hello%40leithwalk\.example/);

  await draft.getByRole("button", { name: "I sent it" }).click();
  await expect(card.getByText("Tick the box to confirm you sent this message yourself.")).toBeVisible();
  await draft.getByLabel("I sent this message myself").check();
  await draft.getByRole("button", { name: "I sent it" }).click();
  await expect(card.getByText(/Sent by you/)).toBeVisible();

  await page.goto("/calls");
  await expect(page.getByRole("link", { name: NAME }).first()).toBeVisible();
});

test("the playbooks live in Settings; with no packages Claude may not state prices", async ({ page }) => {
  await login(page);
  await page.goto("/settings#playbook");
  await expect(page.getByText(/What Claude knows about Yasmine \(version 1\)/)).toBeVisible();
  await expect(page.getByLabel("Demo website")).toHaveValue("https://hamzamihoubi.com");
  await expect(page.getByText(/No packages yet: Claude won't state any price/)).toBeVisible();
  await expect(page.getByText(/Automatic sending/).first()).toBeVisible();
  await expect(page.getByText(/Permanently off\. You personally review and send every email/)).toBeVisible();
});
