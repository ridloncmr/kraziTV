/**
 * The owner's values for facts about a file that kraziTV cannot read
 * reliably. Each wins over what the scan found until the owner clears it, on
 * every channel that airs the file.
 */
export interface SourceHints {
  /** Null leaves the scan's field order in charge. */
  interlaced: boolean | null;
  /** The picture's real shape inside baked-in black bars; null keeps the file's. */
  shape: "4:3" | "16:9" | null;
  /** True airs the file in the channel's full fixed frame, ignoring the other hints. */
  playSafe: boolean;
}

/** Several files hinted in one action: a TMDB series' episodes or a collection's members. */
export type SourceHintTarget =
  | { kind: "series"; tmdbId: number }
  | { kind: "collection"; mediaCollectionId: string };

/** The groups one item's hints can also be applied to, with how many files each reaches. */
export interface SourceHintTargets {
  /** Null unless the item is an episode matched to a series. */
  series: { tmdbId: number; name: string; itemCount: number } | null;
  collections: { id: string; name: string; itemCount: number }[];
}
