import { describe, expect, it } from "vitest";
import { daysUntilNextCode, normalizeMeetingCode, organisationRoomName, organisationRoomSecret, periodMeetingCode } from "../src/lib/meetingRooms";

const KEY = Buffer.alloc(32, 7).toString("base64");

describe("instant video rooms (Meet now)", () => {
  it("suggests the same code all through a five-day period, then a new one", () => {
    const a = new Date(Date.UTC(2026, 11, 1));
    expect(periodMeetingCode(a)).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d\d$/);
    const start = new Date(Date.UTC(2024, 0, 1)); // the first day of a period
    expect(periodMeetingCode(new Date(start.getTime() + 4 * 86_400_000))).toBe(periodMeetingCode(start));
    expect(periodMeetingCode(new Date(start.getTime() + 5 * 86_400_000))).not.toBe(periodMeetingCode(start));
    const days = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((d) => daysUntilNextCode(new Date(Date.UTC(2026, 11, 1 + d))));
    expect(Math.min(...days)).toBe(1);
    expect(Math.max(...days)).toBe(5);
  });

  it("ignores case and spaces in a typed code", () => {
    expect(normalizeMeetingCode("  Weekly  Sync ")).toBe("weeklysync");
    const s = organisationRoomSecret("org-1", KEY);
    expect(organisationRoomName(s, "Weekly Sync")).toBe(organisationRoomName(s, "weeklysync"));
  });

  it("opens a different room for the same code in every organisation", () => {
    const a = organisationRoomName(organisationRoomSecret("org-a", KEY), "witty-gold-brief-15");
    const b = organisationRoomName(organisationRoomSecret("org-b", KEY), "witty-gold-brief-15");
    expect(a).toMatch(/^figbloom-[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("witty");
  });

  it("cannot find the room without the key: it never falls back to a public room", () => {
    expect(() => organisationRoomSecret("org-a", "")).toThrow();
    expect(() => organisationRoomName("", "code")).toThrow();
    expect(() => organisationRoomName("secret", "   ")).toThrow();
  });
});
