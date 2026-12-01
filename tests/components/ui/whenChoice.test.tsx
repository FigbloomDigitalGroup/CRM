import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { CUSTOM_WHEN, CustomWhenDialog, WHEN_PAST_MESSAGE, WhenChoice, customWhenIsPast, resolveWhen, type WhenPreset } from "../../../src/ui";

const NOW = new Date("2026-11-18T05:00:00Z");
const PRESETS: WhenPreset[] = [
  { id: "tomorrow", label: "Tomorrow", days: 1 },
  { id: "3days", label: "In 3 days", days: 3 },
  { id: "week", label: "Next week", days: 7 },
];

function Harness({ onCustom }: { onCustom?: (iso: string) => void }) {
  const [when, setWhen] = useState("tomorrow");
  const [custom, setCustom] = useState("");
  return (
    <WhenChoice
      presets={PRESETS}
      value={when}
      onChange={setWhen}
      custom={custom}
      onCustomChange={(iso) => {
        setCustom(iso);
        onCustom?.(iso);
      }}
      now={NOW}
    />
  );
}

describe("next-action date choice with Custom", () => {
  it("keeps Tomorrow, In 3 days and Next week and adds Custom", () => {
    render(<Harness />);
    for (const name of ["Tomorrow", "In 3 days", "Next week", "Custom"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.queryByLabelText("Date")).not.toBeInTheDocument();
  });

  it("Custom shows the date and time input, starting tomorrow, and a chosen date is sent as an ISO instant", async () => {
    const onCustom = vi.fn();
    render(<Harness onCustom={onCustom} />);
    await userEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(screen.getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Date")).toBeInTheDocument();
    expect(screen.getByLabelText("Time")).toBeInTheDocument();
    expect(onCustom).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-12" } });
    expect(onCustom).toHaveBeenLastCalledWith(expect.stringMatching(/^2026-12-1[12]T.*Z$/));
    expect(screen.queryByText(WHEN_PAST_MESSAGE)).not.toBeInTheDocument();
  });

  it("says so when the custom date has already passed", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole("button", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-01" } });
    expect(screen.getByText(WHEN_PAST_MESSAGE)).toBeInTheDocument();
  });

  it("resolveWhen: a preset is that many days ahead at 10:00; Custom is the exact instant; empty Custom is null", () => {
    const tomorrow = resolveWhen("tomorrow", PRESETS, "", NOW)!;
    expect(tomorrow.getHours()).toBe(10);
    expect(Math.round((tomorrow.getTime() - NOW.getTime()) / 86400000)).toBe(1);
    expect(resolveWhen(CUSTOM_WHEN, PRESETS, "2026-12-12T09:30:00.000Z", NOW)!.toISOString()).toBe("2026-12-12T09:30:00.000Z");
    expect(resolveWhen(CUSTOM_WHEN, PRESETS, "", NOW)).toBeNull();
    expect(customWhenIsPast(CUSTOM_WHEN, "2026-11-01T09:00:00.000Z", NOW)).toBe(true);
    expect(customWhenIsPast("tomorrow", "2026-11-01T09:00:00.000Z", NOW)).toBe(false);
  });
});

describe("custom snooze dialog", () => {
  it("confirms a future date and blocks a past one", () => {
    const onConfirm = vi.fn();
    render(<CustomWhenDialog open title="Snooze it" onClose={() => undefined} onConfirm={onConfirm} now={NOW} />);
    const go = screen.getByRole("button", { name: "Snooze" });
    expect(go).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-01" } });
    expect(go).toBeDisabled();
    expect(screen.getByText(WHEN_PAST_MESSAGE)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-12" } });
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0]![0]).toBeInstanceOf(Date);
  });
});
