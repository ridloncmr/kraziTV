import type {
  TransitionCandidate,
  TransitionCoordinator,
} from "@krazitv/signal";
import { assertPositiveSafeInteger } from "@krazitv/process";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  type ImmediateTransactionHooks,
  runImmediateTransaction,
} from "../../database/writes/immediate-transaction.js";
import { readPlayoutItemAt } from "../../playout/persistence/playout-reads.js";
import { findChannelEnabled } from "../../schedules/persistence/schedule-repository.js";
import { toSignalMediaItemId } from "./signal-playout-mapping.js";

interface SqliteTransitionCoordinatorOptions {
  /**
   * How long to keep retrying while another connection holds write
   * authority before failing. Composition passes the worker's recovery
   * window: giving up sooner would stop a live channel that could still
   * have committed in time.
   */
  writeAuthorityWaitMs: number;
  /** Passed to every immediate transaction; a test pause point. */
  transactionHooks?: ImmediateTransactionHooks | undefined;
}

// Ramps up quickly so brief contention barely delays the cut, then polls at
// the last delay until the wait is spent.
const RETRY_DELAYS_MS = [5, 10, 20, 40, 50];
const POLL_MS = 50;

/**
 * Gives schedule regeneration and a worker's prepared transition one
 * deterministic winner. It holds the same write authority every schedule
 * mutation takes, so a regeneration either commits before revalidation, which
 * makes the candidate stale unless it is still what airs, or waits until the
 * worker has committed and then sees the new item as the one airing.
 */
export class SqliteTransitionCoordinator implements TransitionCoordinator {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #now: () => number;
  readonly #transactionHooks: ImmediateTransactionHooks | undefined;
  readonly #maxAttempts: number;

  // `now` must be the clock the worker sleeps on, so its boundary and this
  // revalidation agree on what airs.
  constructor(
    db: Kysely<DatabaseSchema>,
    now: () => number,
    options: SqliteTransitionCoordinatorOptions,
  ) {
    // A wait that is not a positive integer would make the attempt count
    // NaN or zero, and the retry loop would never or always give up.
    assertPositiveSafeInteger(
      options.writeAuthorityWaitMs,
      "writeAuthorityWaitMs",
    );
    this.#db = db;
    this.#now = now;
    this.#transactionHooks = options.transactionHooks;
    // The ramp's attempts, plus enough polls to cover the wait.
    this.#maxAttempts =
      RETRY_DELAYS_MS.length +
      Math.ceil(options.writeAuthorityWaitMs / POLL_MS);
  }

  /**
   * Revalidates the candidate and runs `commit` while still holding write
   * authority, so no regeneration can land between the check and the commit.
   * Boundary time is read only after the lock is held, because waiting for
   * it can carry the clock past the boundary. A throw from `commit` rejects
   * unchanged, and the worker treats it as its own failure.
   */
  commitPreparedTransition(
    candidate: TransitionCandidate,
    commit: () => void,
  ): Promise<"committed" | "stale"> {
    return runImmediateTransaction(
      this.#db,
      async (trx) => {
        if (!(await isStillCurrent(trx, candidate, this.#now()))) {
          return "stale";
        }
        commit();
        return "committed";
      },
      {
        maxAttempts: this.#maxAttempts,
        retryDelaysMs: RETRY_DELAYS_MS,
        hooks: this.#transactionHooks,
      },
    );
  }
}

/**
 * Whether the candidate is still what should air at `boundaryTime`: its channel
 * still exists and is enabled, and the item airing then is the one its cursor
 * names, ending where it was prepared to. Off-air time is known by that end
 * (ADR 0024). An entry's item must also have the same start and content, because
 * an entry can keep its ID while its breaks change (ADR 0025). All are read with
 * their cuts, so a preparation made before a cut, or before one was withdrawn,
 * is stale (ADR 0015). A new schedule revision alone is not: changes that follow
 * each other quickly would make a worker prepare the same program until its
 * viewers are cut off (ADR 0008).
 */
async function isStillCurrent(
  trx: Kysely<DatabaseSchema>,
  candidate: TransitionCandidate,
  boundaryTime: number,
): Promise<boolean> {
  const { channelId, cursor, startsAt, endsAt, content } = candidate;
  if ((await findChannelEnabled(trx, channelId)) !== true) return false;
  const item = await readPlayoutItemAt(trx, channelId, boundaryTime);
  if (item?.endsAt !== endsAt) return false;
  if (cursor.kind === "off_air" || item.type === "off_air") {
    return cursor.kind === item.type;
  }
  return (
    item.scheduleEntryId === cursor.scheduleEntryId &&
    item.position === cursor.position &&
    item.startsAt === startsAt &&
    toSignalMediaItemId(item) === content?.mediaItemId &&
    item.startOffsetMs === content.startOffsetMs
  );
}
