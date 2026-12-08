import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND } from "../src/app/_shared/brandAssets";
import { LOGO_ORANGE, LOGO_SKY } from "../src/app/_shared/brandGeometry";

/**
 * FIG-1589 (P2-06): the logo kit in `public/brand/` is complete and small, and every logo or icon file that the web app manifest, the HTML head, the
 * service worker and the offline page point to really exists. A missing icon is a silent failure (a blank install tile, a broken tab icon), so it fails here.
 */

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const exists = (publicUrl: string) => existsSync(join(ROOT, "public", publicUrl.replace(/^\//, "")));

/**
 * Every file of the kit, with its size ceiling in bytes (the bundle budget: keep the kit small). The drawing alone is about 14 KB per full-logo SVG and
 * 9 KB per mark SVG; the files delivered through Claude carry a signed content-credentials block of about 8 KB on top, and the ceilings allow for it.
 */
const KIT: Record<string, number> = {
  "figbloom-mark.svg": 19_000,
  "figbloom-mark-currentcolor.svg": 19_000,
  "figbloom-mark-dark.svg": 19_000,
  "figbloom-mark-mono.svg": 19_000,
  "figbloom-logo.svg": 24_000,
  "figbloom-logo-currentcolor.svg": 24_000,
  "figbloom-logo-dark.svg": 24_000,
  "figbloom-logo-mono.svg": 24_000,
  "figbloom-logo.png": 16_000,
  "figbloom-logo-dark.png": 16_000,
  "figbloom-logo-mono.png": 16_000,
  "figbloom-mark.png": 13_000,
  "figbloom-mark-mono.png": 13_000,
  "favicon.ico": 10_000,
  "favicon-32.png": 10_000,
  "favicon-192.png": 11_000,
  "favicon-512.png": 15_000,
  "og-image.png": 24_000,
};

function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("logo kit (FIG-1589)", () => {
  it("has every file, none empty and none over its size ceiling", () => {
    for (const [name, max] of Object.entries(KIT)) {
      const path = join(ROOT, "public/brand", name);
      expect(existsSync(path), `public/brand/${name} is missing`).toBe(true);
      const size = statSync(path).size;
      expect(size, `${name} is empty`).toBeGreaterThan(0);
      expect(size, `${name} is ${size} bytes, over ${max}`).toBeLessThanOrEqual(max);
    }
  });

  it("keeps the SVGs clean: a viewBox, an accessible name, no scripts, no embedded images, no editor metadata", () => {
    for (const name of Object.keys(KIT).filter((n) => n.endsWith(".svg"))) {
      const svg = read(`public/brand/${name}`);
      expect(svg, name).toMatch(/viewBox="[\d. ]+"/);
      expect(svg, name).toMatch(/<title>Figbloom/);
      expect(svg, name).not.toMatch(/<script|<image|data:image|inkscape|sodipodi|<!--/i);
    }
  });

  it("uses the approved colours: Sky blue symbol and name, orange leaf", () => {
    for (const name of ["figbloom-mark.svg", "figbloom-logo.svg"]) {
      const svg = read(`public/brand/${name}`).toLowerCase();
      expect(svg, name).toContain(LOGO_SKY.toLowerCase());
      expect(svg, name).toContain(LOGO_ORANGE.toLowerCase());
    }
    for (const name of ["figbloom-mark-dark.svg", "figbloom-logo-dark.svg"]) {
      const svg = read(`public/brand/${name}`).toLowerCase();
      expect(svg, name).toContain("#fff");
      expect(svg, name).toContain(LOGO_ORANGE.toLowerCase());
    }
  });

  it("takes its colour from the page in the currentColor versions (symbol, name and leaf each have their own variable)", () => {
    for (const name of ["figbloom-mark-currentcolor.svg", "figbloom-logo-currentcolor.svg"]) {
      const svg = read(`public/brand/${name}`);
      expect(svg, name).toContain("var(--fb-symbol,currentColor)");
      expect(svg, name).toContain(`var(--fb-leaf,${LOGO_ORANGE})`);
    }
    expect(read("public/brand/figbloom-logo-currentcolor.svg")).toContain("var(--fb-name,currentColor)");
  });

  it("makes the one-colour versions really one colour (email and PDF)", () => {
    for (const name of ["figbloom-mark-mono.svg", "figbloom-logo-mono.svg"]) {
      const colours = new Set([...read(`public/brand/${name}`).matchAll(/(?:fill|stroke)="(#[0-9a-f]{3,6})"/gi)].map((m) => m[1].toLowerCase()));
      expect([...colours], name).toEqual(["#111"]);
    }
  });

  it("has icons of the sizes their names promise", () => {
    expect(pngSize(join(ROOT, "public/brand/favicon-32.png"))).toEqual({ width: 32, height: 32 });
    expect(pngSize(join(ROOT, "public/brand/favicon-192.png"))).toEqual({ width: 192, height: 192 });
    expect(pngSize(join(ROOT, "public/brand/favicon-512.png"))).toEqual({ width: 512, height: 512 });
    expect(pngSize(join(ROOT, "public/brand/og-image.png"))).toEqual({ width: 1200, height: 630 });
    expect(pngSize(join(ROOT, "public/icons/apple-touch-icon.png"))).toEqual({ width: 180, height: 180 });
    expect(pngSize(join(ROOT, "public/icons/icon-192.png"))).toEqual({ width: 192, height: 192 });
    expect(pngSize(join(ROOT, "public/icons/icon-512.png"))).toEqual({ width: 512, height: 512 });
    expect(pngSize(join(ROOT, "public/icons/icon-maskable-512.png"))).toEqual({ width: 512, height: 512 });
  });

  it("has a real favicon.ico holding 16, 32 and 48 pixel images", () => {
    const ico = readFileSync(join(ROOT, "public/brand/favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0); // reserved
    expect(ico.readUInt16LE(2)).toBe(1); // type: icon
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256).sort((a, b) => a - b);
    expect(sizes).toEqual([16, 32, 48]);
  });
});

describe("every logo or icon file the app points to exists (FIG-1589)", () => {
  it("every file in the asset list (`brandAssets.ts`, the one list page metadata, the manifest and emails use) exists", () => {
    for (const [key, url] of Object.entries(BRAND)) expect(exists(url), `BRAND.${key} -> ${url} is missing`).toBe(true);
  });

  it("the web app manifest's icons come from that list", () => {
    const source = read("src/services/pwaService.ts");
    const used = [...source.matchAll(/src:\s*BRAND\.(\w+)/g)].map((m) => m[1]!);
    expect(used.sort()).toEqual(["icon192", "icon512", "iconMaskable512"]);
    for (const key of used) expect(exists(BRAND[key as keyof typeof BRAND]), `manifest icon ${key} is missing`).toBe(true);
  });

  it("the HTML head: the favicon and Open Graph image (page metadata), the apple touch icon (signed-in app) and the app icon file", () => {
    const root = read("src/app/layout.tsx");
    for (const key of ["favicon", "favicon32", "favicon192", "openGraph", "appleTouchIcon"]) expect(root, `BRAND.${key}`).toContain(`BRAND.${key}`);
    expect(read("src/app/o/[orgSlug]/layout.tsx")).toContain("BRAND.appleTouchIcon");
    // Next.js serves src/app/icon.png as the favicon for every page.
    expect(existsSync(join(ROOT, "src/app/icon.png"))).toBe(true);
  });

  it("the tab icon is the bare mark on a transparent background, the same picture in the kit, the .ico and Next's app icon, and the page title is Figbloom CRM", () => {
    // PNG colour type 6 (RGBA) or a palette (type 3) with a tRNS chunk: both carry transparency.
    const hasAlpha = (file: string) => {
      const png = readFileSync(join(ROOT, file));
      return png[25] === 6 || (png[25] === 3 && png.includes(Buffer.from("tRNS")));
    };
    for (const f of ["public/brand/favicon-32.png", "public/brand/favicon-192.png", "public/brand/favicon-512.png", "src/app/icon.png"]) expect(hasAlpha(f), `${f} must be transparent`).toBe(true);
    // The same picture: compare the image chunks only, so a metadata block added by a signing or optimising tool does not matter.
    const pixels = (file: string) => {
      const png = readFileSync(join(ROOT, file));
      const parts: Buffer[] = [];
      for (let at = 8; at + 8 <= png.length; ) {
        const length = png.readUInt32BE(at);
        const type = png.toString("ascii", at + 4, at + 8);
        if (["IHDR", "PLTE", "tRNS", "IDAT"].includes(type)) parts.push(png.subarray(at + 4, at + 8 + length));
        at += 12 + length;
      }
      return Buffer.concat(parts);
    };
    expect(pixels("src/app/icon.png").equals(pixels("public/brand/favicon-512.png"))).toBe(true);
    expect(read("src/app/layout.tsx")).toContain('const SITE_TITLE = "Figbloom CRM";');
    expect(read("src/app/layout.tsx")).not.toContain("CRM | Figbloom");
  });

  it("the service worker's saved files and its notification icons", () => {
    const sw = read("public/sw.js");
    const urls = new Set([...sw.matchAll(/"(\/(?:icons|brand)\/[^"]+)"/g)].map((m) => m[1]));
    expect(urls.size).toBeGreaterThanOrEqual(2);
    for (const url of urls) expect(exists(url), `service worker file ${url} is missing`).toBe(true);
  });

  it("the offline page's images", () => {
    const html = read("public/offline.html");
    for (const m of html.matchAll(/<img[^>]+src="(\/[^"]+)"/g)) expect(exists(m[1]), `offline page image ${m[1]} is missing`).toBe(true);
  });
});
