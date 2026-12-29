import { useCallback, useRef } from "react";

/**
 * Keeps the focus in a list when the row that had it leaves, as one does once
 * its button moved or removed it. React runs a row's cleanup before it takes
 * the row away, so the focus moves to `list` instead of dropping to the page.
 */
export function useRowFocus() {
  const list = useRef<HTMLDivElement>(null);
  const row = useCallback(
    (element: HTMLTableRowElement) => () => {
      if (element.contains(document.activeElement))
        list.current?.focus({ preventScroll: true });
    },
    [],
  );
  return { list, row };
}
