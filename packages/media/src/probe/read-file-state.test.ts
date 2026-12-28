import { getEventListeners } from "node:events";

import { describe, expect, it } from "vitest";

import { readFileState } from "./read-file-state.js";

const PATH = "/media/Show S01E01.mkv";
const UNKNOWN = {
  stamp: { fileSize: null, fileModifiedAt: null },
  changedAt: null,
};

describe("readFileState", () => {
  it("returns the size and both times as whole milliseconds", async () => {
    await expect(
      readFileState(PATH, {
        signal: new AbortController().signal,
        stat: () =>
          Promise.resolve({ size: 700, mtimeMs: 1_000.9, ctimeMs: 2_000.9 }),
      }),
    ).resolves.toEqual({
      stamp: { fileSize: 700, fileModifiedAt: 1_000 },
      changedAt: 2_000,
    });
  });

  it("leaves everything unknown when the file cannot be read", async () => {
    await expect(
      readFileState(PATH, {
        signal: new AbortController().signal,
        stat: () => Promise.reject(new Error("EACCES")),
      }),
    ).resolves.toEqual(UNKNOWN);
  });

  it("stops waiting for a file system that never answers", async () => {
    const controller = new AbortController();
    const read = readFileState(PATH, {
      signal: controller.signal,
      stat: () => new Promise<never>(() => {}),
    });
    controller.abort();

    await expect(read).resolves.toEqual(UNKNOWN);
  });

  it("reads nothing once stopped", async () => {
    let reads = 0;
    await expect(
      readFileState(PATH, {
        signal: AbortSignal.abort(),
        stat: () => {
          reads += 1;
          return Promise.resolve({ size: 700, mtimeMs: 1, ctimeMs: 1 });
        },
      }),
    ).resolves.toEqual(UNKNOWN);
    expect(reads).toBe(0);
  });

  it("leaves no listener on a signal shared by many reads", async () => {
    const { signal } = new AbortController();
    await readFileState(PATH, {
      signal,
      stat: () => Promise.resolve({ size: 700, mtimeMs: 1, ctimeMs: 1 }),
    });

    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });
});
