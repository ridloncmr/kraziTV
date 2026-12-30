import {
  CompiledQuery,
  createQueryId,
  type Kysely,
  type RootOperationNode,
} from "kysely";

import { countQueries } from "./query-counter.js";

/**
 * Runs `work` and returns how SQLite reads for each of its statements, so a
 * test can prove a read is answered by index. Counting rows cannot: a
 * statement may walk a whole table to return one.
 */
export async function readQueryPlans<DB>(
  db: Kysely<DB>,
  work: (db: Kysely<DB>) => Promise<unknown>,
): Promise<string[][]> {
  const nodes: RootOperationNode[] = [];
  await work(countQueries(db, (node) => nodes.push(node)).db);
  const plans: string[][] = [];
  for (const node of nodes) {
    const query = db.getExecutor().compileQuery(node, createQueryId());
    const plan = await db.executeQuery(
      CompiledQuery.raw(`explain query plan ${query.sql}`, [
        ...query.parameters,
      ]) as CompiledQuery<{ detail: string }>,
    );
    plans.push(plan.rows.map(({ detail }) => detail));
  }
  return plans;
}
