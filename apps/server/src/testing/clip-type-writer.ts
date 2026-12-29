// Writes clip types without a server, for tests only; production code must never import this module.
import type { ClipType, PathPlatform } from "@krazitv/media";
import type { Kysely } from "kysely";

import { ClipTypeRepository } from "../clip-types/persistence/clip-type-repository.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { MediaFolderRef } from "../media-items/contracts.js";
import type { ScheduleInputChange } from "../schedules/contracts.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { recordingLog } from "./recording-log.js";

/**
 * Types folders and files through the same schedule input changes the routes
 * apply, on a database a test opened itself, as a server on `platform` would.
 */
export function clipTypeWriter(
  db: Kysely<DatabaseSchema>,
  platform?: PathPlatform,
) {
  const repository = new ClipTypeRepository(db, platform);
  const schedules = new ScheduleService(db);
  const apply = <T>(change: ScheduleInputChange<T>) =>
    schedules.applyInputChange(recordingLog(), "clip_types_changed", change);
  return {
    setFolderType: (ref: MediaFolderRef, clipType: ClipType) =>
      apply(repository.folderTypeChange(ref, clipType)),
    setOwnTypes: (mediaItemIds: readonly string[], clipType: ClipType | null) =>
      apply(repository.ownTypesChange(mediaItemIds, clipType)),
    listRootTypes: () => repository.listRootTypes(),
  };
}
