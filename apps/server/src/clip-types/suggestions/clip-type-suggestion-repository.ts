import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { currentPathPlatform, type PathPlatform } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import { findChannelsPassingOver } from "../../media-collections/persistence/passed-over-members.js";
import type { ScheduleInputChange } from "../../schedules/contracts.js";
import type { SuggestionAnswer, SuggestionPage } from "../contracts.js";
import { acceptSuggestions, selectSuggestions } from "./accept-suggestions.js";
import {
  groupSuggestions,
  readCatalogedFiles,
  suggestionsFingerprint,
} from "./read-suggestions.js";

/**
 * Lists the types kraziTV suggests and records what the owner decides about
 * them. Nothing here changes a type the owner did not accept.
 */
export class ClipTypeSuggestionRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #now: () => number;
  readonly #platform: PathPlatform;

  // The clock and platform are injectable, so tests are deterministic and
  // cover Windows folder identity on any host.
  constructor(
    db: Kysely<DatabaseSchema>,
    now: () => number = Date.now,
    platform: PathPlatform = currentPathPlatform(),
  ) {
    this.#db = db;
    this.#now = now;
    this.#platform = platform;
  }

  /**
   * Lists one page of suggestions, paged by file. `total` is the count the
   * owner is shown too, so the two agree while the catalog stands still. The
   * files are read in one transaction, so a list read beside a write is the one
   * from before it or after it; working it out needs no database.
   */
  async list(limit: number, offset: number): Promise<SuggestionPage> {
    const files = await this.#db.transaction().execute(readCatalogedFiles);
    const groups = await groupSuggestions(files, this.#platform);
    const page: SuggestionPage = {
      groups: [],
      total: 0,
      fingerprint: suggestionsFingerprint(groups),
    };
    for (const group of groups.values()) {
      const start = Math.max(0, offset - page.total);
      const end = offset + limit - page.total;
      page.total += group.files.length;
      if (end <= 0 || start >= group.files.length) continue;
      page.groups.push({
        ...group,
        files: group.files.slice(start, end),
        fileCount: group.files.length,
      });
    }
    return page;
  }

  /**
   * Builds the change that accepts the selected suggestions; its value counts
   * the files accepted. A type write is a schedule input change, as in
   * `ClipTypeRepository`.
   */
  acceptChange(answer: SuggestionAnswer): ScheduleInputChange<number> {
    return async (trx, now) => {
      const { acceptedCount, clipChangedIds } = await acceptSuggestions(
        trx,
        answer,
        this.#platform,
      );
      return {
        value: acceptedCount,
        affectedChannelIds: await findChannelsPassingOver(
          trx,
          clipChangedIds,
          now,
        ),
      };
    };
  }

  /**
   * Remembers the selected suggestions as declined, which holds for as long as
   * each file stays in the catalog, and counts them.
   */
  async decline(answer: SuggestionAnswer): Promise<number> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const groups = await groupSuggestions(
        await readCatalogedFiles(trx),
        this.#platform,
      );
      const files = selectSuggestions(groups, answer, this.#platform).flatMap(
        (group) => group.files,
      );
      const declinedAt = this.#now();
      for (const chunk of parameterChunks(files)) {
        await yieldToEventLoop();
        await trx
          .insertInto("clip_type_suggestion_decisions")
          .values(
            chunk.map(({ mediaItemId }) => ({
              media_item_id: mediaItemId,
              declined_at: declinedAt,
            })),
          )
          .execute();
      }
      return files.length;
    });
  }
}
