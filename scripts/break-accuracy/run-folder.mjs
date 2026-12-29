// The accuracy test's working folder, which stays outside the repository
// because it names the library's files. Each line of `picks.jsonl` is a file to
// decode, and each line of `results.jsonl` one already decoded, in finish order.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Opens the folder's two lists, creating the folder when it is new. */
export function openRunFolder(path) {
  mkdirSync(path, { recursive: true });
  const picks = openLines(join(path, "picks.jsonl"));
  const results = openLines(join(path, "results.jsonl"));
  return {
    picks,
    results,
    /** Joins each file decoded without a failure to its facts, in finish order. */
    readChecked: () => {
      const byPath = new Map(picks.read().map((pick) => [pick.path, pick]));
      return results
        .read()
        .filter(({ failure }) => failure === undefined)
        .map((result) => ({ ...byPath.get(result.path), ...result }));
    },
  };
}

/**
 * One file of JSON lines. Each line is written as soon as it is known, so a
 * stopped run continues where it was.
 */
function openLines(path) {
  return {
    read: () =>
      existsSync(path)
        ? readFileSync(path, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line))
        : [],
    add: (entry) => appendFileSync(path, `${JSON.stringify(entry)}\n`),
  };
}
