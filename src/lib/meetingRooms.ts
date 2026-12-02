import { createHmac } from "node:crypto";

/**
 * Instant video rooms (Video Conference > Meet now), the same way the Figbloom HR platform does them: the meeting code people see and type
 * ("witty-gold-brief-15", or their own) is only a label. The Jitsi room it opens is a hash of the code AND a secret that belongs to the
 * organisation, so the same code opens a different room in every organisation and nobody outside can work out a room's name from the code
 * or the date.
 *
 * Differences from HR, on purpose: the secret is derived on the server (HMAC of the organisation id under `INTEGRATION_ENCRYPTION_KEY`), so
 * it is never sent to the browser and needs no table; and a missing key throws, it never falls back to a public room.
 */

/** The suggested code changes every this many days. */
export const MEETING_PERIOD_DAYS = 5;
const START = Date.UTC(2024, 0, 1);
const DAY = 1000 * 60 * 60 * 24;

const daysSinceStart = (now: Date) => Math.floor((now.getTime() - START) / DAY);

/** Which 5-day period a date falls in. */
export const meetingPeriod = (now: Date = new Date()) => Math.floor(daysSinceStart(now) / MEETING_PERIOD_DAYS);

/** Days until the suggested code changes (1..5). */
export const daysUntilNextCode = (now: Date = new Date()) => MEETING_PERIOD_DAYS - (((daysSinceStart(now) % MEETING_PERIOD_DAYS) + MEETING_PERIOD_DAYS) % MEETING_PERIOD_DAYS);

const ADJECTIVES = ["quick", "bright", "clear", "happy", "smart", "brave", "calm", "eager", "gentle", "jolly", "kind", "lively", "nice", "proud", "silly", "witty"];
const NOUNS = ["team", "meeting", "session", "call", "huddle", "chat", "talk", "brief", "review", "sync", "standup", "planning", "brainstorm", "workshop"];
const COLORS = ["red", "blue", "green", "gold", "silver", "navy", "teal", "ruby", "pearl", "amber", "ivory", "ebony"];

/** This period's meeting code: an easy label to say out loud. The same label everywhere, on purpose: it is not the room, so it gives nothing away. */
export function periodMeetingCode(now: Date = new Date()): string {
  const p = meetingPeriod(now);
  return `${ADJECTIVES[(p * 3) % ADJECTIVES.length]}-${COLORS[(p * 11) % COLORS.length]}-${NOUNS[(p * 7) % NOUNS.length]}-${(p % 99).toString().padStart(2, "0")}`;
}

/** How a typed code is compared: case and spaces do not matter ("Weekly Sync" is "weeklysync"). */
export const normalizeMeetingCode = (code: string) => code.trim().toLowerCase().replace(/\s+/g, "");

export const MAX_MEETING_CODE = 80;

/** The organisation's room secret: derived, so nothing is stored and nothing reaches the browser. */
export function organisationRoomSecret(organizationId: string, key: string | undefined = process.env.INTEGRATION_ENCRYPTION_KEY): string {
  if (!key) throw new Error("No meeting secret is available (INTEGRATION_ENCRYPTION_KEY is not set).");
  return createHmac("sha256", Buffer.from(key, "base64")).update(`meeting-room:${organizationId}`).digest("hex");
}

/** "figbloom-" and 32 hex characters of HMAC(secret, code). Without the secret the room cannot be found; with another organisation's it is another room. */
export function organisationRoomName(secret: string, code: string): string {
  if (!secret) throw new Error("No meeting secret");
  const normalized = normalizeMeetingCode(code);
  if (!normalized) throw new Error("No meeting code");
  return `figbloom-${createHmac("sha256", secret).update(normalized).digest("hex").slice(0, 32)}`;
}
