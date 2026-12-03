import { LEAF_PATH, MARK_VIEWBOX, RING, SMILE_PATH } from "./brandGeometry";

/**
 * The Figbloom CRM mark: the same icon as Figbloom HR (a leaf, a ring and one wide smile), traced from the HR logo so it is exactly the same shape.
 *
 * The ring and the smile follow `currentColor`, so the mark works on the dark sidebar (white) and on light surfaces. The leaf is the brand orange
 * unless `leaf` says otherwise (the all-white version passes `currentColor`). Purely presentational: no behaviour.
 */
export function MarkShapes({ ring = "currentColor", leaf = "var(--brand-orange)" }: { ring?: string; leaf?: string }) {
  return (
    <>
      <circle cx={RING.cx} cy={RING.cy} r={RING.r} fill="none" stroke={ring} strokeWidth={RING.strokeWidth} />
      <path d={SMILE_PATH} fill={ring} />
      <path className="fbm-leaf" d={LEAF_PATH} fill={leaf} />
    </>
  );
}

export function BrandMark({
  className,
  leaf,
}: {
  className?: string;
  /** Kept so existing callers still compile: the mark no longer uses clip paths, so nothing needs a unique id. */
  idSuffix?: string;
  /** The leaf colour. Default: the brand orange. */
  leaf?: string;
}) {
  return (
    <svg className={className} viewBox={MARK_VIEWBOX} aria-hidden="true" focusable="false">
      <MarkShapes leaf={leaf} />
    </svg>
  );
}
