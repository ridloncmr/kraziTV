import { useId } from "react";

/** One option of a setting, with the words the owner picks it by. */
export type Choice<Value> = { value: Value; label: string };

/**
 * One setting as a labeled select, with its help text and any
 * warning beneath, which assistive technology reads as its description. The
 * warning is a live region, since it appears in answer to a choice.
 */
export function ChoiceField<Value extends string | number>({
  label,
  choices,
  value,
  hint,
  sharedHintId,
  warning,
  disabled = false,
  onChange,
}: {
  label: string;
  choices: readonly Choice<Value>[];
  value: Value;
  hint?: string | undefined;
  /** Help text the form shows itself because it explains several settings. */
  sharedHintId?: string;
  warning?: string | undefined;
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  const hintId = useId();
  const warningId = useId();
  const describedBy = [sharedHintId, hint && hintId, warning && warningId]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <label>
        {label}
        <select
          value={value}
          disabled={disabled}
          aria-describedby={describedBy || undefined}
          onChange={(event) => {
            const chosen = choices[event.target.selectedIndex];
            if (chosen) onChange(chosen.value);
          }}
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      {hint && (
        <small id={hintId} className="secondary">
          {hint}
        </small>
      )}
      {warning && (
        <p id={warningId} role="status" className="inline-notice">
          {warning}
        </p>
      )}
    </>
  );
}
