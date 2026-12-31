import { useImperativeHandle, useState, type Ref } from "react";
import { CheckboxOption } from "../../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import type {
  BreakPoint,
  ItemBreaks,
} from "../../http/contracts/break-scan.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { refusalWords } from "../../http/refusal-words.js";
import {
  actionLabel,
  FILE_CHANGED_NOTE,
  staleRowWords,
} from "../break-finder-words.js";
import { BreakList, type BreakAction } from "./break-list/break-list.js";
import { BreakTimeDialog } from "./questions/break-time-dialog.js";
import {
  ADD_AT_TIME,
  ADD_HERE,
  BREAK_ACTIONS,
  CROWDING_NOTE,
  heldUpWords,
  KEEP_WHOLE_HINT,
  KEEP_WHOLE_LABEL,
  LOOKING,
  NO_LENGTH,
  noBreaksWords,
  notEditedWords,
  possibleLabel,
  requestWords,
  resultWords,
  UNDO_LABEL,
} from "./breaks-dialog-words.js";
import { BreakPreview } from "./preview/break-preview.js";
import { useBreakPreview } from "./preview/use-break-preview.js";
import { BreakTimeline } from "./timeline/break-timeline.js";
import { UndoChangesDialog } from "./questions/undo-changes-dialog.js";
import { useFocusKept } from "./use-focus-kept.js";
import { useItemBreaks, type FailedRequest } from "./use-item-breaks.js";

/** What the dialog around a file asks of it. */
export type OpenFile = Pick<ReturnType<typeof useItemBreaks>, "finish">;

/**
 * Everything the Breaks… dialog shows of one file. It is made anew for the next
 * one, so no place, message, or open question carries over.
 */
export function FileBreaks({
  ref,
  item,
  visible,
  isLeaving,
}: {
  ref: Ref<OpenFile>;
  item: MediaItem;
  visible: boolean;
  /** Takes nothing more from the owner, who is only waiting to leave. */
  isLeaving: boolean;
}) {
  const file = useItemBreaks(item, visible);
  const { breaks, edit, failures, finish } = file;
  useImperativeHandle(ref, () => ({ finish }));
  useFocusKept();
  // What was asked for matters more than a read, which is tried again anyway.
  const readError = failures.length > 0 ? undefined : file.readError;
  const stale = staleRowWords(readError, item.title);
  return (
    <div className="breaks-dialog" inert={isLeaving}>
      <p>
        {item.title}
        <small className="secondary path-cell">{item.path}</small>
      </p>
      {breaks && (
        <CheckState
          breaks={breaks}
          isLooking={file.isLooking}
          onCheck={file.check}
        />
      )}
      <RequestFeedback
        loading={file.isLoading || file.isEditing}
        error={stale ? undefined : readError}
        message={stale ?? file.message}
      />
      {failures.map((failure, index) => (
        <Failure key={index} failure={failure} title={item.title} />
      ))}
      {breaks &&
        // The listed item's own length may be of a file replaced since.
        (breaks.durationMs ? (
          <BreakEditor
            item={item}
            durationMs={breaks.durationMs}
            breaks={breaks}
            busy={file.isEditing}
            onEdit={edit}
            onFollow={file.follow}
          />
        ) : (
          <p>{NO_LENGTH}</p>
        ))}
    </div>
  );
}

/**
 * Says what was not done and why. An edit is named, since others may have been
 * stored after it. A server without the file any more, or that could not read
 * it, is no fault of the request.
 */
function Failure({
  failure: { edit, error },
  title,
}: {
  failure: FailedRequest;
  title: string;
}) {
  const stale = staleRowWords(error, title);
  if (edit === undefined)
    return (
      <RequestFeedback error={stale ? undefined : error} message={stale} />
    );
  const why = stale ?? refusalWords(error) ?? error.message;
  return (
    <RequestFeedback error={new Error(`${notEditedWords(edit)} ${why}`)} />
  );
}

/**
 * Says whether a file was checked and how that went, and offers another check.
 * A file merely in line still gets the button, since a pause holds it up but not
 * one asked for by itself, and so does one held up by its drive or by FFmpeg,
 * since asking again tries it at once. A file replaced since the last media scan
 * gets none, nor does a waiting one that scan did not find: only another media
 * scan helps those.
 */
function CheckState({
  breaks,
  isLooking,
  onCheck,
}: {
  breaks: ItemBreaks;
  isLooking: boolean;
  onCheck: () => void;
}) {
  const heldUp = isLooking ? undefined : heldUpWords(breaks);
  const needsMediaScan =
    breaks.failureKind === "file_changed" ||
    (breaks.request === "waiting" && !breaks.isAvailable);
  const progress = heldUp?.detail ?? requestWords(breaks.request, isLooking);
  return (
    <div className="break-check">
      <div role="status">
        {isLooking && <strong>{LOOKING}</strong>}
        {heldUp && <strong>{heldUp.title}</strong>}
        {progress !== undefined && <p>{progress}</p>}
        {!isLooking && <p>{resultWords(breaks)}</p>}
        {breaks.isFileChanged && (
          <p className="warning-label">{FILE_CHANGED_NOTE}</p>
        )}
      </div>
      {!needsMediaScan && (
        <button disabled={isLooking} onClick={onCheck}>
          {actionLabel(breaks.isChecked ? "again" : "now")}
        </button>
      )}
    </div>
  );
}

