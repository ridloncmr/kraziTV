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
import type { DatabaseSchema } from "../schema/database-schema.js";
import {
  isBusy,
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
});

class CommittedMigrationProvider implements MigrationProvider {
  // Returns the fixed committed history so every environment sees the same order.
  async getMigrations(): Promise<Record<string, Migration>> {
    return { ...migrations };
  }
}

/**
 * Applies the committed migration history and surfaces the original migration
 * error. A failure while another server used the database says so, because the
 * error alone, such as a table that already exists, reads as damage when that
 * server simply made the change first.
 */
export async function migrateDatabase(
  db: Kysely<DatabaseSchema>,
): Promise<void> {
  const versionBefore = await readDataVersion(db);
  const { error } = await new Migrator({
    db,
    provider: new CommittedMigrationProvider(),
  }).migrateToLatest();
  if (error === undefined) return;

  if (error instanceof WriteAuthorityBusyError || isBusy(error)) {
    throw anotherServerError(error);
  }
  if (mayComeFromAnotherServer(error)) {
    // A failing disk can refuse this read too, and must not hide the first error.
    const versionAfter = await readDataVersion(db).catch(() => versionBefore);
    if (versionAfter !== versionBefore) throw anotherServerError(error);
  }
  // Kysely types the failure as unknown; rethrow it unwrapped.
  // eslint-disable-next-line @typescript-eslint/only-throw-error
  throw error;
}

/** Tells the owner what to do when a second server got in the way of a start. */
export function anotherServerError(cause: unknown): Error {
  return new Error(
    "Could not upgrade the database while another kraziTV server was using it. Leave only one running, then start it again.",
    { cause },
  );
}

/**
 * Whether a change another server made first could cause this error: SQLite's
 * general error, such as a table that already exists, or a migration's own
 * check, which has no code. A full disk has its own code, and must not reach
 * the version check, because it can change the version by itself.
 */
function mayComeFromAnotherServer(error: unknown): boolean {
  return (
    error instanceof Error &&
    (!("code" in error) || error.code === "SQLITE_ERROR")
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
