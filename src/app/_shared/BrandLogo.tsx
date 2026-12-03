import { MarkShapes } from "./BrandMark";
import { CRM_OPACITY, CRM_PATH, FIGBLOOM_PATH, LOGO_ORANGE, MARK_HEIGHT, MARK_VIEWBOX, MARK_WIDTH, WORD_VIEWBOX, WORD_WIDTH } from "./brandGeometry";

/**
 * The Figbloom CRM logo: the Figbloom HR icon next to "Figbloom" (semibold) and "CRM" (light), all drawn as outlines so it needs no font.
 * Presentational only. The layout and colours live in `globals.css` (`.fb-logo`), which every page loads, including the sign-in side pages.
 */

/** Just the mark. `ring` colours the ring and the smile; `leaf` the leaf (the brand orange by default). */
export function FigbloomMark({ height = 32, ring = "#fff", leaf = LOGO_ORANGE, className }: { height?: number; ring?: string; leaf?: string; className?: string }) {
  return (
    <svg className={className} width={(height * MARK_WIDTH) / MARK_HEIGHT} height={height} viewBox={MARK_VIEWBOX} aria-hidden="true" focusable="false">
      <MarkShapes ring={ring} leaf={leaf} />
    </svg>
  );
}

/**
 * The full lockup. `size` is the wordmark's font size in px (as before): the mark and the gap scale with it.
 * `dark` is for dark surfaces (all white, "CRM" lighter); `light` is for light surfaces (Sky blue with the orange leaf).
 */
export function FigbloomLogo({ size = 24, tone = "dark", className }: { size?: number; tone?: "dark" | "light"; className?: string }) {
  const height = Math.round(size * 1.38);
  return (
    <span className={["fb-logo", `fb-logo--${tone}`, className].filter(Boolean).join(" ")} style={{ fontSize: size }} role="img" aria-label="Figbloom CRM">
      <FigbloomMark height={height} ring="currentColor" leaf={tone === "light" ? LOGO_ORANGE : "currentColor"} className="fb-logo__mark" />
      <svg className="fb-logo__word" width={(height * WORD_WIDTH) / MARK_HEIGHT} height={height} viewBox={WORD_VIEWBOX} aria-hidden="true" focusable="false">
        <path d={FIGBLOOM_PATH} fill="currentColor" />
        <path d={CRM_PATH} fill="currentColor" fillOpacity={CRM_OPACITY} />
      </svg>
    </span>
  );
}
