import { useRef, useState } from "react";
import {
  askedSelectionWords,
  askingError,
  STILL_ASKING,
} from "../../break-finder/find-breaks/find-breaks-words.js";
import { withIds } from "../../controls/selection/id-selection.js";
import { useMutation } from "../../http/resources/use-resource.js";

/**
 * Asks for the chosen files to be checked for breaks, with no question first:
 * picking them one by one already says which. Files the server took leave the
 * selection, since they are often off screen by then and the next press would
 * have them decoded again; a refusal keeps it. How the request ended is always
 * said, and goes once the selection changes after that.
 */
export function useFindBreaks(
  chosen: ReadonlySet<string>,
  onChosen: (chosen: ReadonlySet<string>) => void,
) {
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const mutation = useMutation({ outlivesClose: true });
  const [pressedAgain, setPressedAgain] = useState(false);
  const [ended, setEnded] = useState<{
    /** The selection the request left behind; any other one retires this. */
    chosen: ReadonlySet<string>;
    message?: string;
    error?: Error;
  }>();
  // The owner can change the selection while a request is under way.
  const latest = useRef(chosen);
  latest.current = chosen;
  const button = useRef<HTMLButtonElement>(null);

  /** Takes the files asked for out of the selection, keeping any chosen since. */
  function takeOut(asked: ReadonlySet<string>): ReadonlySet<string> {
    const left = withIds(latest.current, [...asked], false);
    // An empty selection turns the button off, which would drop its focus to
    // the page, so the group around it takes the focus first.
    if (left.size === 0 && document.activeElement === button.current)
      button.current?.parentElement?.focus({ preventScroll: true });
    onChosen(left);
    return left;
  }

  /** Asks for exactly the chosen files, checked before or not. */
  async function ask() {
    // Never disabled while it is sent, which would drop keyboard focus.
    if (mutation.pending) return setPressedAgain(true);
    setPressedAgain(false);
    setEnded(undefined);
    const error = await mutation.run<{ fileCount: number }>(
      "/break-scan/requests",
      "POST",
      { kind: "items", mediaItemIds: [...chosen] },
      ({ fileCount }) =>
        setEnded({
          chosen: takeOut(chosen),
          message: askedSelectionWords(chosen.size, fileCount),
        }),
    );
    if (error) setEnded({ chosen: latest.current, error: askingError(error) });
  }
  const shown = ended?.chosen === chosen ? ended : undefined;
  return {
    /** For the button that asks, whose parent takes focus when it turns off. */
    button,
    ask: () => void ask(),
    pending: mutation.pending,
    error: shown?.error,
    message: mutation.pending && pressedAgain ? STILL_ASKING : shown?.message,
  };
}
