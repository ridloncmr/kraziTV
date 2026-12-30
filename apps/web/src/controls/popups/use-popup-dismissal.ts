import { useEffect, type RefObject } from "react";

/**
 * Closes an open popup the way XP menus close: a pointer press outside
 * `area` dismisses it without stealing the pressed target's focus, focus
 * leaving `area` dismisses it and stays where it went, and Escape dismisses
 * it and returns keyboard users to `trigger`.
 */
export function usePopupDismissal(
  open: boolean,
  area: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLElement | null>,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;
    let pressedInside = false;
    /** A press anywhere outside the popup and its trigger closes it. */
    const outside = (event: PointerEvent) => {
      pressedInside = area.current?.contains(event.target as Node) ?? false;
      if (!pressedInside) close();
    };
    /**
     * A popup the keyboard has left would cover whatever comes forward next.
     * Only focus coming from the popup counts, since a list behind it may move
     * its own focus when a row leaves.
     * A press inside is exempt: on a disabled entry, or on any button in
     * Safari, it gives focus to something around the popup, and closing then
     * would lose the click.
     */
    const left = (event: FocusEvent) => {
      const from = area.current?.contains(event.relatedTarget as Node | null);
      const to = area.current?.contains(event.target as Node);
      if (from && !to && !pressedInside) close();
    };
    /** Escape closes it and puts focus back where the popup opened from. */
    const escape = (event: KeyboardEvent) => {
      pressedInside = false;
      if (event.key !== "Escape") return;
      close();
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", left);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", left);
      document.removeEventListener("keydown", escape);
    };
  }, [open, area, trigger, close]);
}
