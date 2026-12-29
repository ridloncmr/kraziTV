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

  it("leaves everything unknown, and says why, when the file cannot be read", async () => {
    const readError = Object.assign(new Error("denied"), { code: "EACCES" });
    await expect(
      readFileState(PATH, {
        signal: new AbortController().signal,
        stat: () => Promise.reject(readError),
      }),
    ).resolves.toEqual({ ...UNKNOWN, readError });
  });

  it("stops waiting for a file system that never answers", async () => {
    const controller = new AbortController();
    const read = readFileState(PATH, {
      signal: controller.signal,
      stat: () => new Promise<never>(() => {}),
    });
    controller.abort();

    await expect(read).resolves.toMatchObject(UNKNOWN);
  });

  it("waits out a read under way when asked, even once stopped", async () => {
    const controller = new AbortController();
    let answer = () => {};
    let settled = false;
    const read = readFileState(PATH, {
      signal: controller.signal,
      waitOutRead: true,
      stat: () =>
        new Promise((resolve) => {
          answer = () => resolve({ size: 700, mtimeMs: 1, ctimeMs: 1 });
        }),
    }).finally(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    answer();
    await read;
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
    ).resolves.toMatchObject(UNKNOWN);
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
