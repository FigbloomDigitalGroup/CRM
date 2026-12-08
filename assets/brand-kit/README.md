# Figbloom CRM logo kit (FIG-1589)

A hand-off copy of the approved logo files, for designers, partners and anyone who needs the files outside the app.

- `figbloom-logo-kit-preview.png`: every variant on light and dark backgrounds, the icons and the colour rules.
- `figbloom-logo-kit.zip`: the 18 logo and icon files, plus `BRAND.md` (how to use it) and `LOGO_INVENTORY.md` (where it appears).

**The source of truth is not this folder.** The app serves the files from `public/brand/`, they are generated from `src/app/_shared/brandGeometry.ts` by `scripts/build-brand-kit.py`, and `tests/brandKit.test.ts` checks them. To refresh this zip after a logo change, rebuild the kit, then zip `public/brand/` with `docs/BRAND.md` and `docs/LOGO_INVENTORY.md`. Never edit the zip by hand.

Rules in one line: the symbol follows the member colour (sky blue `#336182` by default), the name stays neutral, the leaf is always orange `#FF9400`, and quotes and invoices carry no Figbloom logo. Full guide: `docs/BRAND.md`.
