import {
  type InfomercialInputs,
  isSchedulableMedia,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import {
  readBreakSettings,
  toInfomercialWindow,
} from "../../break-settings/break-settings-repository.js";
import { resolveBuckets } from "../../channel-buckets/persistence/resolve-buckets.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { readInfomercialProgress } from "./breaks/entry-breaks.js";

type Executor = Kysely<DatabaseSchema>;

/**
 * Reads what a channel's infomercial window airs and when, or undefined when its
 * Infomercials bucket gives no window. Its progress outlasts an emptied bucket,
 * so filling it again does not start its shuffle over. `keptBefore` reads the
 * progress a regeneration from there would keep, as `loadProgrammingInputs` does.
 */
export async function loadInfomercialInputs(
  trx: Executor,
  channelId: string,
  keptBefore?: number,
): Promise<InfomercialInputs | undefined> {
  const bucket = await resolveInfomercials(trx, channelId);
  if (bucket?.givesWindow !== true) return undefined;
  const hours = new Map(
    bucket.clips.map((clip) => [clip.mediaItemId, clip.hours]),
  );
  // The bucket already left out what a program could not be, except by length.
  const files = await trx
    .selectFrom("media_items")
    .select(["id", "title", "status", "duration_ms"])
    .where("id", "in", jsonIdList([...hours.keys()]))
    .orderBy("id")
    .execute();
  return {
    window: toInfomercialWindow(await readBreakSettings(trx, channelId)),
    programs: files
      .map(({ id, title, status, duration_ms }) => ({
        mediaItemId: id,
        title,
        status,
        durationMs: duration_ms,
        hours: hours.get(id) ?? null,
      }))
      .filter(isSchedulableMedia),
    progress: await readInfomercialProgress(trx, channelId, keptBefore),
  };
}

/** Whether a channel has an infomercial window: its bucket holds something one could air. */
export async function hasInfomercialWindow(
  trx: Executor,
  channelId: string,
): Promise<boolean> {
  return (await resolveInfomercials(trx, channelId))?.givesWindow === true;
}

/** Resolves the Infomercials bucket alone, leaving the other buckets' files unread. */
async function resolveInfomercials(trx: Executor, channelId: string) {
  const [bucket] = await resolveBuckets(trx, channelId, ["infomercial"]);
  return bucket;
}
