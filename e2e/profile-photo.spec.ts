import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { gotoAndSettle, loginAs } from "./helpers";

/**
 * FIG-1588 (P2-05): the profile photo journey. A signed-in member opens Preferences > Profile, uploads a valid picture, and the top bar chip and
 * the account menu show it without a reload; removing it brings the initials back. A picture that is too small or the wrong type is refused in
 * plain language. Runs on the local storage driver (STORAGE_DRIVER=local, set by playwright.config.ts). Uses Dev Finance so it does not touch
 * the accounts the other Preferences specs change.
 */

const PREFS = "/o/figbloom/preferences?tab=profile";

/** A solid-colour PNG built in the test (no binary fixture): width x height RGB. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = 0x2a;
    row[2 + x * 3] = 0x7f;
    row[3 + x * 3] = 0xc8;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("profile photo: upload shows in the top bar chip and account menu without a reload, remove brings the initials back", async ({ page }) => {
  await loginAs(page, "dev.finance@figbloom.local");
  await gotoAndSettle(page, PREFS);

  const chip = page.locator(".fb-userchip__dot");
  // Start clean (a previous run may have left a picture).
  const remove = page.getByRole("button", { name: "Remove", exact: true });
  if (await remove.isVisible()) {
    await remove.click();
    await expect(chip.locator("img")).toHaveCount(0);
  }
  await expect(chip.locator("img")).toHaveCount(0);

  // A navigation marker proves the page is not reloaded by the upload.
  await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));

  await page.getByTestId("avatar-file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png(200, 200) });
  await expect(page.getByTestId("avatar-crop")).toBeVisible();
  await page.getByRole("button", { name: "Use this picture" }).click();
  await expect(page.getByText("Picture saved.")).toBeVisible();

  await expect(chip.locator("img")).toBeVisible();
  await page.locator(".fb-userchip").click();
  await expect(page.locator(".fb-usermenu__name img")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);

  // Remove: initials come back in the chip and the menu.
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Picture removed. Your initials show instead.")).toBeVisible();
  await expect(chip.locator("img")).toHaveCount(0);
  await expect(chip).not.toBeEmpty();
  await page.locator(".fb-userchip").click();
  await expect(page.locator(".fb-usermenu__name img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
});

test("profile photo: a picture that is too small or the wrong type is refused in plain language", async ({ page }) => {
  await loginAs(page, "dev.finance@figbloom.local");
  await gotoAndSettle(page, PREFS);

  await page.getByTestId("avatar-file").setInputFiles({ name: "tiny.png", mimeType: "image/png", buffer: png(64, 64) });
  await expect(page.getByRole("alert").filter({ hasText: "That picture is too small. It needs to be at least 128 pixels on its shorter side." })).toBeVisible();
  await page.getByRole("button", { name: "Choose another" }).click();

  await page.getByTestId("avatar-file").setInputFiles({ name: "notes.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
  await expect(page.locator(".fb-prefs__msg[role=alert]")).toContainText("Only JPG or PNG pictures work.");
  await expect(page.locator(".fb-userchip__dot img")).toHaveCount(0);
});
