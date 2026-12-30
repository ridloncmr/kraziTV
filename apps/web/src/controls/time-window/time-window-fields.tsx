import type { ReactNode } from "react";
import type { TimeWindowDraft } from "./time-window.js";

/**
 * Two required time inputs side by side that read as one range, with a hint
 * beneath them. What the hours mean, and whether equal times are allowed, is
 * the form's to say.
 */
export function TimeWindowFields({
  startLabel,
  endLabel,
  hint,
  value,
  onChange,
}: {
  startLabel: string;
  endLabel: string;
  hint: ReactNode;
  value: TimeWindowDraft;
  onChange: (value: TimeWindowDraft) => void;
}) {
  return (
    <div className="field-pair">
      <label>
        {startLabel}
        <input
          type="time"
          required
          value={value.start}
          onChange={(event) =>
            onChange({ ...value, start: event.target.value })
          }
        />
      </label>
      <label>
        {endLabel}
        <input
          type="time"
          required
          value={value.end}
          onChange={(event) => onChange({ ...value, end: event.target.value })}
        />
      </label>
      <small className="secondary">{hint}</small>
    </div>
  );
}
