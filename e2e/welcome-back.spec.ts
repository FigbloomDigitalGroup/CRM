import { expect, test } from "@playwright/test";
import { gotoAndSettle, loginAs } from "./helpers";

/**
 * The greeting after signing in: "Welcome back, <name>!" in the top right, once per sign-in, naming the person and never the email.
 * It lives in the signed-in app, so the sign-in pages are untouched (e2e/frozen-auth.spec.ts still pins them).
 */

const GREETING = ".fb-toasts--top .fb-toast--welcome";
// The visible words type themselves out; this is the full sentence (also what a screen reader hears).
const SENTENCE = `${GREETING} .fb-sr-only`;

test("signing in greets the person by name, once per sign-in", async ({ page }) => {
  // Two sign-ins, the greeting's own 5 s, a reload and a sign-out in one journey: more than the default 30 s on a slow machine.
  test.setTimeout(120_000);
  await loginAs(page, "dev.sales@figbloom.local");
  const greeting = page.locator(GREETING);
  await expect(page.locator(SENTENCE)).toHaveText("Welcome back, Ruth Kibet!");
  await expect(greeting).not.toContainText("@");
  // It sits in the top right.
  const box = (await greeting.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x + box.width).toBeGreaterThan(view.width / 2);
  expect(box.y).toBeLessThan(view.height / 4);

  // It goes away by itself, and a reload or another page in the same session does not bring it back.
  await expect(greeting).toHaveCount(0, { timeout: 9000 });
  await page.reload();
  await gotoAndSettle(page, "/o/figbloom/preferences");
  await expect(page.locator(GREETING)).toHaveCount(0);

  // Signing out and back in is a new sign-in: greeted again.
  await page.getByRole("button", { name: /Ruth Kibet.*account menu/ }).click();
  await page.getByRole("dialog", { name: /Account: Ruth Kibet/ }).getByRole("button", { name: /Sign out$/ }).click();
  await page.waitForURL(/\/login/);
  await loginAs(page, "dev.sales@figbloom.local");
  await expect(page.locator(SENTENCE)).toHaveText("Welcome back, Ruth Kibet!");
});

test("the sign-in pages themselves never show the greeting", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator(GREETING)).toHaveCount(0);
});
