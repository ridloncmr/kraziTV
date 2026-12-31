import { type Kysely, sql } from "kysely";
import {
  type Migration,
  type MigrationProvider,
  Migrator,
} from "kysely/migration";

import { initialCatalogMigration } from "./001-initial-catalog.js";
import { mediaCollectionsMigration } from "./002-media-collections.js";
import { channelsMigration } from "./003-channels.js";
import { programmingBlocksMigration } from "./004-programming-blocks.js";
import { schedulesMigration } from "./005-schedules.js";
import { mediaVideoMigration } from "./006-media-video.js";
import { catalogRemovalMigration } from "./007-catalog-removal.js";
import { accountsAndSessionsMigration } from "./008-accounts-and-sessions.js";
import { serverSettingsMigration } from "./009-server-settings.js";
import { contentMetadataMigration } from "./010-content-metadata.js";
import { episodeMetadataMigration } from "./011-episode-metadata.js";
import { metadataCorrectionsMigration } from "./012-metadata-corrections.js";
import { metadataRefreshMigration } from "./013-metadata-refresh.js";
import { collectionMaintenanceMigration } from "./014-collection-maintenance.js";
import { collectionExclusionsMigration } from "./015-collection-exclusions.js";
import { tagsMigration } from "./016-tags.js";
import { recommendationDecisionsMigration } from "./017-recommendation-decisions.js";
import { playbackProgressPerModeMigration } from "./018-playback-progress-per-mode.js";
import { orderedPlaybackModesMigration } from "./019-ordered-playback-modes.js";
import { orderFingerprintsMigration } from "./020-order-fingerprints.js";
import { sourceAssignmentsMigration } from "./021-source-assignments.js";
import { turnsEndedByEditsMigration } from "./022-turns-ended-by-edits.js";
import { assignmentParticipationMigration } from "./023-assignment-participation.js";
import { programmingRulesMigration } from "./024-programming-rules.js";
import { configurationRevisionsMigration } from "./025-configuration-revisions.js";
import { programmingTimezoneMigration } from "./026-programming-timezone.js";
import { reservationsMigration } from "./027-reservations.js";
import { reservationInterruptsMigration } from "./028-reservation-interrupts.js";
import { reservationRequestKeysMigration } from "./029-reservation-request-keys.js";
import { programmingRevisionMigration } from "./030-programming-revision.js";
import { correctedReleaseYearMigration } from "./031-corrected-release-year.js";
import { unlistedEpisodeMigration } from "./032-unlisted-episode.js";
import { assignmentNamesMigration } from "./033-assignment-names.js";
import { rulePriorityRangeMigration } from "./034-rule-priority-range.js";
import { lookupErrorKindMigration } from "./035-lookup-error-kind.js";
import { progressResetCountMigration } from "./036-progress-reset-count.js";
import { refreshErrorKindMigration } from "./037-refresh-error-kind.js";
import { sourceFactsMigration } from "./038-source-facts.js";
import { broadcastProfilesMigration } from "./039-broadcast-profiles.js";
import { sourceHintsMigration } from "./040-source-hints.js";
import { videoEncoderMigration } from "./041-video-encoder.js";
import { broadcastSoundMigration } from "./042-broadcast-sound.js";
import { savedProbesMigration } from "./043-saved-probes.js";
import { quickLookMigration } from "./044-quick-look.js";
import { mediaChaptersMigration } from "./045-media-chapters.js";
import { breakScansMigration } from "./046-break-scans.js";
import { breakEditsMigration } from "./047-break-edits.js";
import { pauseBreakScanMigration } from "./048-pause-break-scan.js";
import { clipTypesMigration } from "./049-clip-types.js";
import { clipTypeSuggestionsMigration } from "./050-clip-type-suggestions.js";
import { purgedAiringsMigration } from "./051-purged-airings.js";
import { channelBucketsMigration } from "./052-channel-buckets.js";
import { bumperDirectionMigration } from "./053-bumper-direction.js";
import { breakSettingsMigration } from "./054-break-settings.js";
import { measuredLoudnessMigration } from "./055-measured-loudness.js";
import { entryBreaksMigration } from "./056-entry-breaks.js";
import { infomercialWindowMigration } from "./057-infomercial-window.js";
import { pendingRebuildMigration } from "./058-pending-rebuild.js";
import { infomercialBlocksMigration } from "./059-infomercial-blocks.js";
import type { DatabaseSchema } from "../schema/database-schema.js";
import {
  isBusy,
  runImmediateTransaction,
  WriteAuthorityBusyError,
} from "../writes/immediate-transaction.js";

