import type { BreakEdit, BreakPoint } from "../http/contracts/break-scan.js";
import { breakPoint, itemBreaks } from "./break-scan-fixtures.js";
import type { BrowserApi } from "./browser-api.js";

/** How a break server is slow or fails, asked anew for each request. */
interface ServerManner {
  /** How long an edit takes to be stored, or refused. */
  editMs: () => number;
  /** How long the answer to an edit already stored is on its way. */
  editAnswerMs?: () => number;
  /** How long what was read is on its way, so it can be old when it arrives. */
  readMs?: () => number;
  /** Whether an edit is refused, as the server does while it is busy. */
  refuses: () => boolean;
}

/** Lets fake time pass, or none at all, so a prompt answer stays prompt. */
const wait = async (ms: number) => {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
};

/**
 * Keeps one file's breaks behind `api`, as the server does without the breaks
 * near an edited one giving way: that is the server's own rule, tested there.
 */
export function serveBreaks(
  api: BrowserApi,
  path: string,
  start: readonly BreakPoint[],
  { editMs, editAnswerMs = () => 0, readMs = () => 0, refuses }: ServerManner,
) {
  let kept = start;
  /** Whether each edit so far was stored, in the order they were answered. */
  const outcomes: boolean[] = [];
  const answer = () => api.response(itemBreaks({ breakPoints: [...kept] }));
  api.handle(path, async () => {
    const response = answer();
    await wait(readMs());
    return response;
  });
  api.handle(
    `${path}/edits`,
    async ({ body }) => {
      await wait(editMs());
      if (refuses()) {
        await wait(editAnswerMs());
        outcomes.push(false);
        return api.response(
          { error: { code: "schedule_busy", message: "busy" } },
          503,
        );
      }
      kept = applyEdit(kept, body as BreakEdit);
      const response = answer();
      await wait(editAnswerMs());
      outcomes.push(true);
      return response;
    },
    "POST",
  );
  return {
    outcomes,
    /** Where the breaks are now, in file order. */
    kept: () => kept.map(({ instantMs }) => instantMs),
    /** Has a check, or another browser, leave these breaks. */
    keep(points: readonly BreakPoint[]) {
      kept = points;
    },
    /** Has a check, or another browser, take one break away. */
    drop(gone: number) {
      kept = kept.filter(({ instantMs }) => instantMs !== gone);
    },
  };
}

/** The breaks once one was added, moved, or removed. */
function applyEdit(
  kept: readonly BreakPoint[],
  edit: BreakEdit,
): readonly BreakPoint[] {
  if (edit.kind === "keep_whole" || edit.kind === "undo_all")
    throw new Error("Not kept here");
  const [fromMs, toMs] =
    edit.kind === "move"
      ? [edit.fromMs, edit.toMs]
      : [edit.instantMs, edit.kind === "add" ? edit.instantMs : undefined];
  const others = kept.filter(
    ({ instantMs }) => instantMs !== fromMs && instantMs !== toMs,
  );
  return toMs === undefined
    ? others
    : [...others, breakPoint(toMs, { origin: "owner" })].sort(
        (a, b) => a.instantMs - b.instantMs,
      );
}
