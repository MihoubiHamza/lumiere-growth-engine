import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

// Phase 5 (M1): the Calls & Visits log, on fictional seed leads only. Nothing is dialled or sent.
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

/** A UK-time "YYYY-MM-DDTHH:mm" (for datetime-local inputs) some hours ago. */
const ukDateTime = (hoursAgo: number) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(Date.now() - hoursAgo * 3_600_000));
  const g = (t: string) => parts.find((x) => x.type === t)!.value;
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
};

async function openLead(page: Page, name: string) {
  await page.goto("/leads");
  await page.getByLabel("Search").fill(name);
  await page.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

const DECLARE = /I checked this number against the TPS and CTPS registers myself/;

async function fillScreening(form: Locator, tpsHoursAgo: number, ctpsHoursAgo: number) {
  await form.getByLabel("You checked TPS at (UK time)", { exact: true }).fill(ukDateTime(tpsHoursAgo));
  await form.getByLabel("TPS result you saw", { exact: true }).selectOption("not_listed");
  await form.getByLabel("You checked CTPS at (UK time)", { exact: true }).fill(ukDateTime(ctpsHoursAgo));
  await form.getByLabel("CTPS result you saw", { exact: true }).selectOption("not_listed");
}

test("Calls & visits is a real page and needs a signed-in owner", async ({ page }) => {
  await page.goto("/calls");
  await expect(page).toHaveURL(/\/login$/);
  await login(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Calls & visits" }).click();
  await expect(page.getByRole("heading", { name: "Calls & visits" })).toBeVisible();
  await expect(page.getByText("Nothing logged in this period.")).toBeVisible();
});

test("an outbound call needs a declared TPS/CTPS check; a valid one is logged with its objections", async ({ page }) => {
  await login(page);
  await openLead(page, "Steel City Salon");
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  // The screening is labelled as the owner's own declaration, not a verification.
  await expect(form.getByText(/it does not and\s+can.t check the registers/)).toBeVisible();
  await form.getByLabel("Outcome").selectOption("NOT_INTERESTED");
  await fillScreening(form, 40 * 24, 1); // TPS too old
  await form.getByLabel(DECLARE).check();
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "more than 28 days" })).toBeVisible();

  // Regression: dates without the declaration are refused.
  await fillScreening(form, 1, 1);
  await form.getByLabel(DECLARE).uncheck(); // the form keeps the earlier tick
  await form.getByLabel("Outcome").selectOption("NOT_INTERESTED");
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "registers yourself" })).toBeVisible();

  // Regression: a same-day check made after the call is refused (times, not dates).
  await form.getByLabel("When (UK time)").fill(ukDateTime(3));
  await fillScreening(form, 2, 4);
  await form.getByLabel("Outcome").selectOption("NOT_INTERESTED");
  await form.getByLabel(DECLARE).check();
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "TPS check must be before the call" })).toBeVisible();

  // A valid declared check, with objections, their words and a next step.
  await form.getByLabel("When (UK time)").fill(ukDateTime(3));
  await fillScreening(form, 4, 4);
  await form.getByLabel(DECLARE).check();
  await form.getByLabel("Outcome").selectOption("CALLBACK_REQUESTED");
  await form.getByLabel("Price").check();
  await form.getByLabel("Already uses a booking platform").check();
  await form.getByLabel("Their words (optional)").fill("Call me in January, it's too busy now.");
  await form.getByLabel("Next step (optional, creates a task)").fill("Call Steel City back in January");
  await form.getByLabel("Due (UK time)").fill(ukDateTime(-30 * 24));
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Nothing was sent or dialled" })).toBeVisible();

  // It's on the lead's timeline and in the task list.
  await page.reload();
  await expect(page.getByText(/Phone call on .*asked to be contacted later/).first()).toBeVisible();
  await page.goto("/reminders");
  await expect(page.getByText("Call Steel City back in January")).toBeVisible();

  // And on the dashboard: both dates, the declaration (not a verification) and the objection statistics.
  await page.goto("/calls");
  const recent = page.getByRole("list", { name: "Recent calls and visits" });
  await expect(recent.getByRole("link", { name: "Steel City Salon" })).toBeVisible();
  await expect(recent.getByText("TPS/CTPS check declared (not verified)")).toBeVisible();
  await expect(recent.getByText(/Happened .* · logged /)).toBeVisible();
  await expect(recent.getByText("“Call me in January, it's too busy now.”")).toBeVisible();
  const objections = page.getByRole("list", { name: "Objection statistics" });
  await expect(objections.getByText("Price")).toBeVisible();
  await expect(objections.getByText("Already uses a booking platform")).toBeVisible();
});

