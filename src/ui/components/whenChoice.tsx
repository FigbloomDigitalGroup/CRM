"use client";

import { useState } from "react";
import { DateTimeField } from "./forms";
import { defaultFollowUp } from "./dateTimeZone";
import { Dialog } from "./overlays";
import { useMemberOrNull } from "../data/member";

/** A quick "when" choice: tomorrow, in three days, next week, as a number of days from today. */
export interface WhenPreset {
  id: string;
  label: string;
  days: number;
}

export const CUSTOM_WHEN = "custom";
export const WHEN_PAST_MESSAGE = "Pick a date and time that is still ahead.";

/**
 * The instant a "when" choice means: the preset's day at `hour`:00 on the device's clock (as the screens did before), or, for Custom, the exact
 * instant the person chose. Null when Custom has no valid date yet.
 */
export function resolveWhen(id: string, presets: WhenPreset[], custom: string, now: Date = new Date(), hour = 10): Date | null {
  if (id === CUSTOM_WHEN) {
    if (!custom) return null;
    const d = new Date(custom);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const days = presets.find((p) => p.id === id)?.days ?? 1;
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** True when a Custom choice is already in the past, so a screen can refuse to save it. */
export function customWhenIsPast(id: string, custom: string, now: Date = new Date()): boolean {
  if (id !== CUSTOM_WHEN || !custom) return false;
  const d = new Date(custom);
  return !Number.isNaN(d.getTime()) && d.getTime() < now.getTime();
}

/**
 * The next-action date choice: the quick chips plus "Custom", which opens the shared date and time input for a specific day (for example
 * "tomorrow at 14:00" or "12 December"). The screen keeps `value` (a preset id or "custom") and `custom` (the chosen ISO instant), and
 * turns them into a due time with `resolveWhen`. Chip styling comes from the screen so it matches its own drawer.
 */
export function WhenChoice({
  presets,
  value,
  onChange,
  custom,
  onCustomChange,
  groupLabel = "When",
  groupClassName,
  chipClassName,
  now,
}: {
  presets: WhenPreset[];
  value: string;
  onChange: (id: string) => void;
  custom: string;
  onCustomChange: (iso: string) => void;
  groupLabel?: string;
  groupClassName?: string;
  chipClassName?: string;
  now?: Date;
}) {
  const member = useMemberOrNull();
  const pick = (id: string) => {
    onChange(id);
    if (id === CUSTOM_WHEN && !custom) onCustomChange(defaultFollowUp(now ?? new Date(), member?.timeZone ?? null, "10:00").toISOString());
  };
  return (
    <>
      <div className={groupClassName} role="group" aria-label={groupLabel}>
        {presets.map((p) => (
          <button key={p.id} type="button" className={chipClassName} aria-pressed={value === p.id} onClick={() => pick(p.id)}>
            {p.label}
          </button>
        ))}
        <button type="button" className={chipClassName} aria-pressed={value === CUSTOM_WHEN} onClick={() => pick(CUSTOM_WHEN)}>
          Custom
        </button>
      </div>
      {value === CUSTOM_WHEN ? (
        <DateTimeField label="Pick a date and time" value={custom} onChange={onCustomChange} required defaultTime="10:00" quickChoices={false} now={now} error={customWhenIsPast(value, custom, now) ? WHEN_PAST_MESSAGE : null} />
      ) : null}
    </>
  );
}

/** A small dialog to pick a specific date and time for a snooze (the "Custom…" choice next to Tomorrow, In 3 days and Next week). */
export function CustomWhenDialog({
  open,
  title,
  confirmLabel = "Snooze",
  onClose,
  onConfirm,
  now,
}: {
  open: boolean;
  title: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (at: Date) => void;
  now?: Date;
}) {
  const member = useMemberOrNull();
  const [iso, setIso] = useState(() => defaultFollowUp(now ?? new Date(), member?.timeZone ?? null, "09:00").toISOString());
  const past = customWhenIsPast(CUSTOM_WHEN, iso, now);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <button type="button" className="fb-btn fb-btn--secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="fb-btn fb-btn--primary" disabled={!iso || past} onClick={() => onConfirm(new Date(iso))}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <DateTimeField label="Date and time" value={iso} onChange={setIso} required defaultTime="09:00" quickChoices={false} now={now} error={past ? WHEN_PAST_MESSAGE : null} />
    </Dialog>
  );
}
