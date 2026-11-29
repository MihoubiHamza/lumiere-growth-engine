import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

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

test("sends signed-out visitors to the login page, and rejects a wrong password", async ({ page, request }) => {
  await page.goto("/leads");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill(creds().email);
  await page.getByLabel("Password").fill("definitely the wrong password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Email or password is incorrect." })).toBeVisible();

  const api = await request.get("/api/leads/export");
  expect(api.status()).toBe(401);
});

test("serves security headers", async ({ request }) => {
  const res = await request.get("/login");
  const h = res.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-powered-by"]).toBeUndefined();
});

test("overview shows the seeded fictional data", async ({ page }) => {
  await login(page);
  const total = page.getByRole("link", { name: /Total leads/ });
  await expect(total).toContainText("25");
  await expect(page.getByText("Pipeline", { exact: true })).toBeVisible();
  await expect(page.getByText("Upcoming tasks")).toBeVisible();
});

test("search, filter and open a lead, then move it through the pipeline with a note and reminder", async ({ page }) => {
  await login(page);
  await page.goto("/leads");
  await page.getByRole("searchbox", { name: "Search" }).or(page.getByLabel("Search")).fill("copper");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("link", { name: "The Copper Comb" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Copper Comb Barbers" })).toBeVisible();
  await expect(page.getByText("2 leads match")).toBeVisible();

  await page.getByRole("link", { name: "The Copper Comb" }).click();
  await expect(page.getByRole("heading", { name: "The Copper Comb" })).toBeVisible();
  await expect(page.getByText("A lead score is a rule-based sales-fit estimate")).toBeVisible();

  await page.getByLabel("Pipeline stage").selectOption("INTERESTED");
  await page.getByPlaceholder("Why the move?").fill("Owner asked for a demo");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("Moved from Qualified to Interested")).toBeVisible();

  await page.getByLabel("Note", { exact: true }).fill("Prefers calls after 6pm (fictional).");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByText("Prefers calls after 6pm (fictional).").first()).toBeVisible();

  await page.getByLabel("Follow up on").fill("Send demo link");
  await page.getByRole("button", { name: "Set reminder" }).click();
  await expect(page.getByText("Reminder set: Send demo link")).toBeVisible();
});

test("creates a lead by hand and blocks real-looking contact details", async ({ page }) => {
  await login(page);
  await page.goto("/leads/new");
  await page.getByLabel("Business name").fill("Playwright Test Salon");
  await page.getByLabel("City / town").fill("York");
  await page.getByLabel("Business email").fill("owner@gmail.com");
  await page.getByRole("button", { name: "Create lead" }).click();
  await expect(page.getByText("Confirm that this record is fictional or test data.")).toBeVisible();
  // Regression: an error must not wipe what was typed.
  await expect(page.getByLabel("Business name")).toHaveValue("Playwright Test Salon");
  await expect(page.getByLabel("City / town")).toHaveValue("York");

  await page.getByLabel(/This record is fictional/).check();
  await page.getByRole("button", { name: "Create lead" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "not on a reserved example domain" }).first()).toBeVisible();

  await page.getByLabel("Business email").fill("info@playwright-salon.example");
  await page.getByLabel("Phone").fill("07700 900999");
  await page.getByLabel(/This record is fictional/).check();
  await page.getByRole("button", { name: "Create lead" }).click();
  await expect(page.getByRole("heading", { name: "Playwright Test Salon" })).toBeVisible();
  await expect(page.getByText("info@playwright-salon.example").first()).toBeVisible();
  await expect(page.getByText("Generic business address").first()).toBeVisible();
});

test("imports a CSV through preview and commit", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  const csv = [
    "name,city,postcode,website,email,phone",
    "Import One Salon,York,YO1 9ZZ,https://importone.example,hello@importone.example,07700 900201",
    "Import Two Barbers,York,YO1 9ZY,,,07700 900202",
    "Real Looking Salon,York,,https://real-salon.co.uk,,",
  ].join("\n");
  await page.getByLabel(/CSV file/).setInputFiles({ name: "york.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByLabel(/fictional or test data only/).check();
  await page.getByRole("button", { name: "Preview import" }).click();

  await expect(page.getByRole("heading", { name: "york.csv" })).toBeVisible();
  await expect(page.getByText("Import 2 valid row(s)?")).toBeVisible();
  await expect(page.getByText(/Row 3 · fictional/)).toBeVisible();
  await page.getByRole("button", { name: "Import now" }).click();
  await expect(page.getByText("Imported 2 lead(s), skipped 0")).toBeVisible();
  await expect(page.getByRole("link", { name: "Import One Salon" })).toBeVisible();
});

test("exports leads as CSV with formula protection", async ({ page }) => {
  await login(page);
  const res = await page.request.get("/api/leads/export?city=York");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-disposition"]).toContain("attachment");
  const body = await res.text();
  expect(body.startsWith("﻿id,name,")).toBe(true);
  expect(body).toContain("Import One Salon");
  expect(body).toContain("'+447700900201");
});

test("reviews and merges a duplicate", async ({ page }) => {
  await login(page);
  await page.goto("/duplicates");
  await expect(page.getByText(/Match \d+%/).first()).toBeVisible();
  const before = await page.getByText(/Match \d+%/).count();
  await page.getByRole("button", { name: "Keep this one, merge the other into it" }).first().click();
  await expect(page.getByText(/Match \d+%/)).toHaveCount(before - 1);
});

test("pipeline board moves a lead between stages", async ({ page }) => {
  await login(page);
  await page.goto("/pipeline");
  await expect(page.getByRole("heading", { name: "Customer won" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lost", exact: true })).toHaveCount(0);
  await page.getByLabel("Stage for Riverside Cuts").selectOption("NEEDS_VERIFICATION");
  await page.getByLabel("Stage for Riverside Cuts").locator("..").getByRole("button", { name: "Move" }).click();
  const column = page.getByRole("region", { name: "Needs verification" });
  await expect(column.getByRole("link", { name: "Riverside Cuts" })).toBeVisible();
});

test("settings shows safety boundaries and the append-only audit log", async ({ page }) => {
  await login(page);
  await page.goto("/settings");
  await expect(page.getByText("Fixed safety boundaries")).toBeVisible();
  await expect(page.getByText("Off · No live email provider is connected.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "lead.merge" }).first()).toBeVisible();
});

test("dark mode toggle and mobile layout", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(!isDark);

  await page.setViewportSize({ width: 375, height: 812 });
  for (const url of ["/", "/leads", "/pipeline", "/leads/new"]) {
    await page.goto(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal page scroll on ${url}`).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Sales Pipeline" }).click();
  await expect(page).toHaveURL(/\/pipeline$/);
});

test("signs out", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/leads");
  await expect(page).toHaveURL(/\/login$/);
});
