import { describe, expect, it } from "vitest";
import { schemaForField, type FieldDefinition } from "../src/lib/customFields";
import { customTimelineDate, customTimelineLabel, formatCustomDate } from "../src/lib/timelineAnswer";

/** Director Luke: "When do they want it?" accepts a chosen date, saved as custom:YYYY-MM-DD. Only that question does. */

const OPTIONS = [{ value: "this_month", label: "This month" }, { value: "no_fixed_date", label: "No fixed date" }];
const select = (key: string): FieldDefinition => ({ key, label: "Q", fieldType: "SELECT", options: OPTIONS, required: false, requiredOnQualify: false, section: "QUALIFICATION", serviceId: null, isActive: true });

describe("the custom date answer of 'When do they want it?'", () => {
  const timeline = schemaForField(select("timeline"));

  it("accepts a real calendar date and still accepts the defined choices", () => {
    expect(timeline.parse("custom:2026-12-15")).toBe("custom:2026-12-15");
    expect(timeline.parse("custom:2028-02-29")).toBe("custom:2028-02-29"); // a leap day
    expect(timeline.parse("this_month")).toBe("this_month");
    expect(timeline.parse("")).toBeNull(); // clearing the answer still works
  });

  it("refuses an impossible date, extra text and other shapes", () => {
    for (const bad of ["custom:2026-02-31", "custom:2027-02-29", "custom:2026-13-01", "custom:2026-12-15 ", "custom:2026-12-15T10:00", " custom:2026-12-15", "custom:15-12-2026", "custom:", "custom", "2026-12-15", "custom:2026-12-15;drop"]) {
      expect(timeline.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("is accepted for the timeline question only: any other choice question refuses it", () => {
    expect(schemaForField(select("budget_range")).safeParse("custom:2026-12-15").success).toBe(false);
    expect(schemaForField(select("web_type")).safeParse("custom:2026-12-15").success).toBe(false);
  });

  it("reads and writes the date without a time zone moving the day", () => {
    expect(customTimelineDate("custom:2026-12-15")).toBe("2026-12-15");
    expect(customTimelineDate("custom:2026-02-31")).toBeNull();
    expect(customTimelineDate("this_month")).toBeNull();
    expect(customTimelineDate(null)).toBeNull();
    expect(formatCustomDate("2026-12-05")).toBe("5 Dec 2026");
    expect(customTimelineLabel("custom:2026-12-15")).toBe("By 15 Dec 2026");
    expect(customTimelineLabel("this_month")).toBeNull();
  });
});
