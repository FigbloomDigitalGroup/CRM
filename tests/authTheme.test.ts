import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAND_THEME, THEMES, lookColours } from "../src/preferences/catalogue";
import { AA_TEXT, contrastRatio } from "../src/preferences/contrast";
import { mix } from "../src/ui/theme/color";
import {
  AUTH_THEME_ATTRIBUTE,
  AUTH_THEME_COOKIE,
  AUTH_THEME_CSS,
  AUTH_THEME_MAX_AGE,
  authThemeAttribute,
  authThemeCookie,
  authTokens,
  parseAuthThemeKey,
  themeKeyForColours,
  whiteOver,
} from "../src/ui/theme/authTheme";

/**
 * FIG-1591 (P2-08): the sign-in pages follow the colour the member chose. The cookie holds the theme KEY only; the colours come from the same
 * theme data the app uses. Every named theme has to stay readable on the sign-in pages, which is calculated here for all ten.
 */

const WHITE = "#FFFFFF";
const DARK_PAGE = "#111827";
const BADGE_BG = "#EEF4F9"; // `.lg-badge` in globals.css
const SOFT_HERO_TEXT_ALPHAS = [0.72, 0.88]; // hero copy that carries information: held to AA
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the cookie: read, write and default", () => {
  it("is named fb_theme and lasts a year", () => {
    expect(AUTH_THEME_COOKIE).toBe("fb_theme");
    expect(AUTH_THEME_MAX_AGE).toBe(31_536_000);
  });

  it("writes the theme key and nothing else, for a year, on the whole site", () => {
    expect(authThemeCookie("OCEAN", false)).toBe("fb_theme=OCEAN; Path=/; SameSite=Lax; Max-Age=31536000");
    expect(authThemeCookie("OCEAN", true)).toBe("fb_theme=OCEAN; Path=/; SameSite=Lax; Secure; Max-Age=31536000");
  });

  it("forgets the key with an expired cookie", () => {
    expect(authThemeCookie(null, false)).toBe("fb_theme=; Path=/; SameSite=Lax; Max-Age=0");
  });

  it("reads only the named themes, in any case, and ignores everything else", () => {
    for (const t of THEMES) expect(parseAuthThemeKey(t.key)).toBe(t.key);
    expect(parseAuthThemeKey("ocean")).toBe("OCEAN");
    expect(parseAuthThemeKey(" Midnight ")).toBe("MIDNIGHT");
    for (const bad of ["", null, undefined, "NOPE", "OCEAN; Path=/", "#336182", "<script>", "__proto__"]) expect(parseAuthThemeKey(bad)).toBeNull();
  });

  it("defaults to sky blue: no cookie, an unknown key and Sky itself all set no attribute at all", () => {
    expect(BRAND_THEME).toBe("SKY");
    for (const v of [undefined, null, "", "NOPE", "SKY", "sky"]) expect(authThemeAttribute(v)).toBeUndefined();
    expect(authThemeAttribute("OCEAN")).toBe("OCEAN");
    expect(AUTH_THEME_ATTRIBUTE).toBe("data-auth-theme");
  });
});

describe("which theme a look is", () => {
  it("finds the key of each named theme from its three colours", () => {
    for (const t of THEMES) expect(themeKeyForColours(lookColours(t.key, "WHITE"))).toBe(t.key);
  });
  it("finds nothing for the member's own colours, so those members see the default", () => {
    expect(themeKeyForColours({ sidebar: "#123456", accent: "#654321", highlight: "#F0F0F0" })).toBeNull();
    const ocean = lookColours("OCEAN", "WHITE");
    expect(themeKeyForColours({ ...ocean, accent: "#000000" })).toBeNull();
    expect(themeKeyForColours({ sidebar: "red", accent: "blue", highlight: "green" })).toBeNull();
  });
});

