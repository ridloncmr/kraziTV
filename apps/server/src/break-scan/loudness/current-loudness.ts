import { sql, type SqlBool } from "kysely";

/**
 * How loud the cataloged version of a file is, or null when that is not known.
 * Both the file's own measurement and its last check for breaks may be of an
 * earlier version, whichever was made later, so neither column may be read
 * without this. While the catalog knows no version, both pass for it, so a check
 * made after the measurement wins: the file may have been replaced between them.
 * Nothing is measured after such a check. For a query that names `media_items`
 * as `items` and left joins `media_break_scans` as `scans`.
 */
export function currentLoudness() {
  return sql<number | null>`case
    when ${isVersionUnknown()} and ${isChecked()}
      and scans.finished_at >= items.loudness_measured_at
      then scans.loudness_lufs
    else coalesce(
      case when ${isMeasured()} then items.loudness_lufs end,
      case when ${isChecked()} then scans.loudness_lufs end)
    end`;
}

/**
 * Whether this version of a file was measured by itself, even in vain. For the
 * same queries as `currentLoudness`.
 */
export function isMeasured() {
  return sql<SqlBool>`(items.loudness_measured_at is not null
    and ${isOfCatalogedFile("items.loudness_file_size", "items.loudness_file_modified_at")})`;
}

/**
 * Whether a check for breaks has listened to this version of a file. A check
 * that failed leaves the loudness of an earlier version, but no rules version.
 * For the same queries as `currentLoudness`.
 */
export function isChecked() {
  return sql<SqlBool>`(scans.rules_version is not null
    and ${isOfCatalogedFile("scans.probed_file_size", "scans.probed_file_modified_at")})`;
}

/** Says in SQL what `isCheckCurrent` says, so that a finished library lists no rows. */
function isOfCatalogedFile(size: string, modifiedAt: string) {
  return sql<SqlBool>`(${isVersionUnknown()}
    or (${sql.ref(size)} is items.probed_file_size
      and ${sql.ref(modifiedAt)} is items.probed_file_modified_at))`;
}

/** Says in SQL that `isKnownStamp` is false of the cataloged file. */
function isVersionUnknown() {
  return sql<SqlBool>`(items.probed_file_size is null
    or items.probed_file_modified_at is null)`;
}