/** The preview, the timeline, and the list of one file's breaks, and what changes them. */
function BreakEditor({
  item,
  durationMs,
  breaks,
  busy,
  onEdit,
  onFollow,
}: {
  item: MediaItem;
  durationMs: number;
  breaks: ItemBreaks;
  busy: boolean;
  onEdit: ReturnType<typeof useItemBreaks>["edit"];
  onFollow: ReturnType<typeof useItemBreaks>["follow"];
}) {
  const preview = useBreakPreview(item, durationMs);
  const [showsPossible, setShowsPossible] = useState(false);
  const [asking, setAsking] = useState<
    | { kind: "undo" }
    | { kind: "add"; atMs: number }
    | { kind: "retime"; where: () => number }
  >();
  const possibleCount = breaks.breakPoints.filter(
    ({ trust }) => trust === "possible",
  ).length;
  const points = showsPossible
    ? breaks.breakPoints
    : breaks.breakPoints.filter(({ trust }) => trust === "trusted");
  const closeQuestion = () => setAsking(undefined);

  /** Adds a break at an instant. */
  const add = (instantMs: number) =>
    void onEdit(() => ({ kind: "add", instantMs }));
  /** Moves a break from where it is by then; one there already needs no edit. */
  const move = (where: () => number, toMs: number) =>
    onEdit(() => {
      const fromMs = where();
      return fromMs === toMs ? undefined : { kind: "move", fromMs, toMs };
    });
  /** Does what a row's button says, to its break wherever that is on its way to. */
  function act(action: BreakAction, { instantMs }: BreakPoint) {
    const where = onFollow(instantMs);
    switch (action) {
      case "play":
        return preview.playAcross(instantMs);
      case "retime":
        return setAsking({ kind: "retime", where });
      case "remove":
        return void onEdit(() => ({ kind: "remove", instantMs: where() }));
      case "accept":
        return void onEdit(() => ({ kind: "add", instantMs: where() }));
    }
  }

  return (
    <>
      <div className="break-editor">
        <BreakPreview itemId={item.id} preview={preview} />
        <div className="break-changes">
          <div className="row-actions">
            <button
              disabled={breaks.noBreaks}
              onClick={() => add(preview.now())}
            >
              {ADD_HERE}
            </button>
            <button
              disabled={breaks.noBreaks}
              onClick={() => setAsking({ kind: "add", atMs: preview.now() })}
            >
              {ADD_AT_TIME}
            </button>
            <button
              disabled={!breaks.isEdited}
              onClick={() => setAsking({ kind: "undo" })}
            >
              {UNDO_LABEL}
            </button>
          </div>
          <small className="secondary">{CROWDING_NOTE}</small>
          <CheckboxOption
            label={KEEP_WHOLE_LABEL}
            description={KEEP_WHOLE_HINT}
            checked={breaks.noBreaks}
            onChange={(keepWhole) =>
              void onEdit(() => ({ kind: "keep_whole", keepWhole }))
            }
          />
        </div>
      </div>
      <BreakTimeline
        durationMs={durationMs}
        points={points}
        positionMs={preview.positionMs}
        busy={busy}
        onSeek={preview.seek}
        onMove={(fromMs, toMs) => move(onFollow(fromMs), toMs)}
      />
      {possibleCount > 0 && (
        <label className="choice">
          <input
            type="checkbox"
            checked={showsPossible}
            onChange={(event) => setShowsPossible(event.target.checked)}
          />
          {possibleLabel(possibleCount)}
        </label>
      )}
      <BreakList
        item={item}
        durationMs={durationMs}
        points={points}
        emptyWords={noBreaksWords(breaks, possibleCount)}
        onShow={({ instantMs }) => preview.seek(instantMs)}
        onAct={act}
      />
      {asking?.kind === "undo" && (
        <UndoChangesDialog
          onUndo={() => void onEdit(() => ({ kind: "undo_all" }))}
          onClose={closeQuestion}
        />
      )}
      {asking?.kind === "add" && (
        <BreakTimeDialog
          title="Add a break"
          initialMs={asking.atMs}
          durationMs={durationMs}
          onTime={add}
          onClose={closeQuestion}
        />
      )}
      {asking?.kind === "retime" && (
        <BreakTimeDialog
          title={BREAK_ACTIONS.retime.replace("…", "")}
          initialMs={asking.where()}
          durationMs={durationMs}
          onTime={(toMs, isTyped) => {
            if (isTyped) void move(asking.where, toMs);
          }}
          onClose={closeQuestion}
        />
      )}
    </>
  );
}
