// Chooses which files the accuracy test decodes. Pure, so it is tested without
// media.

import { createHash } from "node:crypto";

/**
 * Puts a library's files in the order to try them: one from every show, then a
 * second from every show, and so on, so a long show cannot fill the sample.
 * The order looks random but is the same for the same seed and files.
 */
export function spreadPicks(files, seed) {
  const byShow = Map.groupBy(inHashOrder(files, seed), ({ show }) => show);
  // The shows are shuffled too, or a sample that stops early favors one letter.
  const shows = inHashOrder(
    [...byShow].map(([path, own]) => ({ path, own })),
    seed,
  );
  const longest = Math.max(0, ...shows.map(({ own }) => own.length));
  return Array.from({ length: longest }, (_, turn) =>
    shows.flatMap(({ own }) => own.slice(turn, turn + 1)),
  ).flat();
}

/** Sorts by a hash of each path, so the order says nothing about the names. */
function inHashOrder(files, seed) {
  const key = ({ path }) =>
    createHash("sha256").update(`${seed}\n${path}`).digest("hex");
  return files
    .map((file) => ({ file, key: key(file) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ file }) => file);
}
