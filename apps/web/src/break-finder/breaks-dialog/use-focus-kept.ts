import { useLayoutEffect } from "react";

/**
 * Keeps the focus in a dialog when the button that has it is switched off, as
 * **Next file** is on the last file. The browser would drop it to the page,
 * where Escape no longer reaches the dialog. Used by what renders the button.
 */
export function useFocusKept() {
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLButtonElement && focused.disabled)
      focused
        .closest<HTMLElement>("[role=dialog]")
        ?.focus({ preventScroll: true });
  });
}
