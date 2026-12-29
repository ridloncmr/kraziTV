import type { BreakPoint } from "../../../http/contracts/break-scan.js";
import { breakTime } from "../break-time.js";
import {
  breakName,
  POSITION_LABEL,
  TIMELINE_LABEL,
} from "../breaks-dialog-words.js";
import { useBreakMove } from "./use-break-move.js";

/** How far each key moves a break. */
const KEY_STEPS_MS: Partial<Record<string, number>> = {
  ArrowLeft: -1_000,
  ArrowDown: -1_000,
  ArrowRight: 1_000,
  ArrowUp: 1_000,
  PageDown: -10_000,
  PageUp: 10_000,
};

/**
 * The whole file as a line with its breaks on it. A break is dragged, or moved
 * with the arrow keys once it has the focus; clicking one shows it. Under the
 * line, a slider moves the preview. A move is sent once, where the break comes
 * to rest, since each one the server gets is an edit it keeps.
 */
export function BreakTimeline({
  durationMs,
  points,
  positionMs,
  busy,
  onSeek,
  onMove,
}: {
  durationMs: number;
  points: readonly BreakPoint[];
  positionMs: number;
  /** While an edit is being stored no move begins, since it may be of that break. */
  busy: boolean;
  /** Shows the picture at an instant. */
  onSeek: (ms: number) => void;
  /** Stores a move; settles once it was, or could not be. */
  onMove: (fromMs: number, toMs: number) => Promise<void>;
}) {
  const move = useBreakMove({
    durationMs,
    points,
    busy,
    onShow: onSeek,
    onMove,
  });

  /** Where an instant is along the line; a point of a longer, replaced file stays on it. */
  const at = (ms: number) => ({
    left: `${Math.min(100, (ms / durationMs) * 100)}%`,
  });

  return (
    <div className="break-timeline" role="group" aria-label={TIMELINE_LABEL}>
      <div ref={move.track} className="break-track">
        <span className="break-playhead" style={at(positionMs)} />
        {points.map((point) => {
          const { instantMs, trust } = point;
          const shownMs = move.shownAt(instantMs);
          return (
            <div
              key={instantMs}
              ref={move.marker}
              data-instant={instantMs}
              className={`break-marker ${trust}`}
              style={at(shownMs)}
              role="slider"
              tabIndex={0}
              aria-label={breakName(point)}
              aria-valuemin={0}
              aria-valuemax={durationMs}
              aria-valuenow={shownMs}
              aria-valuetext={breakTime(shownMs)}
              title={breakName({ ...point, instantMs: shownMs })}
              onKeyDown={(event) => {
                // The dialog closes on Escape, once what the keys did is stored.
                if (event.key === "Escape") move.finishKeys(instantMs);
                const isPress = event.key === "Enter" || event.key === " ";
                const step = KEY_STEPS_MS[event.key];
                if (!isPress && step === undefined) return;
                event.preventDefault();
                if (step !== undefined) move.step(instantMs, step);
                else if (!move.finishKeys(instantMs)) onSeek(instantMs);
              }}
              onBlur={() => move.finishKeys(instantMs)}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                if (move.grab(instantMs, event.clientX))
                  event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={({ clientX }) => move.drag(instantMs, clientX)}
              onPointerUp={() => move.letGo(instantMs)}
              onPointerCancel={() => move.cutOff(instantMs)}
            />
          );
        })}
      </div>
      <input
        type="range"
        aria-label={POSITION_LABEL}
        aria-valuetext={breakTime(positionMs)}
        min={0}
        max={durationMs - 1}
        step={1_000}
        value={positionMs}
        onChange={(event) => onSeek(Number(event.target.value))}
      />
    </div>
  );
}
