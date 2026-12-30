import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";

type Executor = Kysely<DatabaseSchema>;

// The sharing under way in each transaction, naming the maps that belong to it.
const sharings = new WeakMap<Executor, object>();

/**
 * Runs `work` with each shared read of a collection or file done once, however
 * many channels need it, since every other database read waits for a
 * transaction to end. `work` must change no membership and no fact of any media
 * item, or it would generate from stale ones.
 */
export async function withSharedReads<T>(
  trx: Executor,
  work: () => Promise<T>,
): Promise<T> {
  sharings.set(trx, {});
  try {
    return await work();
  } finally {
    sharings.delete(trx);
  }
}

/**
 * Makes one kind of shared read's memory: a function that returns what
 * `withSharedReads` has read so far in a transaction, by ID, or an empty map
 * outside one, so a reader looks there first and need not know which it is in.
 */
export function sharedReads<T>(): (trx: Executor) => Map<string, T> {
  const known = new WeakMap<object, Map<string, T>>();
  return (trx) => {
    const sharing = sharings.get(trx);
    if (sharing === undefined) return new Map();
    const reads = known.get(sharing) ?? new Map<string, T>();
    known.set(sharing, reads);
    return reads;
  };
}
