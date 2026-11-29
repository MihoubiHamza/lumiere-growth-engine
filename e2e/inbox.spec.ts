import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Phase 4: inbox matching and safety, with the fake inbound provider only.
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

async function simulate(page: Page, from: string, opts: { providerMessageId?: string; body?: string } = {}) {
  await page.goto("/inbox/simulate");
  await page.getByLabel("From").fill(from);
  if (opts.body) await page.getByLabel("Text").fill(opts.body);
  if (opts.providerMessageId) {
    await page.getByText("References (optional)").click();
    await page.getByLabel("Provider message id").fill(opts.providerMessageId);
  }
  await page.getByRole("button", { name: "Simulate incoming email" }).click();
}

test("the inbox and conversations need a signed-in owner", async ({ page }) => {
  for (const url of ["/inbox", "/inbox/simulate", "/inbox/anything", "/reminders"]) {
    await page.goto(url);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test("a signed-out server-action POST to the inbox is turned away", async ({ request }) => {
  const res = await request.post("/inbox/simulate", {
    headers: { "Next-Action": "0000000000000000000000000000000000000000", "Content-Type": "text/plain;charset=UTF-8" },
    data: "[]",
    maxRedirects: 0,
  });
  expect([302, 303, 307, 308]).toContain(res.status());
  expect(res.headers()["location"]).toMatch(/\/login$/);
});

test("an unknown sender goes to Unmatched, is never matched by name, and can be linked by your own choice", async ({ page }) => {
  await login(page);
  await simulate(page, "owner@velvet-vine-salon.example", { body: "Hi, Velvet & Vine here, is this about our bookings?" });
  // A conversation id (a cuid), so /inbox/simulate itself never counts as having arrived.
  await expect(page).toHaveURL(/\/inbox\/c[a-z0-9]{20,}$/);
  const url = page.url();
  await expect(page.getByRole("heading", { name: /Unmatched sender/ })).toBeVisible();
  await expect(page.getByText(/Unknown sender/).first()).toBeVisible();
  await expect(page.getByText("No lead uses this address or its domain. Nothing is matched by name automatically.")).toBeVisible();
  await expect(page.getByText("Simulated reply · not really received")).toBeVisible();

  // A note can be written before linking.
  await page.getByLabel("Note", { exact: true }).fill("Claims to be Lark Beauty Rooms");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Note added." })).toBeVisible();

  // Linking is the owner's decision: search, then choose.
  await page.goto(url);
  await page.getByLabel("Find a lead to link").fill("Lark");
  await page.getByRole("button", { name: "Search leads" }).click();
  await expect(page.getByText(/your choice; check it's the same business/)).toBeVisible();
  await page.getByRole("button", { name: "Link to this lead" }).first().click();
  await expect(page.getByRole("heading", { name: /Lark Beauty Rooms/ })).toBeVisible();
});

test("the Calls placeholder is marked as not scheduled, not as a Phase 4 feature", async ({ page }) => {
  await login(page);
  const calls = page.getByRole("navigation", { name: "Main" }).locator('[title="Not scheduled yet (see docs/roadmap.md)"]');
  await expect(calls).toContainText("Calls");
  await expect(calls).toContainText("Later");
});

test("an address shared by two leads is unmatched until linked by hand", async ({ page }) => {
  await login(page);
  // The seed has two leads (The Copper Comb, Copper Comb Barbers) with the same fictional address.
  await simulate(page, "hello@coppercomb.example", { providerMessageId: "e2e-dup-1" });
  await expect(page.getByRole("heading", { name: /Unmatched sender/ })).toBeVisible();
  await expect(page.getByText(/2 leads use this address/).first()).toBeVisible();
  const links = page.getByRole("button", { name: "Link to this lead" });
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(page.getByRole("heading", { name: /Copper Comb/ })).toBeVisible();
  await expect(page.getByText(/reply hold/).first()).toBeVisible();

  // Delivering the same message again records nothing new.
  await simulate(page, "hello@coppercomb.example", { providerMessageId: "e2e-dup-1" });
  await expect(page.getByRole("status").filter({ hasText: "Duplicate" })).toBeVisible();
});

test("inbox views, search and read state", async ({ page }) => {
  await login(page);
  // Both senders were linked by hand above, so the Unmatched queue is empty again.
  await page.goto("/inbox?view=unmatched");
  await expect(page.getByText("No conversations here.")).toBeVisible();
  await page.goto("/inbox?view=all");
  await expect(page.getByRole("link", { name: /owner@velvet-vine-salon\.example/ })).toBeVisible();
  await page.goto("/inbox?view=all");
  await page.getByLabel("Search conversations").fill("coppercomb");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("list", { name: "Conversations" }).getByRole("listitem")).toHaveCount(1);
  await page.getByRole("link", { name: /hello@coppercomb\.example/ }).click();
  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.goto("/inbox?view=archived");
  await expect(page.getByRole("link", { name: /hello@coppercomb\.example/ })).toBeVisible();
});
