import { useState } from "react";
import { CheckboxOption } from "../../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { resourcePath } from "../../http/api-client.js";
import type {
  MediaItem,
  SourceHints,
  SourceHintTarget,
  SourceHintTargets,
} from "../../http/contracts/media.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import {
  hasHints,
  savedHintsMessage,
  shapeHintLabel,
} from "./source-hint-words.js";

/** What an item with no stored hints starts from. */
const NO_HINTS: SourceHints = {
  interlaced: null,
  shape: null,
  playSafe: false,
};

/** One **Apply to** choice; without a target it is the opened file alone. */
interface ApplyChoice {
  key: string;
  label: string;
  group?: { target: SourceHintTarget; itemCount: number };
}

const THIS_FILE: ApplyChoice = { key: "file", label: "This file" };

/**
 * Sets the owner's hints on one file, every episode of its series, or every
 * file in a collection it belongs to. The controls start at this file's
 * hints, and OK replaces every hint each chosen file had, so choosing a group
 * says so first. Play it safe overrules the other two hints; it disables them
 * but keeps what they say, which is still saved.
 */
export function PlaybackHintsDialog({
  item,
  onSaved,
  onClose,
}: {
  item: MediaItem;
  /** The server committed the hints; `updated` is the item as now shown. */
  onSaved: (updated: MediaItem, message: string) => void;
  onClose: () => void;
}) {
  const path = resourcePath("media-items", item.id);
  const [hints, setHints] = useState(item.sourceHints ?? NO_HINTS);
  const [applyTo, setApplyTo] = useState(THIS_FILE.key);
  const targets = useResource<SourceHintTargets>(`${path}/source-hint-targets`);
  const mutation = useMutation();
  const choices = applyChoices(targets.data);
  // A group gone since it was chosen falls back to the file, as the list shows.
  const chosen = choices.find(({ key }) => key === applyTo) ?? THIS_FILE;

  /** Changes the named hints and keeps the rest. */
  function change(changed: Partial<SourceHints>) {
    setHints((current) => ({ ...current, ...changed }));
  }
  /** Saves to the chosen files: one through its own route, a group in one batch. */
  function save() {
    if (!chosen.group) {
      void mutation.run<MediaItem>(
        `${path}/source-hints`,
        "PUT",
        hints,
        (updated) => onSaved(updated, savedHintsMessage(1, hints)),
      );
      return;
    }
    void mutation.run<{ itemCount: number }>(
      "/media-items/source-hints/batch",
      "POST",
      { hints, target: chosen.group.target },
      // The batch answers only a count. Every group offered holds this file,
      // so it now has what was sent, and nothing when that is all defaults.
      ({ itemCount }) =>
        onSaved(
          { ...item, sourceHints: hasHints(hints) ? hints : null },
          savedHintsMessage(itemCount, hints),
        ),
    );
  }
  return (
    <WindowDialog
      title="Playback hints"
      busy={mutation.pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <p>
          {item.title}
          <small className="secondary path-cell">{item.path}</small>
        </p>
        <fieldset disabled={mutation.pending} className="form-stack">
          <label>
            Interlacing
            <select
              disabled={hints.playSafe}
              value={
                hints.interlaced === null
                  ? ""
                  : hints.interlaced
                    ? "interlaced"
                    : "progressive"
              }
              onChange={({ target: { value } }) =>
                change({
                  interlaced: value === "" ? null : value === "interlaced",
                })
              }
            >
              <option value="">As detected</option>
              <option value="interlaced">Interlaced</option>
              <option value="progressive">Progressive</option>
            </select>
          </label>
          <label>
            Picture shape
            <select
              disabled={hints.playSafe}
              value={hints.shape ?? ""}
              onChange={({ target: { value } }) =>
                change({
                  shape: value === "4:3" || value === "16:9" ? value : null,
                })
              }
            >
              <option value="">As the file says</option>
              <option value="4:3">{shapeHintLabel("4:3")}</option>
              <option value="16:9">{shapeHintLabel("16:9")}</option>
            </select>
          </label>
          <CheckboxOption
            label="Play it safe"
            description="Airs in the channel's full 16:9 frame at 30 fps, with no cropping or deinterlacing, whatever the two hints above say."
            checked={hints.playSafe}
            onChange={(playSafe) => change({ playSafe })}
          />
          <label>
            Apply to
            <select
              value={chosen.key}
              onChange={(event) => setApplyTo(event.target.value)}
            >
              {choices.map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {targets.error && !targets.data && (
            <p role="alert" title={targets.error.message}>
              This file&apos;s series and collections could not be loaded. Close
              this and open it again to choose one.
            </p>
          )}
          {chosen.group && (
            <p role="status" className="inline-notice">
              {replacesNotice(chosen.group.itemCount)}
            </p>
          )}
          <p className="secondary">
            Saved hints apply the next time kraziTV starts playing a file. What
            is on the air now does not change.
          </p>
        </fieldset>
        <RequestFeedback
          loading={mutation.pending || targets.loading}
          error={mutation.error}
        />
        <div className="dialog-actions">
          <button type="submit" disabled={mutation.pending}>
            OK
          </button>
          <button type="button" disabled={mutation.pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}

/** Lists the file, then its series, then each collection; only the file until they load. */
function applyChoices(targets: SourceHintTargets | undefined): ApplyChoice[] {
  if (!targets) return [THIS_FILE];
  const { series, collections } = targets;
  return [
    THIS_FILE,
    ...(series
      ? [
          {
            key: "series",
            label: `Every episode of ${series.name}`,
            group: {
              target: { kind: "series" as const, tmdbId: series.tmdbId },
              itemCount: series.itemCount,
            },
          },
        ]
      : []),
    ...collections.map(({ id, name, itemCount }) => ({
      key: `collection:${id}`,
      label: `Every file in ${name}`,
      group: {
        target: { kind: "collection" as const, mediaCollectionId: id },
        itemCount,
      },
    })),
  ];
}

/** Warns that a group save overwrites, defaults included, before OK does it. */
function replacesNotice(count: number): string {
  const files = count === 1 ? "1 file" : `${displayCount(count)} files`;
  return `OK sets these hints on ${files} and replaces every playback hint they already have. A hint left at its default is cleared.`;
}
