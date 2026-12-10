# Logo inventory (FIG-1589, P2-06)

Taken on 4 Dec 2026 from the `makeover/logo-sky-blue` branch, which already carries Given's chosen logo. It lists every logo file and every place the app shows a logo. **Updated the same day for FIG-1590 (P2-07):** every use below now goes through the one `Logo` component (or, for emails, its PNG version in `src/lib/brandMarkup.ts`).

## The decision

Given chose the final logo in chat on 3 and 4 Dec 2026 (recorded in a comment on FIG-1589): the Figbloom HR icon, copied exactly, with the name set in Outfit ("Figbloom" semibold, "CRM" light at 72% strength). **Sky blue `#336182` is the default colour. The leaf is orange `#FF9400` everywhere.** On dark and sky-blue surfaces the mark and name are white.

## Files

| File | What it is | Status |
|---|---|---|
| `public/brand/*` | The logo kit (this issue). See `docs/BRAND.md`. | **New. Final.** |
| `public/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` | Install and home-screen icons. Sky disc or tile, white mark, orange leaf. | Final (rebuilt from the new mark on 10 Dec 2026 by `scripts/build-brand-kit.py`) |
| `src/app/icon.png` | The tab icon Next.js serves on every page. Same image as `favicon-512.png` (grey-blue ring and tail `#C5D2DC`, orange leaf, transparent; Given, 10 Dec 2026). | Final |
| `src/app/_shared/brandGeometry.ts` | The one source of the drawing (paths, colours, sizes). The kit is generated from it. | Final. Do not edit by hand. |
| `src/app/_shared/BrandMark.tsx` | One-line re-export of `LogoGlyph` under the name the frozen hero imports. | Final |
| `src/app/_shared/Logo.tsx` | **The one logo component** (`Logo`, plus `LogoGlyph` for CSS-sized marks). | Final |
| `src/app/_shared/brandAssets.ts` | The one list of logo and icon file addresses. | Final |
| `src/lib/brandMarkup.ts` | The logo as strings for system emails (PNG) and printed documents (inline SVG). | Final |
| `src/ui/shell/Logo.tsx` | Re-export of `Logo` for the app shell. | Final |
| `public/figbloom-logo.jpg` | The Figbloom Digital Group badge. A JPEG, so it could not take a theme colour. | **Deleted in FIG-1590** |
| `src/app/_shared/BrandLogo.tsx` | The first React logo component, replaced by `Logo.tsx`. | **Deleted in FIG-1590** |
| `public/offline.html` | Offline page. Shows `/icons/icon-192.png`. | Final |

## Where a logo is shown

| Place | File | What it uses |
|---|---|---|
| Sign-in, sign-up and the other auth pages (top left) | `src/app/_shared/AuthLayout.tsx` | `Logo`, light tone |
| Sign-in hero (frozen page) | `src/app/_shared/AuthHero.tsx` | `BrandMark` (not edited: frozen) |
| Sidebar | `src/ui/shell/Sidebar.tsx` | `Logo`, dark tone |
| Top bar (organisation tile) | `src/ui/shell/TopBar.tsx` | The organisation's own logo, else `Logo` (mark) |
| Platform console | `src/ui/screens/platform/PlatformShell.tsx`, `Mobile.tsx` | `Logo`, `BrandMark` (the symbol, from `Logo.tsx`) |
| Suspended screen | `src/ui/screens/orgside/SuspendedScreen.tsx` | `BrandMark` |
| Error page | `src/app/global-error.tsx` | Inline lockup from `brandGeometry.ts` |
| Mobile screens | `src/ui/screens/mobile/MobileFrame.tsx`, `Sheets.tsx` | Shell components above |
| Organisation profile | `src/ui/screens/settings/OrganisationProfile.tsx` | The organisation's own uploaded logo (a member's file, not the Figbloom logo) |
| Quote and invoice documents | `src/lib/quoteDocument.ts`, `invoiceDocument.ts`, `documentShell.ts` | The organisation's logo through `LOGO_PLACEHOLDER`, else its name. **No Figbloom logo, on purpose.** |
| Install icons | `src/services/pwaService.ts` | `/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png` |
| Apple touch icon | `src/app/o/[orgSlug]/layout.tsx` | `/icons/apple-touch-icon.png` |
| Offline and push icons | `public/sw.js`, `public/offline.html` | `/icons/icon-192.png`, `/figbloom-logo.jpg` |
| Social preview (Open Graph) | none yet | `public/brand/og-image.png` is ready; wiring is P2-07 |

## Notes

* The issue text mentions a `public/brand/` folder. It did not exist before this change.
* A member's own logo (Organisation profile, top bar, documents) is a separate feature. The kit does not replace it.

## Added in FIG-1590 (P2-07)

| Place | File | What it uses |
|---|---|---|
| Mobile header and install banner | `src/ui/screens/mobile/MobileFrame.tsx`, `Sheets.tsx` | `Logo` (mark), dark tone (was the app-icon image) |
| Platform sign-in and verify cards | `src/ui/screens/platform/SignIn.tsx` | `Logo`, light tone (new) |
| Public signing page, every state | `src/app/sign/layout.tsx` | `Logo` in the footer (new; the organisation's name stays in the header). Left in place on purpose for now; see `docs/GAPS.md` G-01 |
| Global error page | `src/app/global-error.tsx` | `Logo` with an inline colour (no stylesheet there) |
| System emails (reset, invite, security, notifications) | `src/auth/email.ts` through `src/lib/brandMarkup.ts` | The PNG, linked on this deployment's address (new) |
| Quote and invoice documents | `src/lib/documentShell.ts` | **Deliberately no Figbloom logo** (multi-tenant: the organisation's own logo or name only; Given, 8 Dec 2026) |
| Favicon (tab icon), home-screen icon, link preview | `src/app/layout.tsx` metadata, and `src/app/icon.png` for the tab icon | `public/brand/` through `brandAssets.ts`. The tab icon is the bare transparent mark in the grey-blue of "CRM" (changed 8 Dec 2026, colour 10 Dec 2026); the home-screen icon keeps its disc |
| Install manifest, Apple touch icon | `pwaService.ts`, `src/app/o/[orgSlug]/layout.tsx` | `brandAssets.ts` |
| Service worker | `public/sw.js` | `/brand/figbloom-logo.svg`, `/icons/*`; cache renamed `figbloom-static-v3` so installed copies refresh |
