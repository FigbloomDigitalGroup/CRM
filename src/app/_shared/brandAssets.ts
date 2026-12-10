/**
 * The public address of every logo and icon file (FIG-1590). Page metadata, the web app manifest, the head of the signed-in app and the system emails
 * take their addresses from here, so a file is named in one place and `tests/logoGuard.test.ts` can fail any other file that spells a logo path out.
 * The files themselves are in `public/brand/` (the kit, docs/BRAND.md) and `public/icons/` (install icons). `public/sw.js` and `public/offline.html`
 * are plain files that cannot import this; `tests/brandKit.test.ts` checks that what they name exists.
 */
export const BRAND = {
  favicon: "/brand/favicon.ico",
  favicon32: "/brand/favicon-32.png",
  favicon192: "/brand/favicon-192.png",
  favicon512: "/brand/favicon-512.png",
  /** The full logo as a PNG, for places that cannot draw SVG (email). */
  logoPng: "/brand/figbloom-logo.png",
  openGraph: "/brand/og-image.png",
  appleTouchIcon: "/icons/apple-touch-icon.png",
  icon192: "/icons/icon-192.png",
  icon512: "/icons/icon-512.png",
  iconMaskable512: "/icons/icon-maskable-512.png",
} as const;

export const OPEN_GRAPH_SIZE = { width: 1200, height: 630 } as const;
