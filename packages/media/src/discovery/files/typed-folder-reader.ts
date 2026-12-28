import { once } from "node:events";
import { Worker } from "node:worker_threads";

/** What an entry is, without following a link. */
export type EntryKind = "folder" | "file" | "link" | "other";

/** One name in a folder and what it was when the folder was listed. */
export interface TypedEntry {
  name: string;
  kind: EntryKind;
}

/** What the worker posts for each path it is sent. */
type TypedFolderAnswer =
  { entries: TypedEntry[] } | { error: Error; code?: string };

/**
 * Lists folders with their entries' types, one file call at a time on a thread
 * of its own. Node's asynchronous listing would ask for every type at once on
 * a drive that leaves them out. Asking for types after names is no substitute:
 * the entry may be refused, unnameable, or gone by then, and a folder mistaken
 * for a file turns everything in it missing.
 */
export class TypedFolderReader {
  /** Started by the first read, so its failure to start reaches that read. */
  #worker: Worker | undefined;

  /**
   * Lists one folder, failing with Node's message and `code`. Wait for it
   * before the next.
   */
  async read(path: string): Promise<TypedEntry[]> {
    this.#worker ??= new Worker(
      new URL("./list-typed-folder-worker.js", import.meta.url),
    );
    // Also rejects if the worker itself fails.
    const answered = once(this.#worker, "message");
    this.#worker.postMessage(path);
    const [answer] = (await answered) as [TypedFolderAnswer];
    if ("error" in answer) {
      throw Object.assign(answer.error, { code: answer.code });
    }
    return answer.entries;
  }

  /** Ends the thread, which would otherwise keep the process running. */
  async close(): Promise<void> {
    await this.#worker?.terminate();
  }
}
