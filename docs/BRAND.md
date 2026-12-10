# Figbloom CRM brand kit

The approved Figbloom CRM logo, how to use it, and what not to do. Chosen by Given (FIG-1589). Files are in `public/brand/` and `public/icons/`. A hand-off zip and a preview sheet are in `assets/brand-kit/`. The drawing itself lives in `src/app/_shared/brandGeometry.ts`; every file below is generated from it, so never redraw or "tidy" the logo by hand.

## The logo

* **Mark (symbol):** a ring (the O), a short tail under it with rounded ends, and a leaf above it. It keeps the proportions of the Figbloom HR icon (ring, hole and tail), with the tail ends rounded and the leaf lifted off the ring, so there is a clear gap (about 9% of the ring's width) between the O and the leaf. Approved by Given on 10 Dec 2026.
* **Name:** "Figbloom" in semibold and "CRM" in light, at 72% strength, in Outfit. Drawn as outlines, so no font is needed.
* **Full logo:** the mark, then the name, on one baseline.

## Colour rule

| Part | Rule |
|---|---|
| Ring and tail (the symbol) | **Sky blue `#336182`** by default. On the sign-in pages it follows the member's chosen colour (variable `--fb-symbol`, from the theme key the device remembers; FIG-1591, docs/DESIGN_SYSTEM.md). Members with their own colours see the default there. White on dark and sky-blue surfaces. |
| Name | Stays neutral: Sky blue by default, white on dark. It does **not** take the member's colour (variable `--fb-name`). |
| Leaf | **Orange `#FF9400`, always.** Never recolour it, and never use orange for the ring or name. In the one-colour versions the leaf takes the single colour. |

## Files

| File | Use it for |
|---|---|
| `figbloom-logo.svg` / `.png` | The default full logo on white and light surfaces. |
| `figbloom-logo-dark.svg` / `.png` | The full logo on dark and Sky blue surfaces (white, orange leaf). Also used in the Open Graph image. |
| `figbloom-logo-currentcolor.svg` | Full logo pasted **inline** into a page, so CSS colours it. Set `--fb-symbol`, `--fb-name` and `--fb-leaf` (fall back to `currentColor`, `currentColor`, orange). As an `<img>` the variables are not seen and it shows black. |
| `figbloom-logo-mono.svg` / `.png` | One colour (`#111`), no orange. Print, stamps and fax. **Not for quotes and invoices:** those carry the organisation's own logo or name, never Figbloom's. |
| `figbloom-mark.svg` / `.png` | The symbol alone, in colour. App tiles and avatars on light surfaces. |
| `figbloom-mark-currentcolor.svg` | The symbol alone, inline, themable the same way. |
| `figbloom-mark-dark.svg` | The symbol alone on dark and Sky blue surfaces. |
| `figbloom-mark-mono.svg` / `.png` | The symbol alone, one colour. |
| `favicon.ico` | Browser tab icon: 16, 32 and 48 px in one file. The bare mark (ring and tail in the grey-blue of "CRM", `#C5D2DC`, and the orange leaf) on a transparent background, like the Figbloom HR tab icon. |
| `favicon-32.png`, `favicon-192.png`, `favicon-512.png` | The same transparent tab icon as PNG. `src/app/icon.png` (served by Next.js as the tab icon for every page) is the same picture as `favicon-512.png`. |
| `og-image.png` | 1200 x 630 social preview (link cards). Logo only. |
| `../icons/apple-touch-icon.png` | iPhone and iPad home screen (180 px). Built by `scripts/build-brand-kit.py` from the same mark. |
| `../icons/icon-192.png`, `icon-512.png` | Install icons ("any" purpose) named in the web app manifest. |
| `../icons/icon-maskable-512.png` | Install icon for Android shapes. Full tile, so the system can crop it. |

In React there is one component, `Logo` (`src/app/_shared/Logo.tsx`; the shell imports it from `src/ui/shell/Logo.tsx`). Props: `variant` (`"full"` or `"mark"`), `size` (px; the wordmark's font size, and the logo is `round(size x 1.38)` px tall) and `tone` (`"light"` for light surfaces, `"dark"` for dark and Sky blue ones, `"mono"` for the colour of the surrounding text). `LogoGlyph` is the bare symbol for CSS-sized spots (the sign-in hero imports it as `BrandMark`). File paths for icons and the preview image come from `src/app/_shared/brandAssets.ts`, never typed out. `tests/logoGuard.test.ts` fails if another file names a logo file or draws the logo again.

The old `public/figbloom-logo.jpg` (the Figbloom Digital Group badge) and the first logo component `BrandLogo.tsx` were removed in FIG-1590 (P2-07), once nothing used them.

## Size and clear space

* **Minimum size:** full logo, 20 px tall (24 px is the usual top-bar and sidebar size). Symbol alone, 16 px tall. Below 24 px use the full logo only if the name must be readable; otherwise use the symbol.
* **Favicon:** 16 px is the smallest. The tab icon is the bare mark on a transparent background, 14 px tall in a 16 px icon (87.5%, the same size as the g in the Figbloom HR icon), so the ring and leaf stay clear. The ring and tail are the pale grey-blue `#C5D2DC` (`LOGO_TAB_ICON`: the colour "CRM" has on the dark logo), chosen by Given on 10 Dec 2026 instead of white. It shows on a dark browser tab bar; on a light one it is faint (see `docs/GAPS.md` G-05). The install and home-screen icons in `public/icons/` keep the sky disc: they need a background.
* **Page title:** the browser tab title is `Figbloom CRM` (`SITE_TITLE` in `src/app/layout.tsx`). A page may set its own title.
* **Clear space:** keep at least 25% of the logo's height free on every side (about half the ring's width). No text, edge or picture inside that space.
* **Never stretch.** Scale both sides together. Keep the proportions of the SVG's `viewBox`.

## Surfaces

| Surface | File |
|---|---|
| White, light grey, light pages | `figbloom-logo.svg` |
| Dark pages, the sidebar | `figbloom-logo-dark.svg` |
| Sky blue (`#336182`) | `figbloom-logo-dark.svg` |
| Photos or busy images | `figbloom-logo-dark.svg` on a solid sky-blue panel, never straight on the picture |
| Print (Figbloom's own material) | `figbloom-logo-mono.svg` or `.png` |
| Quotes and invoices | **No Figbloom logo.** The organisation's own logo or name only (multi-tenant) |

## What not to do

* Do not redraw, trace again, outline-trace a screenshot or "improve" the shapes. Use the files.
* Do not change the icon's structure, move the leaf, or swap the tail, and do not close the gap between the leaf and the ring.
* Do not recolour the leaf, or colour the name with a member's colour.
* Do not use the leaf orange for anything that is not the leaf in the logo.
* Do not add shadows, outlines, gradients, glows or effects.
* Do not set the logo in another font, or retype "Figbloom CRM" as text in place of the logo.
* Do not put the Sky blue logo on a dark or Sky blue surface (low contrast). Use the dark version.
* Do not use the JPEG badge as the CRM logo.

## Regenerating the kit

Run `python3 scripts/build-brand-kit.py` from the repository root (needs `rsvg-convert` and Pillow). It builds `public/brand/` from `brandGeometry.ts`: each SVG (numbers trimmed, no metadata), the PNGs (flat-colour palettes, compressed), the favicon, `src/app/icon.png` and the four install icons in `public/icons/`. Then `python3 scripts/build-brand-kit-preview.py` rebuilds the hand-off preview sheet and zip in `assets/brand-kit/`. Running it twice gives identical files. `tests/brandKit.test.ts` fails if a kit file is missing, empty, oversized, off-colour or the wrong pixel size, or if a file named by the manifest, the HTML head, the service worker or the offline page is missing. Sizes are kept small for the bundle budget (`npm run check:bundle-budget`): the whole kit is about 270 KB on disk (about 150 KB of drawing plus a signed content-credentials block of about 8 KB in each file delivered through Claude; running the build script on your own machine gives the smaller files, and an SVG optimiser may strip the block if you prefer), and none of it is imported by the JavaScript bundle.
