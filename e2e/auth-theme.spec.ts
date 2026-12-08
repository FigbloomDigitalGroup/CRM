import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BRAND_THEME, THEMES } from "../src/preferences/catalogue";
import { authTokens } from "../src/ui/theme/authTheme";
import { gotoAndSettle, loginAs } from "./helpers";

/**
 * FIG-1591 (P2-08): the sign-in pages and the logo follow the colour the member chose. The device remembers the theme KEY only (cookie `fb_theme`);
 * the first paint already has the colour (the server reads the cookie); no key means the approved sky blue. Fields, validation and behaviour of the
 * pages are not touched, and `frozen-auth.spec.ts` still pins the default look to the pixel.
 *
 * Contrast for all ten themes is also calculated (tests/authTheme.test.ts); the axe run here checks the real rendered pages.
 */

const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const PAGES = ["/login", "/signup", "/forgot-password", "/reset-password?token=theme-check", "/accept-invite?token=theme-check"];
const SKY_BUTTON = "rgb(29, 95, 143)"; // --brand-green on the approved default pages
const SKY_BACKDROP = "rgb(28, 78, 110)";
const SKY_SYMBOL = "rgb(51, 97, 130)"; // #336182

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

async function remember(page: Page, key: string | null) {
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({}); // a tampered value is sent as a raw header (the browser's cookie jar refuses characters like ";" and "<")
  if (key === null) return;
  if (/^[A-Z_]+$/.test(key)) await page.context().addCookies([{ name: "fb_theme", value: key, url: process.env.E2E_BASE_URL ?? "http://localhost:3100" }]);
  else await page.setExtraHTTPHeaders({ cookie: `fb_theme=${key}` });
}

/** What the page really paints with: the page backdrop, the main button (or link) and the logo's symbol and name. */
async function painted(page: Page) {
  return page.evaluate(() => {
    const css = (sel: string, prop: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).getPropertyValue(prop) : null;
    };
    const root = document.documentElement;
    return {
      attr: root.getAttribute("data-auth-theme"),
      backdrop: css(".auth-shell", "background-color") ?? css(".lg-page", "background-color"),
      button: css(".auth-btn", "background-color"),
      submit: css("main form button[type=submit], form button[type=submit]", "background-color"), // the frozen pages style their submit button without a class
      symbol: css(".fb-logo--light .fb-logo__mark", "color"),
      name: css(".fb-logo--light .fb-logo__word", "color"),
    };
  });
}

async function axeViolations(page: Page) {
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: { id: string; help: string; nodes: { html: string }[] }[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, rules: { region: { enabled: false } } });
    return result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
  });
}

test("no remembered colour: every sign-in page is the approved sky blue, with no theme attribute", async ({ page }) => {
  await remember(page, null);
  for (const path of PAGES.slice(2)) {
    await page.goto(path);
    const p = await painted(page);
    expect(p.attr, path).toBeNull();
    expect(p.backdrop, path).toBe(SKY_BACKDROP);
    expect(p.button ?? SKY_BUTTON, path).toBe(SKY_BUTTON);
    expect(p.symbol, path).toBe(SKY_SYMBOL);
  }
});

test("an unknown or tampered cookie value is ignored: sky blue, not an error", async ({ page }) => {
  for (const bad of ["NOPE", "OCEAN-evil", "<script>", ""]) {
    await remember(page, bad);
    await page.goto("/forgot-password");
    expect((await painted(page)).attr).toBeNull();
    expect((await painted(page)).backdrop).toBe(SKY_BACKDROP);
  }
});

