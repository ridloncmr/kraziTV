import { useRef, useState } from "react";
import { resourcePath } from "../../http/api-client.js";
import type { BreakEdit, ItemBreaks } from "../../http/contracts/break-scan.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { BREAK_GONE, editedWords, heldUpWords } from "./breaks-dialog-words.js";

/** Something the owner asked for that was not done: an edit, or else a check. */
export interface FailedRequest {
  edit?: BreakEdit;
  error: Error;
}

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
  const [failures, setFailures] = useState<readonly FailedRequest[]>([]);
  const [editCount, setEditCount] = useState(0);
  const underWay = useRef(0);
  const [asked, setAsked] = useState<{ over: ItemBreaks | undefined }>();
  const latest = useRef(read.data);
  latest.current = read.data;
  const queue = useRef(Promise.resolve());
  const allAsked = useRef<Promise<unknown>>(Promise.resolve());
  const failedCount = useRef(0);
  // Set by an edit's answer too, since the next edit may go before a render.
  const shown = useRef<ItemBreaks>(undefined);
  /** The breaks something is still to be done to, and where each is by now. */
  const followed = useRef<{ atMs: number }[]>([]);

  /**
   * Has the server do one thing. What earlier requests came to goes off the
   * screen only once none is under way, so an edit queued behind a failed one
   * does not hide the failure, and a later success does not stand beside it.
   */
  function ask(send: () => Promise<FailedRequest | undefined>): Promise<void> {
    if (underWay.current === 0) {
      setMessage(undefined);
      setFailures([]);
    }
    underWay.current += 1;
    const done = send().then((failure) => {
      underWay.current -= 1;
      if (!failure) return;
      failedCount.current += 1;
      setFailures((earlier) => [...earlier, failure]);
    });
    allAsked.current = Promise.all([allAsked.current, done]);
    return done;
  }

  /**
   * Waits for what is under way, and tells whether all of it was done; nothing
   * when nothing is. What had failed before is on screen already, so it holds
   * nobody up.
   */
  function finish(): Promise<boolean> | undefined {
    if (underWay.current === 0) return undefined;
    const before = failedCount.current;
    return (async () => {
      while (underWay.current > 0) await allAsked.current;
      return failedCount.current === before;
    })();
  }

  /**
   * Keeps track of one break through the moves stored from here on, so that what
   * the owner does to a break under way reaches it where it went.
   */
  function follow(instantMs: number): () => number {
    const one = { atMs: instantMs };
    followed.current.push(one);
    return () => one.atMs;
  }

  /**
   * Stores one edit after those before it, so a button pressed while a dragged
   * break is still being stored is not lost. It is made only when its turn comes,
   * since those before it may move its break. A break gone by then is not moved,
   * because the server would store that as a new one. Making none sends nothing.
   * Settles once it is done.
   */
  function edit(make: () => BreakEdit | undefined): Promise<void> {
    const before = queue.current;
    // Counted from the press on, not from when its turn comes.
    setEditCount((count) => count + 1);
    queue.current = ask(async () => {
      await before;
      const body = make();
      if (body === undefined) return undefined;
      if (
        body.kind === "move" &&
        !shown.current?.breakPoints.some(
          ({ instantMs }) => instantMs === body.fromMs,
        )
      )
        return { edit: body, error: new Error(BREAK_GONE) };
      const error = await change.run<ItemBreaks>(
        `${path}/edits`,
        "POST",
        body,
        (breaks) => {
          if (body.kind === "move")
            for (const one of followed.current)
              if (one.atMs === body.fromMs) one.atMs = body.toMs;
          shown.current = breaks;
          setAnswer({ over: latest.current, breaks });
          setMessage(editedWords(body));
          // Also ends a read begun before the edit, which would undo it on screen.
          read.refresh();
        },
      );
      return error && { edit: body, error };
    }).then(() => setEditCount((count) => count - 1));
    return queue.current;
  }

  const breaks =
    answer && answer.over === read.data ? answer.breaks : read.data;
  shown.current = breaks;
  return {
    breaks,
    edit,
    follow,
    finish,
    /** Has the server look through this one file, even while the rest are paused. */
    check: () =>
      void ask(async () => {
        const error = await check.run(
          `${path}/check`,
          "POST",
          undefined,
          () => {
            setAsked({ over: latest.current });
            read.refresh();
          },
        );
        return error && { error };
      }),
    /**
     * Whether a check asked for here, or any under way, is not over yet. Until
     * the first read after asking, the old one cannot say so. One held up by its
     * drive or FFmpeg may be asked for once more, which tries it at once.
     */
    isLooking:
      breaks?.request === "checking" ||
      check.pending ||
      (asked !== undefined &&
        ((breaks?.request === "waiting" && !heldUpWords(breaks)) ||
          asked.over === read.data)),
    isLoading: read.loading && breaks === undefined && !read.error,
    isEditing: editCount > 0,
    message,
    failures,
    /** Why the breaks could not be read. */
    readError: read.error,
  };
}
