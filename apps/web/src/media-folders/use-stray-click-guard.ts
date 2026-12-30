import { useRef, type MouseEvent } from "react";

/**
 * Drops the later clicks of a double-click once other rows have replaced the
 * ones it began on. Opening a folder does that, and the second click would
 * otherwise act on whatever landed under the pointer. `rows` is what the list
 * shows, new whenever it is replaced; the result is the list's
 * `onClickCapture`.
 */
export function useStrayClickGuard(rows: unknown) {
  const pressed = useRef<unknown>(undefined);
  return (event: MouseEvent) => {
    if (event.detail < 2) pressed.current = rows;
    else if (pressed.current !== rows) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
}