const migrations: Readonly<Record<string, Migration>> = Object.freeze({
  "001_initial_catalog": initialCatalogMigration,
  "002_media_collections": mediaCollectionsMigration,
  "003_channels": channelsMigration,
  "004_programming_blocks": programmingBlocksMigration,
  "005_schedules": schedulesMigration,
  "006_media_video": mediaVideoMigration,
  "007_catalog_removal": catalogRemovalMigration,
  "008_accounts_and_sessions": accountsAndSessionsMigration,
  "009_server_settings": serverSettingsMigration,
  "010_content_metadata": contentMetadataMigration,
  "011_episode_metadata": episodeMetadataMigration,
  "012_metadata_corrections": metadataCorrectionsMigration,
  "013_metadata_refresh": metadataRefreshMigration,
  "014_collection_maintenance": collectionMaintenanceMigration,
  "015_collection_exclusions": collectionExclusionsMigration,
  "016_tags": tagsMigration,
  "017_recommendation_decisions": recommendationDecisionsMigration,
  "018_playback_progress_per_mode": playbackProgressPerModeMigration,
  "019_ordered_playback_modes": orderedPlaybackModesMigration,
  "020_order_fingerprints": orderFingerprintsMigration,
  "021_source_assignments": sourceAssignmentsMigration,
  "022_turns_ended_by_edits": turnsEndedByEditsMigration,
  "023_assignment_participation": assignmentParticipationMigration,
  "024_programming_rules": programmingRulesMigration,
  "025_configuration_revisions": configurationRevisionsMigration,
  "026_programming_timezone": programmingTimezoneMigration,
  "027_reservations": reservationsMigration,
  "028_reservation_interrupts": reservationInterruptsMigration,
  "029_reservation_request_keys": reservationRequestKeysMigration,
  "030_programming_revision": programmingRevisionMigration,
  "031_corrected_release_year": correctedReleaseYearMigration,
  "032_unlisted_episode": unlistedEpisodeMigration,
  "033_assignment_names": assignmentNamesMigration,
  "034_rule_priority_range": rulePriorityRangeMigration,
  "035_lookup_error_kind": lookupErrorKindMigration,
  "036_progress_reset_count": progressResetCountMigration,
  "037_refresh_error_kind": refreshErrorKindMigration,
  "038_source_facts": sourceFactsMigration,
  "039_broadcast_profiles": broadcastProfilesMigration,
  "040_source_hints": sourceHintsMigration,
  "041_video_encoder": videoEncoderMigration,
  "042_broadcast_sound": broadcastSoundMigration,
  "043_saved_probes": savedProbesMigration,
  "044_quick_look": quickLookMigration,
  "045_media_chapters": mediaChaptersMigration,
  "046_break_scans": breakScansMigration,
  "047_break_edits": breakEditsMigration,
  "048_pause_break_scan": pauseBreakScanMigration,
  "049_clip_types": clipTypesMigration,
  "050_clip_type_suggestions": clipTypeSuggestionsMigration,
  "051_purged_airings": purgedAiringsMigration,
  "052_channel_buckets": channelBucketsMigration,
  "053_bumper_direction": bumperDirectionMigration,
  "054_break_settings": breakSettingsMigration,
  "055_measured_loudness": measuredLoudnessMigration,
  "056_entry_breaks": entryBreaksMigration,
  "057_infomercial_window": infomercialWindowMigration,
  "058_pending_rebuild": pendingRebuildMigration,
  "059_infomercial_blocks": infomercialBlocksMigration,
});

/** The last migration that commits by itself, and the last one 1.0.0 shipped. */
const LAST_WITH_OWN_COMMITS = "037_refresh_error_kind";

class CommittedMigrationProvider implements MigrationProvider {
  /**
   * Returns the fixed committed history so every environment sees the same
   * order. Leaves out every `down`, because Kysely's `migrateTo` runs them on a
   * database past its target, which would delete the owner's data.
   */
  async getMigrations(): Promise<Record<string, Migration>> {
    return Object.fromEntries(
      Object.entries(migrations).map(([name, migration]) => [
        name,
        { up: (db) => migration.up(db) },
      ]),
    );
  }
}

/**
 * Brings a database to the latest version.
 *
 * Every migration after 1.0.0 runs in one transaction with Kysely's record of
 * it, so a stop or a full disk leaves the database as it was, and a second
 * server waits, then finds nothing to do. Such a migration opens no transaction
 * of its own. `pragma foreign_keys = off` does nothing inside one, so it must
 * not drop a table that others refer to: that would delete or clear their rows.
 *
 * The migrations up to 1.0.0 open their own transactions and turn foreign keys
 * off, so they still commit one at a time, each before it is recorded.
 */
export async function migrateDatabase(
  db: Kysely<DatabaseSchema>,
): Promise<void> {
  try {
    const pending = await hasPendingMigrations(db);
    // Also refuses a database from a newer version, so it always runs.
    await migrateTo1_0(db);
    // An ordinary start must not wait for the write lock.
    if (!pending) return;
    await runImmediateTransaction(db, async (pinned) => {
      const { error } = await migratorFor(pinned).migrateToLatest();
      // Kysely types the failure as unknown; rethrow it unwrapped.
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      if (error !== undefined) throw error;
    });
  } catch (error) {
    throw explainFailure(error);
  }
}