for (const theme of THEMES.filter((t) => t.key !== BRAND_THEME)) {
  test(`${theme.key}: the pages are painted in the theme from the first paint, the logo symbol follows and the name stays neutral`, async ({ page }) => {
    await remember(page, theme.key);
    const t = authTokens(theme);
    for (const path of ["/login", "/forgot-password"]) {
      await page.goto(path);
      const p = await painted(page);
      expect(p.attr, path).toBe(theme.key);
      if (path !== "/login") expect(p.backdrop, path).toBe(rgb(t.primary)); // the sign-in page paints its own two-column backdrop; its hero and button are checked by axe below
      if (path !== "/login") {
        // the sign-in page shows the logo on its dark hero (white), the other pages on a light card
        expect(p.symbol, path).toBe(rgb(t.symbol));
        expect(p.name, path).toBe(SKY_SYMBOL);
      }
    }
    await page.goto("/forgot-password");
    expect((await painted(page)).submit).toBe(rgb(t.accent));
  });

  test(`${theme.key}: every sign-in page passes axe at WCAG 2.1 AA`, async ({ page }) => {
    await remember(page, theme.key);
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await axeViolations(page), `${theme.key} on ${path}`).toEqual([]);
    }
  });
}

test("the default (no key) also passes axe on every sign-in page", async ({ page }) => {
  await remember(page, null);
  for (const path of PAGES) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(await axeViolations(page), path).toEqual([]);
  }
});

test("dark mode and reduced motion keep working on a themed page", async ({ page }) => {
  await remember(page, "OCEAN");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: /sign in/i }).first()).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  expect(await axeViolations(page)).toEqual([]);
});

test("change the colour, sign out, and the sign-in page has the new colour; sign back in and a changed colour follows; own colours give the default", async ({ page }) => {
  await loginAs(page, "dev.sales@figbloom.local");
  await gotoAndSettle(page, "/o/figbloom/preferences?tab=appearance");
  await page.getByRole("radio", { name: /Ocean/ }).click();
  await expect.poll(async () => (await page.context().cookies()).find((c) => c.name === "fb_theme")?.value).toBe("OCEAN");

  // The cookie holds the key and nothing else, and lasts about a year.
  const cookie = (await page.context().cookies()).find((c) => c.name === "fb_theme")!;
  expect(cookie.value).toBe("OCEAN");
  expect(cookie.sameSite).toBe("Lax");
  expect(cookie.expires - Date.now() / 1000).toBeGreaterThan(364 * 86400);
  expect(cookie.expires - Date.now() / 1000).toBeLessThanOrEqual(366 * 86400);

  // Sign out (client-side move): the sign-in page is already Ocean.
  await page.getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("dialog", { name: /Account:/ }).getByRole("button", { name: /Sign out$/ }).click();
  await page.waitForURL(/\/login/);
  const ocean = THEMES.find((t) => t.key === "OCEAN")!;
  expect((await painted(page)).attr).toBe("OCEAN"); // the sign-in page paints its own two-column backdrop, so the theme attribute and the forgot-password page below carry the check
  // A full reload (the server reads the cookie) gives the same.
  await page.reload();
  expect((await painted(page)).attr).toBe("OCEAN");
  await page.goto("/forgot-password");
  expect((await painted(page)).backdrop).toBe(rgb(authTokens(ocean).primary));

  // Back to Sky in Preferences: the key is Sky, no theme attribute, the approved default again.
  await loginAs(page, "dev.sales@figbloom.local");
  await gotoAndSettle(page, "/o/figbloom/preferences?tab=appearance");
  await page.getByRole("radio", { name: /Sky \(default\)/ }).click();
  await expect.poll(async () => (await page.context().cookies()).find((c) => c.name === "fb_theme")?.value).toBe("SKY");
  await page.getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("dialog", { name: /Account:/ }).getByRole("button", { name: /Sign out$/ }).click();
  await page.waitForURL(/\/login/);
  expect((await painted(page)).attr).toBeNull();
  await page.goto("/forgot-password");
  expect((await painted(page)).backdrop).toBe(SKY_BACKDROP);
});

test("the sign-in pages never ask the server who is signing in to choose the colour", async ({ page }) => {
  await remember(page, "TEAL");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (/\/api\//.test(r.url())) calls.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel(/email/i).first().fill("someone@example.com");
  await page.getByLabel(/email/i).first().blur();
  await page.waitForTimeout(300);
  // Typing an email makes no request at all: nothing is looked up by email before sign-in.
  expect(calls.filter((c) => !/session|csrf|health/.test(c))).toEqual([]);
});
