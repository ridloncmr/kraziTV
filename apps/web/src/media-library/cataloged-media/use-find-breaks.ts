import { useState } from "react";
import {
  askedSelectionWords,
  askingError,
} from "../../break-finder/find-breaks/find-breaks-words.js";
import { useMutation } from "../../http/resources/use-resource.js";

/**
 * Asks for the chosen files to be checked for breaks, with no question first:
 * picking them one by one already says which. The selection stays, since
 * nothing about the files changed, and what is said of it goes once it changes.
 */
export function useFindBreaks(chosen: ReadonlySet<string>) {
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const mutation = useMutation({ outlivesClose: true });
  const [asked, setAsked] = useState<{
    chosen: ReadonlySet<string>;
    message?: string;
  }>();
  const isAboutChosen = asked?.chosen === chosen;

  /** Asks for exactly the chosen files, checked before or not. */
  function ask() {
    if (mutation.pending) return;
    setAsked({ chosen });
    void mutation.run<{ fileCount: number }>(
      "/break-scan/requests",
      "POST",
      { kind: "items", mediaItemIds: [...chosen] },
      ({ fileCount }) =>
        setAsked({
          chosen,
          message: askedSelectionWords(chosen.size, fileCount),
        }),
    );
  }
  return {
    ask,
    pending: mutation.pending,
    error: isAboutChosen ? askingError(mutation.error) : undefined,
    message: isAboutChosen ? asked.message : undefined,
  };
}
