/**
 * The Figbloom bar (ERP PORTAL_CONTRACT.md section 5 and 11.3 "Every product, for the bar"): one shared bar across the
 * top of the ERP portal and every product, drawn by a script the portal serves (https://erp.figbloom.org/bar/v1/bar.js).
 * Behind FIGBLOOM_BAR (on | off, default off): with it off CRM looks and answers exactly as before.
 *
 *   FIGBLOOM_BAR          "on" shows the bar (with PLATFORM_LINK_ENABLED=true); anything else leaves CRM as it is
 *   FIGBLOOM_PORTAL_URL   the portal's address; default https://erp.figbloom.org
 *
 * No database and no Node-only imports: the middleware reads it for the prerender header.
 */

type Env = Record<string, string | undefined>;

export const BAR_PRODUCT = "crm";
export const DEFAULT_PORTAL_URL = "https://erp.figbloom.org";
/** The portal's sign-out comes back here (a CRM page anyone can open). */
export const SIGNED_OUT_RETURN_PATH = "/auth/figbloom/signed-out";

/**
 * Whether the bar is on: FIGBLOOM_BAR=on, with the platform link on (PLATFORM_LINK_ENABLED=true; the bar needs the
 * platform's company id). Read here rather than from platformLinkService to stay free of the database.
 */
export function figbloomBarEnabled(env: Env = process.env): boolean {
  return (env.FIGBLOOM_BAR ?? "").trim().toLowerCase() === "on" && (env.PLATFORM_LINK_ENABLED ?? "").trim().toLowerCase() === "true";
}

/** The portal's origin: FIGBLOOM_PORTAL_URL when it is an https address, else erp.figbloom.org. */
export function portalUrl(env: Env = process.env): string {
  const given = (env.FIGBLOOM_PORTAL_URL ?? "").trim();
  try {
    const url = new URL(given);
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch {
    // not an address: the default
  }
  return DEFAULT_PORTAL_URL;
}

/** The bar's script (/bar/v1/: compatible changes only, picked up without a deploy). */
export const barScriptUrl = (env: Env = process.env) => `${portalUrl(env)}/bar/v1/bar.js`;
export const portalHomeUrl = (env: Env = process.env) => `${portalUrl(env)}/home`;

/**
 * The portal's sign-out, then back to CRM's signed-out page: the end of every sign-out while the bar is on (5.4 "Sign-out
 * from the bar"). The portal ends its session and Figbloom's (Cognito's /logout) in one go.
 */
export function portalSignOutUrl(appBaseUrl: string, env: Env = process.env): string {
  const back = new URL(SIGNED_OUT_RETURN_PATH, appBaseUrl).toString();
  return `${portalUrl(env)}/auth/figbloom/sign-out?return=${encodeURIComponent(back)}`;
}

/**
 * The headers CRM's pages add while the bar is on: `Supports-Loading-Mode: credentialed-prerender`, so the browser keeps
 * a prerender of a CRM page started from another Figbloom product (5.3). None while it is off.
 */
export function barPageHeaders(env: Env = process.env): Record<string, string> {
  return figbloomBarEnabled(env) ? { "Supports-Loading-Mode": "credentialed-prerender" } : {};
}

/**
 * What a Content Security Policy needs for the bar (5.4): the portal in script-src, style-src, connect-src and img-src,
 * and 'inline-speculation-rules' in script-src. CRM sends no Content Security Policy today, so nothing blocks the bar;
 * whoever adds one must merge these in (tested, so the list stays the contract's).
 */
export function barCspSources(env: Env = process.env): Record<"script-src" | "style-src" | "connect-src" | "img-src", string[]> {
  const portal = portalUrl(env);
  return {
    "script-src": [portal, "'inline-speculation-rules'"],
    "style-src": [portal],
    "connect-src": [portal],
    "img-src": [portal],
  };
}

/**
 * The fixed label of each page for the bar's "recently visited" and "Back to" (5.5): the section's name, never a
 * record's title, a person's name or an amount. Taken from the route's own folder names only (never from an id).
 */
const SECTIONS: Record<string, string> = {
  "": "Home",
  leads: "Leads",
  deals: "Deals",
  companies: "Companies",
  contacts: "Contacts",
  tasks: "Tasks",
  reports: "Reports",
  settings: "Settings",
};

/** The bar's page name for a CRM path (/o/<organisation>/<section>/...). */
export function pageNameFor(pathname: string): string {
  const parts = pathname.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean);
  if (parts[0] !== "o" || !parts[1]) return "Figbloom CRM";
  return SECTIONS[parts[2] ?? ""] ?? "Figbloom CRM";
}
