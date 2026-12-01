/**
 * The qualification question "When do they want it?" (key `timeline`) is a list of choices (This month, This quarter ...). Director Luke asked for a
 * "Custom" choice: a specific date. It is stored in the same answer as the text `custom:YYYY-MM-DD`, so no table or stored definition changes and
 * organisations that already have the question keep working. Pure functions, shared by the server check and the lead page.
 */

export const TIMELINE_KEY = "timeline";
export const CUSTOM_PREFIX = "custom:";

const PATTERN = /^custom:(\d{4})-(\d{2})-(\d{2})$/;

/** The date (YYYY-MM-DD) inside a custom answer, or null when the text is not a custom answer or is not a real calendar date (2026-02-31). */
export function customTimelineDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = PATTERN.exec(value);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  const real = date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(mo) - 1 && date.getUTCDate() === Number(d);
  return real ? `${y}-${mo}-${d}` : null;
}

export function isCustomTimelineAnswer(value: unknown): boolean {
  return customTimelineDate(value) !== null;
}

/** "2026-12-15" -> "15 Dec 2026". Written from the parts, so no time zone can move the day. */
export function formatCustomDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[m - 1]} ${y}`;
}

/** What to show for a custom answer: "By 15 Dec 2026". */
export function customTimelineLabel(value: unknown): string | null {
  const ymd = customTimelineDate(value);
  return ymd ? `By ${formatCustomDate(ymd)}` : null;
}
