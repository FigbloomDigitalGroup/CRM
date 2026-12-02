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

import { normalizeMeetingCode } from "./meetingCodes";

export { MAX_MEETING_CODE, MEETING_PERIOD_DAYS, daysUntilNextCode, meetingPeriod, normalizeMeetingCode, periodMeetingCode } from "./meetingCodes";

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
