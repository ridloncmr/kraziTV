import { useState } from "react";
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

/**
 * Everything the Breaks… dialog shows of one file. It is made anew for the next
 * one, so no place, message, or open question carries over.
 */
export function FileBreaks({
  item,
  visible,
}: {
  item: MediaItem;
  visible: boolean;
}) {
  const file = useItemBreaks(item, visible);
  const { breaks, edit, failures } = file;
  useFocusKept();
  // What was asked for matters more than a read, which is tried again anyway.
  const readError = failures.length > 0 ? undefined : file.readError;
  const stale = staleRowWords(readError, item.title);
  return (
    <div className="breaks-dialog">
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
        (item.durationMs ? (
          <BreakEditor
            item={item}
            durationMs={item.durationMs}
            breaks={breaks}
            busy={file.isEditing}
            onEdit={edit}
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
 * one asked for by itself. A file replaced since the last media scan gets none,
 * because asking cannot help it.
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
  const progress = requestWords(breaks.request, isLooking);
  return (
    <div className="break-check">
      <div role="status">
        {isLooking && <strong>{LOOKING}</strong>}
        {progress !== undefined && <p>{progress}</p>}
        {!isLooking && <p>{resultWords(breaks)}</p>}
        {breaks.isFileChanged && (
          <p className="warning-label">{FILE_CHANGED_NOTE}</p>
        )}
      </div>
      {breaks.failureKind !== "file_changed" && (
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
}: {
  item: MediaItem;
  durationMs: number;
  breaks: ItemBreaks;
  busy: boolean;
  onEdit: ReturnType<typeof useItemBreaks>["edit"];
}) {
  const preview = useBreakPreview(item);
  const [showsPossible, setShowsPossible] = useState(false);
  const [asking, setAsking] = useState<
    { kind: "undo" } | { kind: "add" | "retime"; atMs: number }
  >();
  const possibleCount = breaks.breakPoints.filter(
    ({ trust }) => trust === "possible",
  ).length;
  const points = showsPossible
    ? breaks.breakPoints
    : breaks.breakPoints.filter(({ trust }) => trust === "trusted");
  const closeQuestion = () => setAsking(undefined);

  /** Moves a break; one left where it was is no edit. */
  async function move(fromMs: number, toMs: number) {
    if (toMs !== fromMs) await onEdit({ kind: "move", fromMs, toMs });
  }
  /** Does what a row's button says. */
  function act(action: BreakAction, { instantMs }: BreakPoint) {
    switch (action) {
      case "play":
        return preview.playAcross(instantMs);
      case "retime":
        return setAsking({ kind: "retime", atMs: instantMs });
      case "remove":
        return void onEdit({ kind: "remove", instantMs });
      case "accept":
        return void onEdit({ kind: "add", instantMs });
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
              onClick={() =>
                void onEdit({ kind: "add", instantMs: preview.now() })
              }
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
              void onEdit({ kind: "keep_whole", keepWhole })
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
        onMove={move}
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
          onUndo={() => void onEdit({ kind: "undo_all" })}
          onClose={closeQuestion}
        />
      )}
      {asking?.kind === "add" && (
        <BreakTimeDialog
          title="Add a break"
          initialMs={asking.atMs}
          durationMs={durationMs}
          onTime={(instantMs) => void onEdit({ kind: "add", instantMs })}
          onClose={closeQuestion}
        />
      )}
      {asking?.kind === "retime" && (
        <BreakTimeDialog
          title={BREAK_ACTIONS.retime.replace("…", "")}
          initialMs={asking.atMs}
          durationMs={durationMs}
          onTime={(toMs) => void move(asking.atMs, toMs)}
          onClose={closeQuestion}
        />
      )}
    </>
  );
}