/**
 * Whether a migration is not recorded yet. Refuses records with a gap, because
 * applying the missing migration over later ones could damage the database.
 */
async function hasPendingMigrations(
  db: Kysely<DatabaseSchema>,
): Promise<boolean> {
  const all = await migratorFor(db).getMigrations();
  const firstPending = all.findIndex(({ executedAt }) => !executedAt);
  if (firstPending === -1) return false;
  const later = all.slice(firstPending).find(({ executedAt }) => executedAt);
  if (later !== undefined) {
    throw new Error(
      `The database's upgrade records are damaged: ${later.name} is recorded, but ${all[firstPending]?.name} before it is not.`,
    );
  }
  return true;
}

/**
 * Applies the migrations up to 1.0.0, and nothing to a database already past
 * them. A failure while another server used the database says so, because the
 * error alone, such as a table that already exists, reads as damage when that
 * server simply made the change first.
 */
async function migrateTo1_0(db: Kysely<DatabaseSchema>): Promise<void> {
  const versionBefore = await readDataVersion(db);
  const { error } = await migratorFor(db).migrateTo(LAST_WITH_OWN_COMMITS);
  if (error === undefined) return;

  if (mayComeFromAnotherServer(error)) {
    // A failing disk can refuse this read too, and must not hide the first error.
    const versionAfter = await readDataVersion(db).catch(() => versionBefore);
    if (versionAfter !== versionBefore) throw anotherServerError(error);
  }
  // Kysely types the failure as unknown; rethrow it unwrapped.
  // eslint-disable-next-line @typescript-eslint/only-throw-error
  throw error;
}

/**
 * Reads the committed history for a connection, in a transaction or not.
 * Kysely's own order check sorts by recorded time, so an upgrade under a clock
 * set back would make every later start fail. `hasPendingMigrations` checks the
 * order by name instead.
 */
function migratorFor(db: Kysely<DatabaseSchema>): Migrator {
  return new Migrator({
    db,
    provider: new CommittedMigrationProvider(),
    allowUnorderedMigrations: true,
  });
}

/** What a rebuilt table needs: about a copy of itself in the file and the log. */
const SPACE_ADVICE =
  "Free some space, as much as the database takes up if you can, then start it again.";

/**
 * Tells the owner what to do about a full disk or a second server, the two
 * failures of a start they can fix. Returns any other error unchanged.
 */
export function explainFailure(error: unknown): unknown {
  if (error instanceof WriteAuthorityBusyError || isBusy(error)) {
    return anotherServerError(error);
  }
  if (isDiskFull(error)) {
    return new Error(
      `Could not set up the database because the disk is full. ${SPACE_ADVICE}`,
      { cause: error },
    );
  }
  if (lostItsTransaction(error)) {
    return new Error(
      `Could not set up the database, most likely because the disk is full. ${SPACE_ADVICE}`,
      { cause: error },
    );
  }
  return error;
}

/** Tells the owner what to do when a second server got in the way of a start. */
function anotherServerError(cause: unknown): Error {
  return new Error(
    "Could not upgrade the database while another kraziTV server was using it. Leave only one running, then start it again.",
    { cause },
  );
}

/** Includes the code SQLite gives when its shared-memory file cannot grow. */
function isDiskFull(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "SQLITE_FULL" || error.code === "SQLITE_IOERR_SHMSIZE")
  );
}

/**
 * Whether SQLite ended a transaction by itself, as it does when the disk fills.
 * The migrations up to 1.0.0 use Kysely's own transaction, which then reports
 * its failed rollback in place of the real error.
 */
function lostItsTransaction(error: unknown): boolean {
  return (
    error instanceof Error && /no transaction is active/i.test(error.message)
  );
}

/**
 * Whether a change another server made first could cause this error: SQLite's
 * general error, such as a table that already exists, or a migration's own
 * check, which has no code. A full disk must not reach the version check,
 * because it can change the version by itself.
 */
function mayComeFromAnotherServer(error: unknown): boolean {
  return (
    error instanceof Error &&
    (!("code" in error) || error.code === "SQLITE_ERROR") &&
    !lostItsTransaction(error)
  );
}

/**
 * Changes when another connection commits, and also when the disk fills after
 * SQLite has started moving a large transaction out of its cache.
 */
async function readDataVersion(
  db: Kysely<DatabaseSchema>,
): Promise<number | undefined> {
  const { rows } = await sql<{
    data_version: number;
  }>`pragma data_version`.execute(db);
  return rows[0]?.data_version;
}
