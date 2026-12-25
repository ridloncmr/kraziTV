import { describe, expect, it, vi } from "vitest";

import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { createBarrier } from "../../testing/test-barrier.js";
import { ProbeSaver, SAVED_PROBE_BATCH } from "./probe-saver.js";
import type { SavedProbe } from "./saved-probe-repository.js";

/** Adds `count` numbered probes and returns them. */
function addProbes(saver: ProbeSaver, count: number): SavedProbe[] {
  const probes = Array.from({ length: count }, (_, index) => ({
    pathKey: `/media/${index}.mkv`,
    result: PROBE_RESULT,
  }));
  for (const probe of probes) saver.add(probe);
  return probes;
}

describe("ProbeSaver", () => {
  it("writes each full batch on its own and the rest when flushed", async () => {
    const save = vi.fn(async (_: readonly SavedProbe[]) => {});
    const saver = new ProbeSaver(save, vi.fn());

    const probes = addProbes(saver, SAVED_PROBE_BATCH + 1);
    await flushMicrotasks(10);
    expect(save.mock.calls).toEqual([[probes.slice(0, SAVED_PROBE_BATCH)]]);

    await saver.flush();
    expect(save).toHaveBeenLastCalledWith(probes.slice(SAVED_PROBE_BATCH));
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("resolves a flush only after a write already under way", async () => {
    const barrier = createBarrier();
    const saver = new ProbeSaver(() => barrier.wait(), vi.fn());
    addProbes(saver, SAVED_PROBE_BATCH);

    let flushed = false;
    const flush = saver.flush().then(() => (flushed = true));
    await flushMicrotasks(10);
    expect(flushed).toBe(false);

    barrier.release();
    await flush;
  });

  it("reports a failed write and keeps saving", async () => {
    const failure = new Error("disk full");
    const save = vi.fn(async (_: readonly SavedProbe[]) => {});
    save.mockRejectedValueOnce(failure);
    const onFailure = vi.fn();
    const saver = new ProbeSaver(save, onFailure);

    addProbes(saver, 1);
    await saver.flush();
    addProbes(saver, 1);
    await saver.flush();

    expect(onFailure.mock.calls).toEqual([[failure]]);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
