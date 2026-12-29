import { useLayoutEffect } from "react";

/**
 * Keeps the focus in a dialog when what has it is switched off, as **Next file**
 * is on the last file, or a whole file's breaks are while it is being left. The
 * browser would drop it to the page, where Escape no longer reaches the dialog.
 * Used by what renders the button.
 */
export function useFocusKept() {
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused?.matches(":disabled, [role=dialog] [inert] *"))
      focused
        .closest<HTMLElement>("[role=dialog]")
        ?.focus({ preventScroll: true });
  });
}