test("the contact list follows the channel: calls and WhatsApp list phone numbers, email lists addresses", async ({ page }) => {
  await login(page);
  await openLead(page, "Steel City Salon");
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  const contact = form.locator("#tp-contact");
  await expect(contact.locator("option", { hasText: "+441144960901" })).toHaveCount(1);
  await expect(contact.locator("option", { hasText: "@" })).toHaveCount(0);
  await form.getByLabel("Channel").selectOption("MESSAGE");
  await form.getByLabel("Sent by").selectOption("EMAIL");
  await expect(form.locator("#tp-contact").locator("option", { hasText: "+441144960901" })).toHaveCount(0);
  await form.getByLabel("Sent by").selectOption("WHATSAPP");
  await expect(form.locator("#tp-contact").locator("option", { hasText: "+441144960901" })).toHaveCount(1);
});

test("a Customer won lead can't be moved by a logged contact", async ({ page }) => {
  await login(page);
  await openLead(page, "Bluebell Spa & Beauty");
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  await expect(form.getByLabel("Move the lead to (optional)").locator("option")).toHaveCount(1); // only "Keep the current stage"
  await expect(form.getByText("The lead is in a final stage")).toBeVisible();
});

test("a phone number on the suppression list blocks calls to it", async ({ page }) => {
  await login(page);
  await page.goto("/suppressions");
  await page.getByLabel("Type").selectOption("PHONE");
  await page.getByLabel("Email, domain or phone number").fill("07700 900104");
  await page.getByLabel("Reason").selectOption("DO_NOT_CONTACT");
  await page.getByRole("button", { name: "Add to suppression list" }).click();
  await expect(page.getByText("+447700900104")).toBeVisible();

  await openLead(page, "Stokes Croft Studio");
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  await form.getByLabel("Outcome").selectOption("CONVERSATION");
  await fillScreening(form, 2, 2);
  await form.getByLabel(DECLARE).check();
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "phone do not contact" })).toBeVisible();
});

test("'Asked not to be contacted' on a visit suppresses the lead and blocks further contact", async ({ page }) => {
  await login(page);
  await openLead(page, "Headingley Hair House");
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  await form.getByLabel("Channel").selectOption("VISIT");
  await expect(form.getByLabel("You checked TPS at (UK time)", { exact: true })).toHaveCount(0); // visits need no screening
  await form.getByLabel("Outcome").selectOption("DO_NOT_CONTACT");
  await form.getByLabel("Their words (optional)").fill("Please don't come again.");
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Logged" })).toBeVisible();

  await page.goto("/suppressions");
  await expect(page.getByText("Headingley Hair House")).toBeVisible();
  await expect(page.getByText("Do not contact").first()).toBeVisible();

  // Trying to log more outbound contact is refused on the server.
  await openLead(page, "Headingley Hair House");
  await form.getByLabel("Channel").selectOption("VISIT");
  await form.getByLabel("Outcome").selectOption("CONVERSATION");
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "can't be contacted" })).toBeVisible();
});

test("they contacted us: needs a confirmation, and on a blocked lead is recorded and flagged without a next step", async ({ page }) => {
  await login(page);
  await openLead(page, "Headingley Hair House"); // suppressed by the previous test
  const form = page.getByRole("form", { name: "Log a call, visit or message" });
  await form.getByLabel("Channel").selectOption("VISIT");
  await form.getByLabel("Who started it").selectOption("INBOUND");
  await expect(form.getByText("Use this only when they started the contact", { exact: false })).toBeVisible();
  await form.getByLabel("Outcome").selectOption("CONVERSATION");
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Confirm that they contacted you first" }).first()).toBeVisible();

  await form.getByLabel("Channel").selectOption("VISIT");
  await form.getByLabel("Who started it").selectOption("INBOUND");
  await form.getByLabel(/They contacted us first/).check();
  await form.getByLabel("How they got in touch").fill("The owner walked into our pop-up stand");
  await form.getByLabel("Outcome").selectOption("CONVERSATION");
  await form.getByLabel("Next step (optional, creates a task)").fill("Follow up next week");
  await form.getByLabel("Due (UK time)").fill(ukDateTime(-24));
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "not with a next step or a stage change" })).toBeVisible();

  await form.getByLabel("Channel").selectOption("VISIT");
  await form.getByLabel("Who started it").selectOption("INBOUND");
  await form.getByLabel(/They contacted us first/).check();
  await form.getByLabel("How they got in touch").fill("The owner walked into our pop-up stand");
  await form.getByLabel("Outcome").selectOption("CONVERSATION");
  await form.getByLabel("Next step (optional, creates a task)").fill("");
  await form.getByRole("button", { name: "Log it" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Logged" })).toBeVisible();

  await page.goto("/calls");
  const recent = page.getByRole("list", { name: "Recent calls and visits" });
  await expect(recent.getByText("Recorded while blocked")).toBeVisible();
  await expect(recent.getByText("How they got in touch: The owner walked into our pop-up stand")).toBeVisible();
});
