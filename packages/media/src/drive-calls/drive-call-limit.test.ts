import { getEventListeners } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DriveCallLimit } from "./drive-call-limit.js";

/** File calls a test answers by hand, in the order they were made. */
function heldCalls() {
  const answers: (() => void)[] = [];
  return {
    call: () => new Promise<void>((resolve) => answers.push(resolve)),
    answers,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets promise continuations run without advancing time. */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("DriveCallLimit", () => {
  it("makes calls in order, each once an earlier one has settled", async () => {
    const limit = new DriveCallLimit(2);
    const made: string[] = [];
    const { call, answers } = heldCalls();
    const runs = ["a", "b", "c", "d"].map((name) =>
      limit.run(() => {
        made.push(name);
        return call();
      }),
    );
    await flush();
    expect(made).toEqual(["a", "b"]);

    answers[1]();
    await flush();
    expect(made).toEqual(["a", "b", "c"]);

    answers[0]();
    answers[2]();
    await flush();
    answers[3]();
    await Promise.all(runs);
  });

  it("passes on a failure and frees its place", async () => {
    const limit = new DriveCallLimit(1);

    await expect(
      limit.run(() => Promise.reject(new Error("EIO"))),
    ).rejects.toThrow("EIO");
    await expect(limit.run(() => Promise.resolve(7))).resolves.toBe(7);
  });

  it("lets a stopped caller leave the queue, but not a call already made", async () => {
    const limit = new DriveCallLimit(1);
    const { call, answers } = heldCalls();
    const controller = new AbortController();
    const { signal } = controller;
    const first = limit.run(call, { signal });
    const stopped = limit.run(call, { signal });
    const last = limit.run(call);
    const rejection = expect(stopped).rejects.toBeDefined();
    await flush();

    controller.abort();
    await rejection;
    await expect(limit.run(call, { signal })).rejects.toBeDefined();
    expect(answers).toHaveLength(1);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);

    answers[0]();
    await first;
    await flush();
    expect(answers).toHaveLength(2);
    answers[1]();
    await last;
  });

  it("frees a place whose caller stopped just as it came", async () => {
    const limit = new DriveCallLimit(1);
    const controller = new AbortController();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const first = limit.run(() => held);
    let made = false;
    const second = limit.run(
      () => {
        made = true;
        return Promise.resolve();
      },
      { signal: controller.signal },
    );
    const rejection = expect(second).rejects.toBeDefined();
    await flush();
    // Runs after the place has been passed on, before the second caller resumes.
    void held.then(() => controller.abort());
    answer();

    await Promise.all([first, rejection]);
    expect(made).toBe(false);
    await expect(limit.run(() => Promise.resolve(7))).resolves.toBe(7);
  });

  it("gives up at once after one caller waited in vain, until a place comes free", async () => {
    const limit = new DriveCallLimit(1);
    const { call, answers } = heldCalls();
    const held = limit.run(call);
    const first = expect(limit.run(call, { maxWaitMs: 100 })).rejects.toThrow(
      "No media drive answered in time",
    );
    await vi.advanceTimersByTimeAsync(100);
    await first;

    const second = expect(
      limit.run(call, { maxWaitMs: 100 }),
    ).rejects.toThrow();
    await flush();
    await second;

    answers[0]();
    await held;
    const next = limit.run(call);
    const patient = limit.run(call, { maxWaitMs: 100 });
    await vi.advanceTimersByTimeAsync(99);
    answers[1]();
    await next;
    await flush();
    answers[2]();
    await expect(patient).resolves.toBeUndefined();
  });
});
