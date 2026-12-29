import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BreakPoint } from "../../../http/contracts/break-scan.js";

/** A press that moves less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 3;
/** Keys pressed closer together than this make one move. */
const KEY_REST_MS = 600;

/** A break on its way to another place. */
interface Move {
  fromMs: number;
  toMs: number;
}

/** The break in the owner's hand, moved by keys or, with a grip, by the pointer. */
interface HeldMove extends Move {
  /** Where the pointer took hold, on the screen and in the file. */
  grip?: { x: number; startMs: number };
}

/**
 * Owns the breaks on their way along the timeline: at most one in the owner's
 * hand, and those sent to be stored. Taking hold of another break sends the one
 * moved by keys first, and a break that leaves the file, as one can when a check
 * ends, leaves the hand too; the server would store a move of it as a new break.
 */
export function useBreakMove({
  durationMs,
  points,
  busy,
  onShow,
  onMove,
}: {
  durationMs: number;
  points: readonly BreakPoint[];
  busy: boolean;
  onShow: (ms: number) => void;
  onMove: (fromMs: number, toMs: number) => Promise<void>;
}) {
  const track = useRef<HTMLDivElement>(null);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A moved break is another element, so the focus is handed on to it.
  const focusNext = useRef<Move>(undefined);
  // Read by events that come before the next render, which shows a copy.
  const moves = useRef<{
    held: HeldMove | undefined;
    sent: readonly Move[];
  }>({ held: undefined, sent: [] });
  const [shown, setShown] = useState(moves.current);

  /** Changes what is on its way, and shows it. */
  function change(changes: Partial<typeof moves.current>) {
    moves.current = { ...moves.current, ...changes };
    setShown(moves.current);
  }
  /** Puts something else, or nothing, in the owner's hand. */
  function hold(held: HeldMove | undefined) {
    clearTimeout(rest.current);
    change({ held });
  }
  /** Moves the held break, kept inside the file, without storing it yet. */
  function carry(held: HeldMove, toMs: number) {
    const inFile = Math.min(durationMs - 1, Math.max(0, Math.round(toMs)));
    hold({ ...held, toMs: inFile });
    onShow(inFile);
  }
  /**
   * Empties the owner's hand and stores where the break is, unless that is where
   * it was. It is shown there until the server answers. A drag that was cut off
   * goes back to where the pointer took hold.
   */
  function putDown(isCutOff = false) {
    const { held, sent } = moves.current;
    if (!held) return;
    hold(undefined);
    const { fromMs } = held;
    const toMs = isCutOff ? (held.grip?.startMs ?? held.toMs) : held.toMs;
    if (toMs === fromMs) return;
    const move = { fromMs, toMs };
    if (track.current?.contains(document.activeElement))
      focusNext.current = move;
    change({ sent: [...sent, move] });
    void onMove(fromMs, toMs).then(() =>
      change({ sent: moves.current.sent.filter((other) => other !== move) }),
    );
  }

  /** The held break when it is this one, moved the way that is asked about. */
  function heldBy(how: "keys" | "pointer", instantMs: number) {
    const { held } = moves.current;
    return held?.fromMs === instantMs &&
      (held.grip !== undefined) === (how === "pointer")
      ? held
      : undefined;
  }
  /**
   * Takes hold of a break, or keeps the hold there is. Gives nothing while the
   * pointer has one, or while an edit is stored, since that may be of this one.
   */
  function take(instantMs: number): HeldMove | undefined {
    const { held, sent } = moves.current;
    if (busy || held?.grip || sent.some(({ fromMs }) => fromMs === instantMs))
      return undefined;
    if (held?.fromMs === instantMs) return held;
    putDown();
    return { fromMs: instantMs, toMs: instantMs };
  }

  useLayoutEffect(() => {
    const { held } = moves.current;
    if (held && !points.some(({ instantMs }) => instantMs === held.fromMs))
      hold(undefined);
  });
  // Runs after a stored break's new element took the focus. A refused move has
  // none, and must not give the focus to a break found there later.
  useEffect(() => {
    if (focusNext.current && !moves.current.sent.includes(focusNext.current))
      focusNext.current = undefined;
  }, [shown]);
  // Closing the whole window takes the timeline away without a blur.
  const leave = useRef(putDown);
  leave.current = putDown;
  useEffect(() => () => leave.current(true), []);

  return {
    track,
    /** Hands the focus on to a moved break, unless the owner took it elsewhere. */
    marker: useCallback((element: HTMLDivElement | null) => {
      if (
        !element ||
        Number(element.dataset.instant) !== focusNext.current?.toMs ||
        document.activeElement !== document.body
      )
        return;
      focusNext.current = undefined;
      element.focus();
    }, []),
    /** Where a break is shown, which is where it is going if it is on its way. */
    shownAt: (instantMs: number): number =>
      [shown.held, ...shown.sent].find((move) => move?.fromMs === instantMs)
        ?.toMs ?? instantMs,
    /** Moves a break by a key, and stores it once the keys rest. */
    step(instantMs: number, byMs: number) {
      const held = take(instantMs);
      if (!held) return;
      carry(held, held.toMs + byMs);
      rest.current = setTimeout(putDown, KEY_REST_MS);
    },
    /** Stores what the keys did to a break without waiting; false when nothing. */
    finishKeys(instantMs: number): boolean {
      if (!heldBy("keys", instantMs)) return false;
      putDown();
      return true;
    },
    /** Takes hold of a break with the pointer; false when it cannot be moved now. */
    grab(instantMs: number, x: number): boolean {
      const held = take(instantMs);
      if (!held) return false;
      hold({ ...held, grip: { x, startMs: held.toMs } });
      return true;
    },
    /** Follows the pointer once it has gone far enough to mean a drag. */
    drag(instantMs: number, x: number) {
      const width = track.current?.getBoundingClientRect().width;
      const held = heldBy("pointer", instantMs);
      if (!held?.grip || !width) return;
      const { x: startX, startMs } = held.grip;
      if (held.toMs === startMs && Math.abs(x - startX) < DRAG_THRESHOLD_PX)
        return;
      carry(held, startMs + ((x - startX) / width) * durationMs);
    },
    /** Lets go of a break; one that is where it was, was only clicked. */
    letGo(instantMs: number) {
      const held = heldBy("pointer", instantMs);
      if (!held) return;
      putDown();
      if (held.toMs === instantMs) onShow(instantMs);
    },
    /** Puts a break back when something else, such as a scroll, took the pointer. */
    cutOff(instantMs: number) {
      if (heldBy("pointer", instantMs)) putDown(true);
    },
  };
}
