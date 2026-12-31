import { Fragment } from "react";
import { offAirWords } from "../../../channel-observation/airing-words.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { ApiError } from "../../../http/api-error.js";
import type { PreviewProgram } from "../../../http/contracts/programming.js";
import { refusalWords } from "../../../http/refusal-words.js";
import {
  breakWords,
  NEXT_HOURS,
  NEXT_HOURS_INTRO,
  NO_BREAKS,
  ON_THE_HALF_HOUR,
  programWords,
  unlistedWords,
} from "./next-hours-words.js";
import type { NextHours } from "./use-next-hours.js";

// How far ahead a show may start and still be listed: long enough for a movie
// and for the clock to be met more than once.
const FEW_HOURS_MS = 4 * 60 * 60_000;

/**
 * Shows what the buckets and settings above it do: the channel's next shows,
 * each with its breaks, and which start on the half hour. What an earlier read
 * answered is dimmed while a newer one is on its way, so the page keeps its
 * place without passing the old breaks off as the new. No clip is named,
 * because kraziTV may still choose others.
 */
export function NextHoursSection({
  nextHours: { canAirBreaks, programs, startsAt, error, isStale },
}: {
  nextHours: NextHours;
}) {
  if (!canAirBreaks) return null;
  // A channel with nothing to play is not a failure here: its owner may fill
  // the buckets first.
  const hasNothingToPlay =
    error instanceof ApiError && error.code === "channel_unschedulable";
  return (
    <fieldset>
      <legend>{NEXT_HOURS}</legend>
      <p className="secondary">{NEXT_HOURS_INTRO}</p>
      <RequestFeedback
        loading={isStale}
        error={hasNothingToPlay ? undefined : error}
      />
      {hasNothingToPlay && <p className="empty-state">{refusalWords(error)}</p>}
      {programs?.length === 0 && (
        <p className="empty-state">{offAirWords("schedule_gap")}</p>
      )}
      {programs !== undefined && programs.length > 0 && (
        <ol
          aria-label={NEXT_HOURS}
          aria-busy={isStale}
          className={isStale ? "next-hours out-of-date" : "next-hours"}
        >
          {listNextHours(programs, startsAt).map(
            ({ program, unlistedFrom }) => (
              <Fragment key={program?.startsAt ?? unlistedFrom}>
                {unlistedFrom !== undefined && (
                  <li>{unlistedWords(unlistedFrom)}</li>
                )}
                {program && (
                  <li>
                    {programWords(program)}{" "}
                    {program.startsOnHalfHour && (
                      <span className="row-badge">{ON_THE_HALF_HOUR}</span>
                    )}
                    <ul>
                      {program.breaks.length === 0 && <li>{NO_BREAKS}</li>}
                      {program.breaks.map((each) => (
                        <li key={each.startsAt}>{breakWords(each)}</li>
                      ))}
                    </ul>
                  </li>
                )}
              </Fragment>
            ),
          )}
        </ol>
      )}
    </fieldset>
  );
}

/**
 * Lists the programs that start within a few hours of the first, each with when
 * the time before it that no program fills began, if there is any. A last row
 * without a program stands for such time right after them, whose length may be
 * what puts the next program out of reach.
 */
function listNextHours(
  programs: readonly PreviewProgram[],
  previewStartsAt: string | undefined,
): { program?: PreviewProgram; unlistedFrom?: string | undefined }[] {
  const until = Date.parse(programs[0]?.startsAt ?? "") + FEW_HOURS_MS;
  const rows = programs.map((program, index) => {
    const freeFrom = programs[index - 1]?.endsAt ?? previewStartsAt;
    const isUnlisted =
      freeFrom !== undefined &&
      Date.parse(freeFrom) < Date.parse(program.startsAt);
    return { program, unlistedFrom: isUnlisted ? freeFrom : undefined };
  });
  const listed = rows.filter(
    ({ program }) => Date.parse(program.startsAt) < until,
  );
  const after = rows[listed.length]?.unlistedFrom;
  return after === undefined ? listed : [...listed, { unlistedFrom: after }];
}
