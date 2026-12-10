# Known gaps and open decisions

Things that are knowingly left as they are, with why and what would close them. Add a row when something is left on purpose; remove it (or mark it closed with the date and issue) when it is settled. Older per-milestone "Known gaps" stay in `IMPLEMENTATION_NOTES.md` and the milestone docs.

## Open

### G-01 The public signing page still carries a small Figbloom logo (logo and multi-tenancy)

- **Where:** `src/app/sign/layout.tsx` (the `sgn__foot` footer, `Logo` at size 14), styled in `src/app/sign/sign.css`. Recorded in `docs/LOGO_INVENTORY.md`.
- **The concern:** Figbloom CRM is multi-tenant. The page a customer opens to sign a quote belongs to the organisation that sent it (its name is in the header). A Figbloom logo in the footer is a small "powered by" mark. Some organisations may not want their customer to see the platform's brand on their own document.
- **Why it was left:** it is outside the logo work (FIG-1590) that Given approved for the app and sign-in pages. On 8 Dec 2026 Given decided to leave it for now. Quotes and invoices themselves carry no Figbloom logo (decided 12 Nov 2026, FIG-1590).
- **What would close it:** one of (a) remove the footer logo; (b) make it an organisation setting, "Show Figbloom mark on signing pages", off or on by default, set by the platform; (c) keep it for every organisation and say so in the terms. A product decision for Given. If (a) or (b), the change is one component in `sign/layout.tsx`, and `tests/logoGuard.test.ts` and `docs/LOGO_INVENTORY.md` need updating with it.
- **Owner:** Given. **Raised:** 8 Dec 2026 (FIG-1590 follow-up).

### G-02 Members with their own colours see sky blue on the sign-in pages (FIG-1591)

- **Why:** the device remembers a theme key only (no personal data), and colours a member typed in have no key. Storing the hex values would also be non-personal, but was not asked for and widens what the cookie carries.
- **What would close it:** store the three hex colours in the same cookie, validated on read, and have `authTokens()` take them. Needs a decision, then a small change in `src/ui/theme/authTheme.ts`.
- **Owner:** Given.

### G-03 `APP_BASE_URL` must be set in production

- **Why:** system emails link their logo as an image on the app's own address (`src/lib/brandMarkup.ts`), and link previews need an absolute address (`metadataBase` in the root layout). Without it they fall back to `http://localhost:3000`.
- **What would close it:** set `APP_BASE_URL` on dev-given, staging and production, and check one real email and one link preview.
- **Owner:** whoever deploys (Given / Michael).

### G-04 Checks that only run on Given's machine

These could not be run from the cloud session and block moving FIG-1589, FIG-1590 and FIG-1591 to Done: the work committed; typecheck; lint; the full suite; `npm run build`; `npm run check:bundle-budget`; `frozenAuthSource`; the Playwright snapshots (Linux and Windows); `e2e/auth-theme.spec.ts`; and a check of the install icon and favicon on a phone.

### G-05 The pale tab icon is hard to see on a light browser tab bar

- **Where:** `public/brand/favicon*.png`, `favicon.ico`, `src/app/icon.png` (the browser tab icon, `docs/BRAND.md`).
- **The concern:** on 8 Dec 2026 Given asked for the bare g with the orange leaf on a transparent background, like the Figbloom HR tab icon; on 10 Dec 2026 he changed the ring and tail from white to the grey-blue of "CRM" (`#C5D2DC`). It shows well on a dark tab bar, which is what Given uses, but on a light browser theme (and in light search-result lists) the pale ring has little contrast and only the orange leaf stands out.
- **What would close it:** serve a sky-blue (`#336182`) version of the same mark to light browsers with `media="(prefers-color-scheme: light)"` icon links (Next.js `icons` accepts `media`), keeping the pale one for dark. No change to the shape or size. Or accept it as is.
- **Owner:** Given.

## Closed

_None yet._
