import type { RefObject } from "react";
import { displayDuration } from "../../../controls/formatting/display-duration.js";
import { MixedCheckbox } from "../../../controls/mixed-checkbox/mixed-checkbox.js";
import { useRangeToggle } from "../../../controls/selection/use-range-toggle.js";
import type {
  Bumper,
  BumperDirection,
} from "../../../http/contracts/channel-buckets.js";
import { fileNote } from "../../../media-availability/availability-label.js";
import { BUMPER_DIRECTIONS, bumperDirectionWords } from "../breaks-words.js";

/** One page of bumpers, each with a tick, its length, and the way it faces. */
export function BumperTable({
  bumpers,
  tickedIds,
  locked,
  list,
  onTick,
  onDirection,
}: {
  bumpers: readonly Bumper[];
  tickedIds: readonly string[];
  /** Whether the rows can only be read, as during a save. */
  locked: boolean;
  list: RefObject<HTMLDivElement | null>;
  onTick: (ids: string[], on: boolean) => void;
  /** Called with the field that was changed, which a save switches off. */
  onDirection: (
    id: string,
    direction: BumperDirection,
    field: HTMLElement,
  ) => void;
}) {
  const ids = bumpers.map(({ id }) => id);
  const isTicked = (id: string) => tickedIds.includes(id);
  const range = useRangeToggle(ids, isTicked, (changed, on) => {
    // Disabled boxes stop their own clicks, but not a click on a row.
    if (!locked) onTick(changed, on);
  });
  const allTicked = tickedIds.length === ids.length;
  return (
    <div ref={list} className="table-scroll" aria-busy={locked}>
      <table aria-label="Bumpers">
        <thead>
          <tr>
            <th className="narrow-column">
              <MixedCheckbox
                aria-label="Select this page"
                count={tickedIds.length}
                total={ids.length}
                disabled={locked}
                onChange={() => onTick(ids, !allTicked)}
              />
            </th>
            <th>Title / file</th>
            <th className="narrow-column">Length</th>
            <th className="narrow-column">Airs when</th>
          </tr>
        </thead>
        <tbody>
          {bumpers.map((bumper) => (
            <tr
              key={bumper.id}
              className={`clickable-row${isTicked(bumper.id) ? " selected-row" : ""}`}
              {...range.row(bumper.id)}
            >
              <td className="narrow-column">
                <input
                  type="checkbox"
                  aria-label={`Select ${bumper.title}`}
                  disabled={locked}
                  checked={isTicked(bumper.id)}
                  onChange={range.checkbox(bumper.id)}
                />
              </td>
              <td className="path-cell">
                {bumper.title}
                <small className="secondary" title={bumper.path}>
                  {fileNote(bumper)}
                </small>
              </td>
              <td className="narrow-column">
                {displayDuration(bumper.durationMs)}
              </td>
              <td className="narrow-column">
                <select
                  aria-label={`When ${bumper.title} airs`}
                  disabled={locked}
                  value={bumper.bumperDirection ?? ""}
                  onChange={({ target }) =>
                    onDirection(
                      bumper.id,
                      BUMPER_DIRECTIONS.find(
                        (direction) => (direction ?? "") === target.value,
                      ) ?? null,
                      target,
                    )
                  }
                >
                  {BUMPER_DIRECTIONS.map((direction) => (
                    <option key={direction} value={direction ?? ""}>
                      {bumperDirectionWords(direction)}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
