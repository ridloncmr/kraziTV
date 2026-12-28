import {
  displayTime,
  displayTimeRange,
} from "../../controls/formatting/display-time.js";
import type { SpecialPreview as Preview } from "./contracts.js";
import { specialWords } from "./special-words.js";

/**
 * Shows what saving a special would air, exactly as the server previewed
 * it: its range, its programs, the off-air interval before and inside it, the
 * ordinary program it pushes later, what resumes after it, and every
 * conflict in the owner's words, or the server's for a conflict the web app
 * has no words for. Beyond the horizon the surrounding schedule is planned
 * closer to the date, so it says so and labels a collection's programs as
 * estimated.
 */
export function SpecialPreview({ preview }: { preview: Preview }) {
  // Words one interval as the times the owner reads in the guide.
  const range = (interval: { startsAt: string; endsAt: string }) =>
    displayTimeRange(interval.startsAt, interval.endsAt);
  if (preview.conflicts.length > 0) {
    return (
      <div role="alert" aria-label="Special conflicts">
        <p>This special cannot be saved:</p>
        <ul>
          {preview.conflicts.map((conflict) => (
            <li key={conflict.code}>
              {specialWords(conflict.code, conflict) ?? conflict.message}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <section aria-label="Special preview">
      {preview.startsAt && preview.endsAt && (
        <p>
          Airs {range({ startsAt: preview.startsAt, endsAt: preview.endsAt })}
          {preview.endKind === "program_derived"
            ? ", ending with its last program."
            : "."}
        </p>
      )}
      {preview.beyondHorizon && (
        <p className="secondary">
          The programming around this special is planned closer to the date, so
          nothing is moved for it yet.
        </p>
      )}
      <ol aria-label="Special programs">
        {(preview.programs ?? []).map((program, index) => (
          <li key={`${program.mediaItemId}-${index}`}>
            {program.title} · {range(program)}
            {program.estimated && " (estimated)"}
          </li>
        ))}
      </ol>
      {preview.programs?.length === 0 && (
        <p>No program fits; the channel is off air for the whole range.</p>
      )}
      {preview.offAirBefore && (
        <p>Off air before it: {range(preview.offAirBefore)}.</p>
      )}
      {preview.offAirInside && (
        <p>Off air inside it: {range(preview.offAirInside)}.</p>
      )}
      {preview.deferredProgram && (
        <p>
          {preview.deferredProgram.title} airs after the special instead of
          before it.
        </p>
      )}
      {preview.resumesWith && (
        <p>
          Normal programming resumes with {preview.resumesWith.title} at{" "}
          {displayTime(preview.resumesWith.startsAt)}.
        </p>
      )}
    </section>
  );
}
