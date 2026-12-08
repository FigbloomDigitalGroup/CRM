import { THEMES, findTheme, BRAND_THEME, type ThemeDef } from "@/preferences/catalogue";
import { contrastRatio, isHexColour } from "@/preferences/contrast";
import { AA_TEXT, AA_UI } from "./palette";
import { ensureContrast, mix, rgbToHex } from "./color";

/**
 * The sign-in pages follow the colour the member chose (FIG-1591, P2-08).
 *
 * Before sign-in the app does not know who is there, and must not look a person up by email to guess (that would reveal which emails exist). So the
 * device remembers one thing: the theme KEY (for example `OCEAN`) in a first-party cookie, `fb_theme`, for a year. It holds no name, email, organisation
 * or id. The signed-in app writes it whenever the look it shows is one of the ten named themes (`RememberAuthTheme`), which covers picking a colour in
 * Preferences, signing in, and an organisation's own default. The root layout reads it on the server and puts `data-auth-theme` on `<html>`, so the
 * very first paint already has the right colour (no flash); the stylesheet below keys on that attribute. No key, an unknown key or Sky (the default) sets
 * nothing, and every rule has the Sky value as its fallback, so the default pages are pixel-identical to before.
 *
 * Colours a member typed in themselves ("own colours") have no key and are not stored; those members see the default on the sign-in pages.
 * This is the same theme data the app uses (`src/preferences/catalogue.ts`), not a second theme system.
 */

export const AUTH_THEME_COOKIE = "fb_theme";
export const AUTH_THEME_MAX_AGE = 60 * 60 * 24 * 365;
export const AUTH_THEME_ATTRIBUTE = "data-auth-theme";

const WHITE = "#FFFFFF";
const BLACK = "#000000";

/** The key from a cookie value, or `null` for anything that is not one of the named themes. Never trusts the cookie's text beyond the catalogue. */
export function parseAuthThemeKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = value.trim().toUpperCase();
  return findTheme(key) ? key : null;
}

/** The key of the named theme whose sidebar, accent and highlight these are, or `null` (own colours, or nothing known). */
export function themeKeyForColours(colours: { sidebar: string; accent: string; highlight: string }): string | null {
  const same = (a: string, b: string) => isHexColour(a) && a.toUpperCase() === b.toUpperCase();
  return THEMES.find((t) => same(colours.sidebar, t.sidebar) && same(colours.accent, t.accent) && same(colours.highlight, t.highlight))?.key ?? null;
}

/** The `Set-Cookie` / `document.cookie` text: the key for a year, or an expired cookie to forget it. */
export function authThemeCookie(key: string | null, secure: boolean): string {
  const base = `${AUTH_THEME_COOKIE}=${key ?? ""}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
  return key ? `${base}; Max-Age=${AUTH_THEME_MAX_AGE}` : `${base}; Max-Age=0`;
}

/** What the sign-in pages paint with for one theme. Every value is a CSS value, ready to put in a variable. */
export interface AuthTokens {
  /** The button and link colour: the theme's accent, moved only as far as white text on it, and the theme's highlight under it, read at AA. */
  accent: string;
  /** Button hover. */
  accentDark: string;
  /** Soft backgrounds behind accent text. */
  accentSoft: string;
  /** The deep colour: the sign-in page's backdrop, field focus and hover colour. The theme's sidebar. */
  primary: string;
  /** The hero's three gradient stops, light to dark. */
  g1: string;
  g2: string;
  g3: string;
  /** The hero's soft glow, as `r g b`. */
  tintRgb: string;
  /** The logo's symbol on a light page. The name stays neutral. */
  symbol: string;
  /** The same symbol in dark mode: lightened so it still reads against a dark page. */
  symbolDark: string;
}

const rgbTriple = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};

/** White at `alpha` over `bg`: what the hero's softer text really looks like on the gradient. */
export function whiteOver(bg: string, alpha: number): string {
  return mix(bg, WHITE, alpha);
}

/**
 * The tokens for a theme. Guarantees (checked for all ten themes by `tests/components/ui/authTheme.test.ts`):
 *  - white text on the accent, the accent on white and the accent on the highlight all read at AA (4.5:1), and so does the focus ring (3:1);
 *  - the hero's white text, and its softer white (72%), read at AA on every stop of the gradient.
 */
export function authTokens(theme: ThemeDef): AuthTokens {
  const accent = ensureContrast(theme.accent, [WHITE, theme.highlight], AA_TEXT);
  // The hero: the sidebar colour is the middle stop. Darken it only if its lightest stop would not carry the softer white text.
  let side = theme.sidebar;
  const lightest = (s: string) => mix(s, WHITE, 0.1);
  for (let t = 0.05; contrastRatio(whiteOver(lightest(side), 0.72), lightest(side)) < AA_TEXT && t <= 1; t += 0.05) side = mix(theme.sidebar, BLACK, t);
  return {
    accent,
    accentDark: mix(accent, BLACK, 0.33),
    accentSoft: theme.highlight,
    primary: side,
    g1: lightest(side),
    g2: side,
    g3: mix(side, BLACK, 0.45),
    tintRgb: rgbTriple(mix(side, WHITE, 0.55)),
    symbol: accent,
    symbolDark: mix(accent, WHITE, 0.55),
  };
}

/** The rules for one theme. The selector keys on `data-auth-theme` and reaches only the sign-in pages' own wrappers (`.auth-shell`, `.lg-page`). */
function rulesFor(theme: ThemeDef): string {
  const t = authTokens(theme);
  const scope = `html[${AUTH_THEME_ATTRIBUTE}="${theme.key}"]`;
  const vars =
    `--brand-green:${t.accent};--brand-green-dark:${t.accentDark};--brand-green-soft:${t.accentSoft};` +
    `--auth-primary:${t.primary};--auth-g1:${t.g1};--auth-g2:${t.g2};--auth-g3:${t.g3};--auth-tint-rgb:${t.tintRgb}`;
  return `${scope} :is(.auth-shell,.lg-page){${vars}}${scope}{--fb-symbol:${t.symbol};--fb-symbol-dark:${t.symbolDark}}`;
}

/** The stylesheet for every named theme except the default (Sky has nothing to override). Static, so it is built once. */
export const AUTH_THEME_CSS: string = THEMES.filter((t) => t.key !== BRAND_THEME)
  .map(rulesFor)
  .join("");

/** The attribute value to put on `<html>` for a cookie value: the key, or `undefined` for the default (no attribute at all). */
export function authThemeAttribute(cookieValue: string | null | undefined): string | undefined {
  const key = parseAuthThemeKey(cookieValue);
  return key && key !== BRAND_THEME ? key : undefined;
}

// ---- browser side: write the key and apply it to this page at once, so a client-side move to the sign-in pages is right too

/** Remembers the theme key on this device (or forgets it when `null`) and updates `<html>` live. Best-effort: blocked cookies change nothing. */
export function rememberAuthTheme(key: string | null, doc: Document = document): void {
  try {
    const secure = doc.location?.protocol === "https:";
    doc.cookie = authThemeCookie(key, secure);
    const attr = authThemeAttribute(key);
    if (attr) doc.documentElement.setAttribute(AUTH_THEME_ATTRIBUTE, attr);
    else doc.documentElement.removeAttribute(AUTH_THEME_ATTRIBUTE);
  } catch {
    // Private browsing or blocked cookies: the sign-in pages just stay the default colour.
  }
}

export { AA_UI, rgbToHex };
