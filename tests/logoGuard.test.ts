import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * FIG-1590 (P2-07): one logo, drawn by one component, named in one list. This guard fails when a file spells out a logo or icon path, draws the logo
 * again, brings back a retired logo file or component, or when a frozen sign-in page does anything with the logo except import the shared one.
 * The frozen pages stay pinned by `tests/uiGuards.test.ts` and `tests/frozenAuthSource.test.ts`; this file adds that none of them has its own logo.
 */

const ROOT = process.cwd();
const norm = (p: string) => p.split("\\").join("/");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${entry}`;
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) walk(rel, out);
    else out.push(norm(rel));
  }
  return out;
}

const SOURCE = walk("src").filter((f) => /\.(ts|tsx|css)$/.test(f) && !f.startsWith("src/api-client/") && !f.endsWith(".json"));

/** The files allowed to name a logo or icon path: the one list. */
const PATH_OWNERS = new Set(["src/app/_shared/brandAssets.ts"]);
/** The files allowed to import the drawing (`brandGeometry.ts`): the component, the email version (it needs the proportions) and the error page's colour. */
const GEOMETRY_USERS = new Set(["src/app/_shared/Logo.tsx", "src/lib/brandMarkup.ts", "src/app/global-error.tsx"]);

const RAW_LOGO_PATH = /["'`][^"'`\n]*(figbloom-logo|\/brand\/|\/icons\/|favicon|og-image)[^"'`\n]*["'`]/i;

/** The lines of a source text that spell out a logo or icon path in a string, leaving comments alone. */
export function rawLogoPathLines(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .filter((line) => RAW_LOGO_PATH.test(line));
}

describe("one logo (FIG-1590)", () => {
  it("only the asset list names a logo or icon file", () => {
    const hits = SOURCE.filter((f) => !PATH_OWNERS.has(f)).flatMap((f) => rawLogoPathLines(readFileSync(join(ROOT, f), "utf8")).map((l) => `${f}: ${l.trim()}`));
    expect(hits).toEqual([]);
  });

  it("the guard itself catches a raw path (so a green run means something)", () => {
    expect(rawLogoPathLines('<img src="/figbloom-logo.jpg" alt="">')).toHaveLength(1);
    expect(rawLogoPathLines("const icon = `/brand/figbloom-mark.svg`;")).toHaveLength(1);
    expect(rawLogoPathLines('{ src: "/icons/icon-192.png" }')).toHaveLength(1);
    expect(rawLogoPathLines("  // see /brand/ for the kit")).toHaveLength(0);
    expect(rawLogoPathLines("src: BRAND.icon192")).toHaveLength(0);
  });

  it("only the logo component, its string version and the error page's colour import the drawing", () => {
    const users = SOURCE.filter((f) => /brandGeometry/.test(readFileSync(join(ROOT, f), "utf8")) && f !== "src/app/_shared/brandGeometry.ts");
    expect(users.sort()).toEqual([...GEOMETRY_USERS].sort());
  });

  it("the drawing's paths are used by the component only", () => {
    const drawn = SOURCE.filter((f) => /\b(SMILE_PATH|LEAF_PATH|FIGBLOOM_PATH|CRM_PATH)\b/.test(readFileSync(join(ROOT, f), "utf8")) && f !== "src/app/_shared/brandGeometry.ts");
    expect(drawn.sort()).toEqual(["src/app/_shared/Logo.tsx"]);
  });

  it("the retired logo files and components are gone, and nothing names them", () => {
    expect(existsSync(join(ROOT, "public/figbloom-logo.jpg"))).toBe(false);
    expect(existsSync(join(ROOT, "src/app/_shared/BrandLogo.tsx"))).toBe(false);
    const RETIRED = /figbloom-logo\.jpg|\bBrandLogo\b|\bFigbloomLogo\b|\bFigbloomMark\b/;
    const places = [...SOURCE, ...walk("public").filter((f) => /\.(js|html|css|json|webmanifest)$/.test(f)), ...walk("e2e").filter((f) => /\.ts$/.test(f)), ...walk("scripts").filter((f) => /\.(ts|js|py)$/.test(f))];
    expect(places.filter((f) => RETIRED.test(readFileSync(join(ROOT, f), "utf8")))).toEqual([]);
  });

  it("the frozen sign-in pages have no logo of their own: they reach it only through the shared component", () => {
    const frozen = SOURCE.filter((f) => ["src/app/login/", "src/app/signup/", "src/app/forgot-password/", "src/app/reset-password/", "src/app/accept-invite/"].some((p) => f.startsWith(p)) || f === "src/app/_shared/AuthHero.tsx" || f === "src/app/_shared/AuthLayout.tsx");
    expect(frozen.length).toBeGreaterThan(5);
    for (const f of frozen) {
      const text = readFileSync(join(ROOT, f), "utf8");
      expect(rawLogoPathLines(text), `${f} names a logo file`).toEqual([]);
      expect(/brandGeometry|\b(SMILE_PATH|LEAF_PATH|FIGBLOOM_PATH|CRM_PATH|MARK_VIEWBOX)\b/.test(text), `${f} draws a logo itself`).toBe(false);
    }
    // And the pages that show a logo take it from `Logo` or `BrandMark` (which is `Logo`'s symbol).
    expect(readFileSync(join(ROOT, "src/app/_shared/AuthLayout.tsx"), "utf8")).toMatch(/from "\.\/Logo"/);
    expect(readFileSync(join(ROOT, "src/app/_shared/BrandMark.tsx"), "utf8")).toMatch(/from "\.\/Logo"/);
  });

  it("every logo in the app shell, the platform console, the sign page and the error page is the shared component", () => {
    const users = ["src/ui/shell/Sidebar.tsx", "src/ui/shell/TopBar.tsx", "src/ui/screens/platform/PlatformShell.tsx", "src/ui/screens/platform/SignIn.tsx", "src/app/sign/layout.tsx", "src/app/global-error.tsx", "src/app/_shared/AuthLayout.tsx", "src/ui/screens/mobile/MobileFrame.tsx", "src/ui/screens/mobile/Sheets.tsx"];
    for (const f of users) expect(readFileSync(join(ROOT, f), "utf8"), f).toMatch(/import \{ Logo \} from "(\.\/Logo|@\/app\/_shared\/Logo|\.\/_shared\/Logo|\.\.\/\.\.\/shell\/Logo)"/);
  });

  it("the head, the manifest and the metadata take their icons from the asset list", () => {
    expect(readFileSync(join(ROOT, "src/app/layout.tsx"), "utf8")).toContain("BRAND.openGraph");
    expect(readFileSync(join(ROOT, "src/app/layout.tsx"), "utf8")).toContain("BRAND.favicon");
    expect(readFileSync(join(ROOT, "src/app/o/[orgSlug]/layout.tsx"), "utf8")).toContain("BRAND.appleTouchIcon");
    expect(readFileSync(join(ROOT, "src/services/pwaService.ts"), "utf8")).toContain("BRAND.iconMaskable512");
  });

  it("relative(): the walk found the real tree", () => {
    expect(relative(ROOT, join(ROOT, "src/app/_shared/Logo.tsx"))).toBeTruthy();
    expect(SOURCE).toContain("src/app/_shared/Logo.tsx");
  });
});
