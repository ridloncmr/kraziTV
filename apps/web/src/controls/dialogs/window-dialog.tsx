import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

/**
 * What a window lends its program's dialogs: the layer they render into, a hold
 * that makes the content inert, and whether the window is in front.
 */
interface DialogLayer {
  element: HTMLElement | null;
  hold: () => () => void;
  isFront: () => boolean;
}

/** Absent outside a window frame, where dialogs render in place. */
const WindowDialogLayer = createContext<DialogLayer | null>(null);

/**
 * A hold that keeps `target` inert while any holder remains. It writes the
 * attribute directly so a closing dialog can return focus to its opener in
 * the same commit, before React would re-render.
 */
function inertHold(
  target: RefObject<HTMLElement | null>,
  holds: { current: number },
): DialogLayer["hold"] {
  return () => {
    target.current?.toggleAttribute("inert", ++holds.current > 0);
    return () => target.current?.toggleAttribute("inert", --holds.current > 0);
  };
}

/**
 * Wraps a window's scrolling content with a fixed layer for its dialogs, so a
 * dialog neither scrolls with the content nor leaves the window. While any
 * dialog is open the content is inert; the title bar stays usable.
 */
export function WindowDialogFrame({
  active,
  children,
}: {
  /** Whether the window is in front, where a closing dialog may give focus back. */
  active: boolean;
  children: ReactNode;
}) {
  const front = useRef(active);
  front.current = active;
  const isFront = useCallback(() => front.current, []);
  const content = useRef<HTMLDivElement>(null);
  const holds = useRef(0);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const layer = useMemo<DialogLayer>(
    () => ({ element, hold: inertHold(content, holds), isFront }),
    [element, isFront],
  );
  return (
    <div className="window-body">
      <div ref={content} className="window-content">
        <WindowDialogLayer.Provider value={layer}>
          {children}
        </WindowDialogLayer.Provider>
      </div>
      <div ref={setElement} className="window-dialog-layer" />
    </div>
  );
}

/**
 * A dialog owned by the program window it opens in. It covers only that
 * window's content, leaving other windows and the taskbar usable, so it is
 * not marked aria-modal. Escape closes it, and focus returns to its opener, or
 * to the nearest area around it that takes focus once the opener is disabled
 * or gone.
 * Once the owner moved to another window, as during a slow write, focus is not
 * taken back, even from a click that left it on nothing: that would bring this
 * window forward.
 * A busy dialog cannot close, because unmounting would abandon a request the
 * server may still commit. A dialog opened from inside another stacks over
 * it in the same layer and makes it inert until it closes.
 */
export function WindowDialog({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const layer = useContext(WindowDialogLayer);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const holds = useRef(0);
  // Dialogs opened from this one share its window's layer but hold this panel.
  const nested = useMemo<DialogLayer | null>(
    () => layer && { ...layer, hold: inertHold(panel, holds) },
    [layer],
  );
  // Declared before the focus effect so its release runs first on close and
  // the opener is focusable again when focus returns to it.
  useEffect(() => layer?.hold(), [layer]);
  const isFront = layer?.isFront;
  useEffect(() => {
    const opener = document.activeElement;
    // Found now, since an opener that is gone by then is no longer in it.
    const around = opener?.parentElement?.closest<HTMLElement>("[tabindex]");
    // Only a field takes initial focus; a confirmation focuses the panel so a
    // stray Enter never presses its destructive button.
    const first = panel.current?.querySelector<HTMLElement>(
      ".window-dialog-body :is(input, select, textarea):not(:disabled)",
    );
    (first ?? panel.current)?.focus();
    return () => {
      // Focus that was in the dialog fell to the body when the dialog left.
      if (document.activeElement !== document.body) return;
      if (isFront?.() === false) return;
      if (!(opener instanceof HTMLElement)) return;
      // A write can disable its own opener, as a used-up selection does, and a
      // list can take it away.
      const isUsable = opener.isConnected && !opener.matches(":disabled");
      (isUsable ? opener : around)?.focus();
    };
  }, [isFront]);
  const dialog = (
    <div
      ref={panel}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="window-dialog"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        // One long press closes one dialog, once, not each it uncovers.
        if (!busy && !event.repeat) onClose();
      }}
    >
      <div className="window-dialog-title">
        <span id={titleId}>{title}</span>
        <button
          type="button"
          aria-label={`Close ${title}`}
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {/* Program control styles are scoped to program pages, and the layer sits outside the page. */}
      <div className="window-dialog-body program-page">
        <WindowDialogLayer.Provider value={nested}>
          {children}
        </WindowDialogLayer.Provider>
      </div>
    </div>
  );
  if (!layer) return dialog;
  return layer.element && createPortal(dialog, layer.element);
}
