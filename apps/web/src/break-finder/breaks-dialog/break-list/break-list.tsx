import { useRowFocus } from "../../../controls/selection/use-row-focus.js";
import type { BreakPoint } from "../../../http/contracts/break-scan.js";
import type { MediaItem } from "../../../http/contracts/media.js";
import { breakTime } from "../break-time.js";
import {
  BREAK_ACTIONS,
  COLUMNS,
  originWords,
  TIMELINE_LABEL,
} from "../breaks-dialog-words.js";
import { BreakFrames } from "./break-frames.js";

/** What a row's button does with its break. */
export type BreakAction = keyof typeof BREAK_ACTIONS;

/** A file's breaks in file order, each with what it looks like and what can be done. */
export function BreakList({
  item,
  durationMs,
  points,
  emptyWords,
  onShow,
  onAct,
}: {
  item: MediaItem;
  durationMs: number;
  points: readonly BreakPoint[];
  /** Says why none is listed. */
  emptyWords: string;
  /** Shows a break in the preview. */
  onShow: (point: BreakPoint) => void;
  onAct: (action: BreakAction, point: BreakPoint) => void;
}) {
  // A break removed or moved here takes its row with it.
  const focus = useRowFocus();
  return (
    <div
      ref={focus.list}
      tabIndex={-1}
      className="break-list"
      role="group"
      aria-label={TIMELINE_LABEL}
    >
      {points.length === 0 ? (
        <p className="empty-state">{emptyWords}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((point) => {
                const time = breakTime(point.instantMs);
                const isPossible = point.trust === "possible";
                const actions: BreakAction[] = isPossible
                  ? ["play", "accept"]
                  : ["play", "retime", "remove"];
                return (
                  <tr key={point.instantMs} ref={focus.row}>
                    <td className="break-time">
                      <button
                        className="text-button"
                        onClick={() => onShow(point)}
                      >
                        {time}
                      </button>
                    </td>
                    <td>
                      {originWords(point.origin)}
                      {isPossible && (
                        <span className="row-badge">Possible</span>
                      )}
                    </td>
                    <td>
                      <BreakFrames
                        itemId={item.id}
                        durationMs={durationMs}
                        point={point}
                      />
                    </td>
                    <td>
                      <div className="row-actions">
                        {actions.map((action) => (
                          <button
                            key={action}
                            aria-label={`${BREAK_ACTIONS[action]}: ${time}`}
                            onClick={() => onAct(action, point)}
                          >
                            {BREAK_ACTIONS[action]}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
