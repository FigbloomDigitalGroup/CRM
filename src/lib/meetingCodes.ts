/**
 * The parts of the instant-room logic that need nothing from Node: this period's suggested meeting code and how a typed code is compared.
 * They live apart from `meetingRooms.ts` (which uses `node:crypto` for the room name and secret) so the Meet now screen can import them in the
 * browser build.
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
