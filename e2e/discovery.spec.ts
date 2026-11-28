import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

async function login(page: Page) {
  const { email, password } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", ".data", "e2e", "credentials.json"), "utf8"));
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

test("real-data discovery is locked by default", async ({ page }) => {
  await login(page);
  await page.goto("/find");
  await expect(page.getByText("Fictional mode.")).toBeVisible();
  await expect(page.getByRole("radio", { name: /OpenStreetMap extract/ })).toBeDisabled();
  await page.goto("/settings");
  await expect(page.getByText("Real-data discovery is OFF. Fictional mode only.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: /Type exactly/ })).toBeDisabled();
});

test("runs a fictional discovery job, reviews it and imports a salon with its sources", async ({ page }) => {
  test.setTimeout(150_000);
  await login(page);
  await page.goto("/find");
  await page.getByRole("button", { name: "Start discovery" }).click();

  await expect(page).toHaveURL(/\/find\/[a-z0-9]+$/);
  await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 120_000 });

  const stat = (label: string) => page.locator("div", { hasText: new RegExp(`^${label}`) }).locator("span.text-2xl").first();
  await expect(stat("Businesses discovered")).toHaveText("18");
  await expect(stat("With a website")).toHaveText("13");
  await expect(stat("With a public email")).toHaveText("5");
  await expect(page.getByText(/OpenStreetMap contributors, ODbL/).first()).toBeVisible();

  // Filters
  await page.getByRole("link", { name: "Enrichment failed" }).click();
  await expect(page.getByText("Deansgate Hair Co").first()).toBeVisible();
  await expect(page.getByText("Ancoats Hair Loft")).toHaveCount(0);
  await page.getByRole("link", { name: "All", exact: true }).click();

  // Nothing was imported automatically.
  await expect(page.getByText("0 approved · 0 imported")).toBeVisible();

  // Approve one salon and import it.
  await page.getByRole("checkbox", { name: "Select Ancoats Hair Loft" }).first().check();
  await page.getByRole("button", { name: "Approve selected" }).click();
  await expect(page.getByRole("button", { name: "Import 1 approved" })).toBeEnabled();
  await page.getByRole("button", { name: "Import 1 approved" }).click();
  await expect(page.getByText(/1 imported/)).toBeVisible();

  await page.getByRole("link", { name: "Open lead" }).first().click();
  await expect(page.getByRole("heading", { name: "Ancoats Hair Loft" })).toBeVisible();
  await expect(page.getByText("OpenStreetMap · ODbL-1.0")).toBeVisible();
  await expect(page.getByText("Business website", { exact: true })).toBeVisible();
  await expect(page.getByText("Companies House", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Matched by the company number on its website/)).toBeVisible();
  await expect(page.getByText("· not verified")).toBeVisible(); // legal status stays unverified
  await expect(page.getByRole("cell", { name: "Booking platform" })).toBeVisible(); // score factor table
});