describe("the stylesheet", () => {
  it("covers the nine named themes that are not the default, and never Sky", () => {
    for (const t of THEMES) {
      const has = AUTH_THEME_CSS.includes(`html[${AUTH_THEME_ATTRIBUTE}="${t.key}"]`);
      expect(has, t.key).toBe(t.key !== BRAND_THEME);
    }
  });
  it("reaches only the sign-in pages' own wrappers and the logo symbol, never the signed-in app", () => {
    expect(AUTH_THEME_CSS).not.toMatch(/\.fb-app|\.fb-sidebar|--sidebar-bg|:root/);
    expect(AUTH_THEME_CSS).toContain(":is(.auth-shell,.lg-page)");
    expect(AUTH_THEME_CSS).toContain("--fb-symbol:");
    expect(AUTH_THEME_CSS).toContain("--fb-symbol-dark:");
  });
  it("holds only colours: no personal data, no script, no url", () => {
    expect(AUTH_THEME_CSS).not.toMatch(/url\(|@import|<|expression\(/i);
    expect(AUTH_THEME_CSS.match(/#[0-9A-F]{6}/g)!.length).toBeGreaterThan(50);
  });
});

describe("WCAG AA on the sign-in pages, for every named theme", () => {
  for (const theme of THEMES) {
    const t = authTokens(theme);
    const ratio = (a: string, b: string) => contrastRatio(a, b);

    it(`${theme.key}: buttons, links and the field focus read at AA`, () => {
      expect(ratio(WHITE, t.accent), "white text on the button").toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(WHITE, t.accentDark), "white text on the hovered button").toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(t.accent, WHITE), "link on the white card").toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(t.accent, t.accentSoft), "accent text on its soft background").toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(t.accent, WHITE), "focus ring against the card (3:1 for a control)").toBeGreaterThanOrEqual(3);
      expect(ratio(t.primary, WHITE), "deep colour as text or ring on white").toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(t.primary, BADGE_BG), "the badge text").toBeGreaterThanOrEqual(AA_TEXT);
    });

    it(`${theme.key}: the hero's text reads on every stop of its gradient`, () => {
      for (const stop of [t.g1, t.g2, t.g3]) {
        expect(ratio(WHITE, stop), `white on ${stop}`).toBeGreaterThanOrEqual(AA_TEXT);
        for (const a of SOFT_HERO_TEXT_ALPHAS) expect(ratio(whiteOver(stop, a), stop), `white at ${a} on ${stop}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    });

    it(`${theme.key}: no theme makes the hero's quieter text worse than the approved sky blue does`, () => {
      for (const a of [0.4, 0.55, 0.6, 0.62]) {
        const worst = Math.min(...[t.g1, t.g2, t.g3].map((s) => ratio(whiteOver(s, a), s)));
        const baseline = Math.min(...["#2a6385", "#1c4e6e", "#0f2c40"].map((s) => ratio(whiteOver(s, a), s)));
        expect(worst, `white at ${a}`).toBeGreaterThanOrEqual(baseline - 0.05);
      }
    });

    it(`${theme.key}: the logo symbol is visible on the light card and on a dark page (3:1 for a graphic)`, () => {
      expect(ratio(t.symbol, WHITE)).toBeGreaterThanOrEqual(3);
      expect(ratio(t.symbolDark, DARK_PAGE)).toBeGreaterThanOrEqual(3);
    });

    it(`${theme.key}: the three gradient stops run light to dark`, () => {
      const lum = (h: string) => ratio(h, "#000000");
      expect(lum(t.g1)).toBeGreaterThan(lum(t.g2) - 0.001);
      expect(lum(t.g2)).toBeGreaterThan(lum(t.g3));
    });
  }
});

describe("the sign-in stylesheet keeps sky blue as every fallback, so the frozen pages do not move", () => {
  const css = read("src/app/globals.css");
  it("uses the variables with the exact old values as defaults", () => {
    expect(css).toContain("rgb(var(--auth-tint-rgb, 90 170 225) / 0.22)");
    expect(css).toContain("var(--auth-g1, #2a6385) 0%, var(--auth-g2, #1c4e6e) 45%, var(--auth-g3, #0f2c40) 100%");
    expect(css).toContain("background: var(--auth-primary, var(--sidebar-bg));");
    expect(css.match(/var\(--auth-primary, #1c4e6e\)/g)!.length).toBe(7);
  });
  it("has no sign-in literal left that would ignore the colour", () => {
    // The only #1c4e6e left is the global --sidebar-bg / --sidebar-active-text tokens and the fallbacks above.
    const stray = css.split("\n").filter((l) => /#1c4e6e/i.test(l) && !/--auth-|--sidebar-bg|--sidebar-active-text/.test(l));
    expect(stray).toEqual([]);
  });
  it("lets the logo symbol follow --fb-symbol on the light card, and --fb-symbol-dark in dark mode, while the name stays neutral", () => {
    expect(css).toMatch(/\.fb-logo--light \.fb-logo__mark \{\s*color: var\(--fb-symbol, currentColor\);/);
    expect(css).toMatch(/\[data-theme="dark"\] \.fb-logo--light \.fb-logo__mark \{\s*color: var\(--fb-symbol-dark, currentColor\);/);
    expect(css).not.toMatch(/\.fb-logo__word \{[^}]*--fb-symbol/);
  });
});

describe("the root layout and the signed-in app", () => {
  it("reads the cookie on the server and sets the attribute on <html>", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain("(await cookies()).get(AUTH_THEME_COOKIE)");
    expect(layout).toContain("authThemeAttribute(");
    expect(layout).toContain("AUTH_THEME_CSS");
  });
  it("remembers the key from the signed-in app, and nowhere else writes the cookie", () => {
    expect(read("src/app/o/[orgSlug]/layout.tsx")).toContain("<RememberAuthTheme />");
    expect(read("src/ui/theme/RememberAuthTheme.tsx")).toContain("themeKeyForColours(look.colours)");
  });
  it("does not look anyone up by email before sign-in: the frozen pages do not touch the cookie or a lookup", () => {
    for (const f of ["src/app/login/LoginForm.tsx", "src/app/login/page.tsx", "src/app/signup/page.tsx"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/fb_theme|authTheme|AUTH_THEME/);
    }
  });
  it("is the same theme engine: the colours come from the catalogue, with no second list of themes", () => {
    const mod = read("src/ui/theme/authTheme.ts");
    expect(mod).toContain('from "@/preferences/catalogue"');
    expect(mod).not.toMatch(/sidebar:\s*"#/);
  });
  it("mixes with the engine's own helpers", () => {
    expect(mix("#000000", "#FFFFFF", 0.5)).toBe("#808080");
  });
});
