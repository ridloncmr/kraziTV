import type { Selectable } from "kysely";

import {
  fromNullableSqliteBoolean,
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../database/columns/sqlite-boolean.js";
import type { MediaItemSourceHintsTable } from "../database/schema/media-item-source-hints-table.js";
import type { SourceHints } from "./contracts.js";

/**
 * The hint columns item reads select beside each item. Each comes from a
 * left join, so it is null when the item has no hints.
 */
export const SOURCE_HINT_COLUMNS = [
  "media_item_source_hints.interlaced",
  "media_item_source_hints.shape",
  "media_item_source_hints.play_safe",
] as const;

type SourceHintColumns = Pick<
  Selectable<MediaItemSourceHintsTable>,
  "interlaced" | "shape" | "play_safe"
>;

/** One item's `SOURCE_HINT_COLUMNS` as selected. */
export type JoinedSourceHints = Omit<SourceHintColumns, "play_safe"> & {
  play_safe: number | null;
};

/** Encodes hints for storage. */
export function toSourceHintColumns(hints: SourceHints): SourceHintColumns {
  return {
    interlaced:
      hints.interlaced === null ? null : toSqliteBoolean(hints.interlaced),
    shape: hints.shape,
    play_safe: toSqliteBoolean(hints.playSafe),
  };
}

/**
 * Decodes a left-joined hints row, or null for an item without one: a stored
 * row always has a `play_safe`.
 */
export function toSourceHints(row: JoinedSourceHints): SourceHints | null {
  if (row.play_safe === null) return null;
  return {
    interlaced: fromNullableSqliteBoolean(row.interlaced),
    shape: row.shape,
    playSafe: fromSqliteBoolean(row.play_safe),
  };
}
