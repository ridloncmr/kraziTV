import { withIds } from "../../controls/selection/id-selection.js";
import type {
  SuggestionGroup,
  SuggestionGroupRef,
  SuggestionSelection,
} from "../../http/contracts/clip-type-suggestions.js";

/**
 * One group's ticks, kept as the group's own tick and the files that differ
 * from it, so a tick reaches files on pages nobody has opened.
 */
interface GroupTicks {
  ref: SuggestionGroupRef;
  fileCount: number;
  ticked: boolean;
  /** Files whose tick is the opposite of the group's. */
  flipped: ReadonlySet<string>;
}

/** The ticks of every group on a page the owner has opened, by `groupKey`. */
export type SuggestionTicks = ReadonlyMap<string, GroupTicks>;

/** Identifies a group across pages and reloads. */
export function groupKey(group: SuggestionGroupRef): string {
  const { mediaRootId, evidence, folder, startsTicked } = group;
  return JSON.stringify([mediaRootId, evidence, folder, startsTicked]);
}

/**
 * Adds a page's groups, a known one keeping its ticks. A new one starts as the
 * server says, or unticked without `asSuggested`. The page must be of the same
 * list as the ticks, by its fingerprint, or they would name files that left.
 */
export function withPage(
  ticks: SuggestionTicks,
  groups: readonly SuggestionGroup[],
  asSuggested: boolean,
): SuggestionTicks {
  const next = new Map(ticks);
  for (const group of groups) {
    const key = groupKey(group);
    const { mediaRootId, evidence, folder, startsTicked, fileCount } = group;
    if (next.has(key)) continue;
    next.set(key, {
      ref: { mediaRootId, evidence, folder, startsTicked },
      fileCount,
      ticked: asSuggested && startsTicked,
      flipped: new Set(),
    });
  }
  return next;
}

/** Ticks or clears a whole group, its files on other pages included. */
export function withGroup(
  ticks: SuggestionTicks,
  key: string,
  on: boolean,
): SuggestionTicks {
  const group = ticks.get(key);
  if (!group) return ticks;
  return new Map(ticks).set(key, { ...group, ticked: on, flipped: new Set() });
}

/**
 * Ticks or clears single files, in whichever of a page's groups hold them.
 * Ticking every file never ticks the group: only its own tick answers for it.
 */
export function withFiles(
  ticks: SuggestionTicks,
  groups: readonly SuggestionGroup[],
  ids: readonly string[],
  on: boolean,
): SuggestionTicks {
  const wanted = new Set(ids);
  const next = new Map(ticks);
  for (const { files, ...ref } of groups) {
    const key = groupKey(ref);
    const group = next.get(key);
    const inGroup = files
      .map((file) => file.mediaItemId)
      .filter((id) => wanted.has(id));
    if (!group || inGroup.length === 0) continue;
    next.set(key, {
      ...group,
      flipped: withIds(group.flipped, inGroup, on !== group.ticked),
    });
  }
  return next;
}

/** Clears every tick once they were answered, so what the owner left is not sent by the next click. */
export function withNoTicks(ticks: SuggestionTicks): SuggestionTicks {
  return new Map(
    [...ticks].map(([key, group]) => [
      key,
      { ...group, ticked: false, flipped: new Set<string>() },
    ]),
  );
}

/** Whether one file of a group is ticked. */
export function isTicked(
  ticks: SuggestionTicks,
  key: string,
  mediaItemId: string,
): boolean {
  const group = ticks.get(key);
  return group !== undefined && group.ticked !== group.flipped.has(mediaItemId);
}

/** How many of a group's files are ticked, on every page. */
export function groupTickedCount(ticks: SuggestionTicks, key: string): number {
  const group = ticks.get(key);
  if (!group) return 0;
  return group.ticked
    ? group.fileCount - group.flipped.size
    : group.flipped.size;
}

/** How many files an answer would reach now. */
export function tickedCount(ticks: SuggestionTicks): number {
  let count = 0;
  for (const key of ticks.keys()) count += groupTickedCount(ticks, key);
  return count;
}

/**
 * Names the ticked files for the server: a group by its own tick, less the
 * files cleared in it, and any other file one by one.
 */
export function tickedSelections(
  ticks: SuggestionTicks,
): SuggestionSelection[] {
  return [...ticks].flatMap(([key, { ref, ticked, flipped }]) => {
    if (groupTickedCount(ticks, key) === 0) return [];
    if (flipped.size === 0) return [ref];
    const ids = [...flipped];
    return [
      {
        ...ref,
        ...(ticked ? { exceptMediaItemIds: ids } : { mediaItemIds: ids }),
      },
    ];
  });
}
