import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { BreakPoint } from "../../../http/contracts/break-scan.js";
import { breakTime } from "../break-time.js";
import {
  breakName,
  POSITION_LABEL,
  TIMELINE_LABEL,
} from "../breaks-dialog-words.js";

/** A press that moves less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** How far each key moves a break. */
const KEY_STEPS_MS: Partial<Record<string, number>> = {
  ArrowLeft: -1_000,
  ArrowDown: -1_000,
  ArrowRight: 1_000,
  ArrowUp: 1_000,
  PageDown: -10_000,
  PageUp: 10_000,
};
/** Keys pressed closer together than this make one move. */
const KEY_REST_MS = 600;

/** A break on its way to another place. */
interface Move {
  fromMs: number;
  toMs: number;
}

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
  /** While an edit is being stored no break moves, since it may be the one edited. */
  busy: boolean;
  /** Shows the picture at an instant. */
  onSeek: (ms: number) => void;
  /** Stores a move; settles once it was, or could not be. */
  onMove: (fromMs: number, toMs: number) => Promise<void>;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [move, setMove] = useState<Move>();
  const press = useRef<{ x: number; fromMs: number }>(undefined);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A moved break is another element, so the focus is handed on to it.
  const focusNext = useRef<number>(undefined);
  const takeFocus = useCallback((element: HTMLDivElement | null) => {
    if (!element || Number(element.dataset.instant) !== focusNext.current)
      return;
    focusNext.current = undefined;
    element.focus();
  }, []);
  useEffect(() => () => clearTimeout(rest.current), []);

  /** Where an instant is along the line; a point of a longer, replaced file stays on it. */
  const at = (ms: number) => ({
    left: `${Math.min(100, (ms / durationMs) * 100)}%`,
  });
  /** Shows a break somewhere else, without storing it yet. */
  function show(fromMs: number, toMs: number): Move {
    const next = {
      fromMs,
      toMs: Math.min(durationMs - 1, Math.max(0, Math.round(toMs))),
    };
    setMove(next);
    onSeek(next.toMs);
    return next;
  }
  /** Stores where a break came to rest. */
  async function store({ fromMs, toMs }: Move) {
    clearTimeout(rest.current);
    if (toMs !== fromMs) {
      const hasFocus = track.current?.contains(document.activeElement);
      focusNext.current = hasFocus ? toMs : undefined;
      await onMove(fromMs, toMs);
    }
    setMove(undefined);
  }
  /** Moves the focused break by a key, and stores it once the keys rest. */
  function moveByKey(
    event: KeyboardEvent<HTMLDivElement>,
    { instantMs }: BreakPoint,
  ) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!busy && move) void store(move);
      else onSeek(instantMs);
      return;
    }
    const step = KEY_STEPS_MS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    if (busy) return;
    const next = show(instantMs, (move?.toMs ?? instantMs) + step);
    clearTimeout(rest.current);
    rest.current = setTimeout(() => void store(next), KEY_REST_MS);
  }
  /** Follows the pointer once it has gone far enough to mean a drag. */
  function drag({ clientX }: PointerEvent<HTMLDivElement>) {
    const width = track.current?.getBoundingClientRect().width;
    if (!press.current || !width) return;
    const { x, fromMs } = press.current;
    if (!move && Math.abs(clientX - x) < DRAG_THRESHOLD_PX) return;
    show(fromMs, fromMs + ((clientX - x) / width) * durationMs);
  }

  return (
    <div className="break-timeline" role="group" aria-label={TIMELINE_LABEL}>
      <div ref={track} className="break-track">
        <span className="break-playhead" style={at(positionMs)} />
        {points.map((point) => {
          const { instantMs, trust } = point;
          const shownMs = move?.fromMs === instantMs ? move.toMs : instantMs;
          return (
            <div
              key={instantMs}
              ref={takeFocus}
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
              onKeyDown={(event) => moveByKey(event, point)}
              onBlur={() => {
                // Keys that have not rested yet; a drag ends by its pointer.
                if (move && !press.current && !busy) void store(move);
              }}
              onPointerDown={(event) => {
                if (busy || event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                press.current = { x: event.clientX, fromMs: instantMs };
              }}
              onPointerMove={drag}
              onPointerUp={() => {
                if (!press.current) return;
                press.current = undefined;
                if (move) void store(move);
                else onSeek(instantMs);
              }}
              onPointerCancel={() => {
                press.current = undefined;
                setMove(undefined);
              }}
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
