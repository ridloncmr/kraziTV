import type { MediaProbeResult } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { SOURCE_FACTS_VERSION } from "../../media-items/persistence/source-fact-columns.js";

/** A stored result; one saved before chapters were read has none. */
type StoredProbeResult = Omit<MediaProbeResult, "chapters"> &
  Partial<Pick<MediaProbeResult, "chapters">>;

/** One file's finished probe. */
export interface SavedProbe {
  pathKey: string;
  result: MediaProbeResult;
}

/**
 * Keeps an unfinished scan's probe results, so the root's next scan reuses
 * them after a cancel, a failure, or a crash. The catalog never reads them.
 * The scan writer deletes them in the commit that makes them redundant: a full
 * scan's deletes all of the root's, a new-files scan's only its own files'.
 */
export class SavedProbeRepository {
  readonly #db: Kysely<DatabaseSchema>;

  // Shares the process's one connection, as every repository does.
  constructor(db: Kysely<DatabaseSchema>) {
    this.#db = db;
  }

  /**
   * Reads a root's saved results by path key. Results from another facts
   * version are left out, because they lack what this one records. One saved
   * before chapters were read is kept with null chapters, since reusing it
   * saves a decode.
   */
  async find(rootId: string): Promise<Map<string, MediaProbeResult>> {
    const rows = await this.#db
      .selectFrom("saved_probes")
      .select(["path_key", "result"])
      .where("media_root_id", "=", rootId)
      .where("source_facts_version", "=", SOURCE_FACTS_VERSION)
      .execute();
    return new Map(
      // Only `save` writes these, and the version pins all but the chapters.
      rows.map((row) => {
        const { chapters = null, ...result } = JSON.parse(
          row.result,
        ) as StoredProbeResult;
        return [row.path_key, { ...result, chapters }];
      }),
    );
  }

  /** Saves results, each replacing what an earlier scan saved for its file. */
  async save(rootId: string, probes: readonly SavedProbe[]): Promise<void> {
    await this.#db
      .insertInto("saved_probes")
      .values(
        probes.map(({ pathKey, result }) => ({
          media_root_id: rootId,
          path_key: pathKey,
          source_facts_version: SOURCE_FACTS_VERSION,
          result: JSON.stringify(result),
        })),
      )
      .onConflict((conflict) =>
        conflict.columns(["media_root_id", "path_key"]).doUpdateSet((eb) => ({
          source_facts_version: eb.ref("excluded.source_facts_version"),
          result: eb.ref("excluded.result"),
        })),
      )
      .execute();
  }
}
