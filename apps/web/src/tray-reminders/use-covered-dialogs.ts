import { useLayoutEffect, type RefObject } from "react";

/**
 * The dialogs open in the front window. A dialog in a window behind has to be
 * brought forward before its buttons matter, and one in a minimized window is
 * not on screen, so neither counts.
 */
export const frontDialogs = () => [
  ...document.querySelectorAll(".app-window.active .window-dialog"),
];

/** Whether two boxes share any area; boxes that only touch do not. */
function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * Reports which of the front window's dialogs `popup` lies over, before the
 * first paint and again whenever that may have changed, for as long as `open`.
 * It watches the page instead of being told, because a program opens, fills
 * and closes its dialogs without the desktop shell knowing. Any change of the
 * page can move or size a dialog; the page's own size, the end of a zoom and
 * a poster that arrives can too, and change no element. `report` must be
 * stable.
 */
export function useCoveredDialogs(
  popup: RefObject<HTMLElement | null>,
  open: boolean,
  report: (covered: Element[]) => void,
) {
  useLayoutEffect(() => {
    if (!open) return;
    /** Compares the boxes as they are laid out now. */
    const measure = () => {
      const box = popup.current?.getBoundingClientRect();
      if (box)
        report(
          frontDialogs().filter((dialog) =>
            overlaps(box, dialog.getBoundingClientRect()),
          ),
        );
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    globalThis.addEventListener("resize", measure);
    document.addEventListener("transitionend", measure);
    // An image's load does not bubble, so it is caught on its way down.
    document.addEventListener("load", measure, true);
    return () => {
      observer.disconnect();
      globalThis.removeEventListener("resize", measure);
      document.removeEventListener("transitionend", measure);
      document.removeEventListener("load", measure, true);
    };
  }, [popup, open, report]);
}
