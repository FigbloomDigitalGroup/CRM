import { BRAND } from "../app/_shared/brandAssets";
import { MARK_HEIGHT, WORD_OFFSET_X, WORD_WIDTH } from "../app/_shared/brandGeometry";

/**
 * The logo for the system emails (FIG-1590), which are not React. An email cannot draw SVG in most mail programs, so it links the PNG on this site
 * (`BRAND.logoPng`) with the name as its alt text.
 * Quotes and invoices deliberately carry NO Figbloom logo: each organisation's documents look like that organisation's own (Given, 8 Dec 2026).
 */

const LOCKUP_WIDTH = WORD_OFFSET_X + WORD_WIDTH;

/** The address emails and links are built on: this deployment's own address. */
export function appBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return (env.APP_BASE_URL ?? "http://localhost:3000").trim().replace(/\/+$/, "");
}

/** The logo for the top of an email: the PNG, a fixed width, the name as its alt text. */
export function emailLogoHtml(baseUrl: string = appBaseUrl()): string {
  const height = Math.round((150 * MARK_HEIGHT) / LOCKUP_WIDTH);
  return `<p style="margin:0 0 20px"><img src="${baseUrl}${BRAND.logoPng}" alt="Figbloom CRM" width="150" height="${height}" style="display:block;border:0;height:auto;max-width:150px"></p>`;
}

/** Wraps the body of a system email with the logo on top and a plain, readable type setting. */
export function brandedEmailHtml(innerHtml: string, baseUrl: string = appBaseUrl()): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1b2420">${emailLogoHtml(baseUrl)}${innerHtml}</div>`;
}
