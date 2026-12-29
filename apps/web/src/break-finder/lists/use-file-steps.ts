import { useCallback, useState } from "react";
import type {
  BreakFileList,
  BreakFilePage,
} from "../../http/contracts/break-scan.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { useMutation } from "../../http/resources/use-resource.js";
import {
  filesPath,
  PAGE_SIZE,
  type FileListView,
  type ReadPage,
} from "./use-break-file-page.js";

/** The part of a list the owner has stepped through, and which file is open. */
interface Stretch {
  files: MediaItem[];
  index: number;
  /** What the list was narrowed by. */
  view: FileListView;
  /** Where in the whole list the first of `files` was. */
  offset: number;
  /** How long the whole list was. */
  total: number;
}

/**
 * Steps through a list one file at a time, over its pages. The files are kept
 * as they were listed: a file leaves the list, or moves to its top, once its
 * breaks were changed or it was checked again, and the owner's place in it must
 * not go with it. What the page was asked for by is kept too, since the list may
 * be on its way to another page or search when a row is opened.
 */
export function useFileSteps(list: BreakFileList) {
  const [stretch, setStretch] = useState<Stretch>();
  const more = useMutation();

  /** Opens one row of the shown page. */
  function open({ page, view }: ReadPage, index: number) {
    setStretch({
      files: page.items.map(({ mediaItem }) => mediaItem),
      index,
      view,
      offset: view.offset,
      total: page.total,
    });
  }

  /** Moves to the file before or after, reading more of the list at either end. */
  function step(by: -1 | 1) {
    if (stretch === undefined) return;
    const { files, view, offset } = stretch;
    const index = stretch.index + by;
    if (files[index] !== undefined) {
      setStretch({ ...stretch, index });
      return;
    }
    /** Applies what was read, unless the owner closed the file meanwhile. */
    const moveTo = (next: Stretch) =>
      setStretch((current) => (current === stretch ? next : current));
    // Reads a page of what was seen too, since the list may have moved by some.
    const edge = by > 0 ? offset + files.length : offset;
    const from = Math.max(0, edge - PAGE_SIZE);
    void more.run<BreakFilePage>(
      filesPath(list, { ...view, offset: from }, 2 * PAGE_SIZE),
      "GET",
      undefined,
      ({ items }) => {
        const read = items.map(({ mediaItem }) => mediaItem);
        const seen = new Set(files.map(({ id }) => id));
        const lastSeen = read.findLastIndex(({ id }) => seen.has(id));
        if (by > 0) {
          const next = read.slice(lastSeen + 1);
          moveTo(
            next.length > 0
              ? { ...stretch, files: [...files, ...next], index }
              : { ...stretch, total: edge },
          );
          return;
        }
        const previous = read
          .slice(0, lastSeen === -1 ? offset - from : lastSeen)
          .filter(({ id }) => !seen.has(id));
        moveTo(
          previous.length > 0
            ? {
                ...stretch,
                files: [...previous, ...files],
                index: previous.length - 1,
                offset: Math.max(0, offset - previous.length),
              }
            : { ...stretch, offset: 0 },
        );
      },
    );
  }

  return {
    /** The open file, or undefined while none is. */
    file: stretch?.files[stretch.index],
    open,
    close: useCallback(() => setStretch(undefined), []),
    step,
    hasPrevious:
      stretch !== undefined && (stretch.index > 0 || stretch.offset > 0),
    hasNext:
      stretch !== undefined &&
      (stretch.index < stretch.files.length - 1 ||
        stretch.offset + stretch.files.length < stretch.total),
    error: more.error,
  };
}
