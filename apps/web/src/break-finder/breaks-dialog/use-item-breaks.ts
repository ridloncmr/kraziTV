import { useRef, useState } from "react";
import { resourcePath } from "../../http/api-client.js";
import type { BreakEdit, ItemBreaks } from "../../http/contracts/break-scan.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { editedWords } from "./breaks-dialog-words.js";

/**
 * One file's breaks, read every second while visible since a check may be under
 * way, with the edits and the check the owner asks for. Both are the server's
 * once sent, so closing the dialog takes neither back.
 */
export function useItemBreaks({ id }: MediaItem, visible: boolean) {
  const path = `${resourcePath("media-items", id)}/breaks`;
  const read = useResource<ItemBreaks>(path, visible, 1_000);
  const change = useMutation({ outlivesClose: true });
  const check = useMutation({ outlivesClose: true });
  // An edit's answer stands in for the read it replaces, until the next one.
  const [answer, setAnswer] = useState<{
    over: ItemBreaks | undefined;
    breaks: ItemBreaks;
  }>();
  const [message, setMessage] = useState<string>();
  const [asked, setAsked] = useState<{ over: ItemBreaks | undefined }>();
  const latest = useRef(read.data);
  latest.current = read.data;
  const queue = useRef(Promise.resolve());

  /**
   * Stores one edit after those before it, so a button pressed while a dragged
   * break is still being stored is not lost. Settles once it is done.
   */
  function edit(body: BreakEdit): Promise<void> {
    queue.current = queue.current.then(() => {
      setMessage(undefined);
      return change.run<ItemBreaks>(`${path}/edits`, "POST", body, (breaks) => {
        setAnswer({ over: latest.current, breaks });
        setMessage(editedWords(body));
        // Also ends a read begun before the edit, which would undo it on screen.
        read.refresh();
      });
    });
    return queue.current;
  }

  const breaks =
    answer && answer.over === read.data ? answer.breaks : read.data;
  return {
    breaks,
    edit,
    /** Has the server look through this one file, even while the rest are paused. */
    check: () => {
      setMessage(undefined);
      void check.run(`${path}/check`, "POST", undefined, () => {
        setAsked({ over: latest.current });
        read.refresh();
      });
    },
    /**
     * Whether a check asked for here, or any under way, is not over yet. Until
     * the first read after asking, the old one cannot say so.
     */
    isLooking:
      breaks?.request === "checking" ||
      check.pending ||
      (asked !== undefined &&
        (breaks?.request === "waiting" || asked.over === read.data)),
    isLoading: read.loading && breaks === undefined && !read.error,
    isEditing: change.pending,
    message,
    error: change.error ?? check.error ?? read.error,
  };
}
