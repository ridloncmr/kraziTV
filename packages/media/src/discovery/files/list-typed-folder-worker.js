// Lists folders with their entries' types for `TypedFolderReader`, which starts
// this file as a worker thread. It is JavaScript because Node loads it by path,
// and only JavaScript has the same path in `src/`, where tests run, and in
// `dist/`.
//
// Calls are synchronous on purpose: they run on this thread, none of Node's
// shared file threads, and on a drive that leaves types out of its listings
// Node then asks about one entry at a time instead of all at once.
import { readdirSync } from "node:fs";
import { parentPort } from "node:worker_threads";

parentPort?.on("message", (/** @type {string} */ path) => {
  parentPort?.postMessage(answer(path));
});

/**
 * Lists one folder as a `TypedFolderAnswer`. A failure is an answer too, so the
 * worker lives on.
 *
 * @param {string} path
 */
function answer(path) {
  try {
    const entries = readdirSync(path, { withFileTypes: true });
    return {
      entries: entries.map((entry) => ({
        name: entry.name,
        kind: kindOf(entry),
      })),
    };
  } catch (error) {
    // Copying an error to another thread drops its code, so send that beside it.
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    return { error, code };
  }
}

/**
 * Names what traversal needs to know, since a message cannot carry methods.
 *
 * @param {import("node:fs").Dirent} entry
 */
function kindOf(entry) {
  if (entry.isDirectory()) return "folder";
  if (entry.isFile()) return "file";
  return entry.isSymbolicLink() ? "link" : "other";
}
