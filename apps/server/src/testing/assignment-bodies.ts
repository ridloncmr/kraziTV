// Programming assignment members and request bodies for tests only; production code must never import this module.
import type { PlaybackMode } from "@krazitv/krazi-brain";

import type { MemberSource } from "../programming-assignments/contracts.js";

/** One media item as a member of a show or a bucket. */
export function itemSource(mediaItemId: string): MemberSource {
  return { kind: "media_item", mediaItemId };
}

/** One collection as a member of a show or a bucket. */
export function collectionSource(mediaCollectionId: string): MemberSource {
  return { kind: "collection", mediaCollectionId };
}

/** The body that assigns one collection in a mode, three programs a turn, as the editor saves it. */
export function collectionAssignment(
  mediaCollectionId: string,
  playbackMode: PlaybackMode = "chronological",
) {
  return {
    name: null as string | null,
    participation: "default" as const,
    playbackMode,
    ordinaryStretch: { kind: "programs", count: 3 },
    marathonStretch: null,
    members: [collectionSource(mediaCollectionId)],
  };
}

/** The body that assigns one media item, which airs once each turn. */
export function itemAssignment(mediaItemId: string) {
  return {
    name: null as string | null,
    participation: "default" as const,
    playbackMode: null,
    ordinaryStretch: { kind: "programs", count: 1 },
    marathonStretch: null,
    members: [itemSource(mediaItemId)],
  };
}
