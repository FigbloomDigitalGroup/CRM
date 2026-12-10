import type { CSSProperties } from "react";
import { CRM_OPACITY, CRM_PATH, FIGBLOOM_PATH, LEAF_PATH, LOGO_ORANGE, MARK_HEIGHT, MARK_VIEWBOX, MARK_WIDTH, RING, SMILE_PATH, WORD_VIEWBOX, WORD_WIDTH } from "./brandGeometry";

/**
 * THE Figbloom CRM logo (FIG-1590): the one component every page and surface draws it with. The Figbloom HR icon, copied exactly, then "Figbloom"
 * (semibold) and "CRM" (light), all as outlines so it needs no font and looks the same everywhere. The drawing is `brandGeometry.ts`; the files in
 * `public/brand/` are generated from the same numbers (docs/BRAND.md). `tests/logoGuard.test.ts` fails if another file names a logo file or draws the logo again.
 *
 * Presentational only. Its layout is inline, so it holds even on the error page that has no stylesheet; the colours come from `globals.css` (`.fb-logo--*`).
 *  - `variant`: `"full"` (the mark, then the name; the default) or `"mark"` (the symbol alone).
 *  - `size`: the scale in px, the wordmark's font size as before. Both variants are `round(size x 1.38)` px tall, and the gap in the full logo is `0.8 x size`.
 *  - `tone`: `"light"` for light surfaces (Sky blue), `"dark"` for dark and Sky blue surfaces (white), `"mono"` for one colour taken from the text colour
 *    around it (the leaf takes that colour too). In `light` and `dark` the leaf is the brand orange.
 *  - `color`: only for a page that loads no stylesheet (the global error page). It replaces the tone's colour for the ring, the smile and the name.
 */
export type LogoTone = "light" | "dark" | "mono";

const HEIGHT_PER_SIZE = 1.38;

/** The symbol's shapes. `ring` colours the ring and the smile; `leaf` the leaf. */
export function LogoShapes({ ring = "currentColor", leaf = LOGO_ORANGE }: { ring?: string; leaf?: string }) {
  return (
    <>
      <circle cx={RING.cx} cy={RING.cy} r={RING.r} fill="none" stroke={ring} strokeWidth={RING.strokeWidth} />
      <path d={SMILE_PATH} fill={ring} />
      <path className="fbm-leaf" d={LEAF_PATH} fill={leaf} />
    </>
  );
}

/**
 * The symbol alone as a bare `<svg>` that the surrounding CSS sizes (the sign-in hero, the platform header, the suspended screen). The ring follows
 * `currentColor`; the leaf is the brand orange unless `leaf` says otherwise. Prefer `<Logo variant="mark" />` wherever the size is a number.
 */
export function LogoGlyph({ className, leaf }: { className?: string; leaf?: string; /** Kept so older callers still compile: nothing needs a unique id. */ idSuffix?: string }) {
  return (
    <svg className={className} viewBox={MARK_VIEWBOX} aria-hidden="true" focusable="false">
      <LogoShapes leaf={leaf ?? "var(--brand-orange)"} />
    </svg>
  );
}

export function Logo({
  variant = "full",
  size = 24,
  tone = "light",
  color,
  className,
}: {
  variant?: "mark" | "full";
  size?: number;
  tone?: LogoTone;
  color?: string;
  className?: string;
}) {
  const height = Math.round(size * HEIGHT_PER_SIZE);
  const leaf = tone === "mono" ? "currentColor" : LOGO_ORANGE;
  const classes = ["fb-logo", `fb-logo--${tone}`, variant === "mark" ? "fb-logo--mark" : null, className].filter(Boolean).join(" ");
  const style: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "0.8em", whiteSpace: "nowrap", fontSize: size, ...(color ? { color } : null) };
  return (
    <span className={classes} style={style} role="img" aria-label="Figbloom CRM">
      <svg className="fb-logo__mark" width={(height * MARK_WIDTH) / MARK_HEIGHT} height={height} viewBox={MARK_VIEWBOX} aria-hidden="true" focusable="false" style={{ flex: "none", display: "block" }}>
        <LogoShapes ring="currentColor" leaf={leaf} />
      </svg>
      {variant === "full" ? (
        <svg className="fb-logo__word" width={(height * WORD_WIDTH) / MARK_HEIGHT} height={height} viewBox={WORD_VIEWBOX} aria-hidden="true" focusable="false" style={{ flex: "none", display: "block" }}>
          <path d={FIGBLOOM_PATH} fill="currentColor" />
          <path d={CRM_PATH} fill="currentColor" fillOpacity={CRM_OPACITY} />
        </svg>
      ) : null}
    </span>
  );
}
