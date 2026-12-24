import { describe, expect, it } from "vitest";

import { Deferred } from "../runtime/deferred.js";
import { RecordingLogger } from "../testing/recording-logger.js";
import type { EncoderCheckResult } from "./contracts.js";
import { EncoderState } from "./encoder-state.js";

const FOUND: EncoderCheckResult = {
  encoder: { name: "h264_vaapi", device: "/dev/dri/renderD128" },
  maxCeiling: 1440,
  candidates: [
    { name: "h264_vaapi", status: "works", detail: "2.8 times real time" },
  ],
};
const NONE: EncoderCheckResult = {
  encoder: null,
  maxCeiling: 1080,
  candidates: [{ name: "h264_nvenc", status: "failed", detail: "no" }],
};

/** A state whose checks the test settles by hand, in the order they started. */
function arrangeState() {
  const logger = new RecordingLogger();
  const checks: Deferred<EncoderCheckResult>[] = [];
  const state = new EncoderState({
    logger,
    detect: (signal) => {
      const check = new Deferred<EncoderCheckResult>();
      checks.push(check);
      signal.addEventListener("abort", () => check.reject(signal.reason));
      return check.promise;
    },
  });
  return {
    state,
    logger,
    checks,
    /** Runs one check to a given result. */
    async checkFinds(result: EncoderCheckResult) {
      const check = state.check();
      checks.at(-1)!.resolve(result);
      await check;
    },
  };
}

describe("EncoderState", () => {
  it("answers software before and during the first check, then what it found", async () => {
    const { state, checks } = arrangeState();
    const software = {
      active: null,
      maxCeiling: 1080,
      disabledAfterFailure: false,
      candidates: [],
    };
    expect(state.status()).toEqual({ ...software, checking: false });

    const check = state.check();
    expect(state.status()).toEqual({ ...software, checking: true });

    checks[0].resolve(FOUND);
    await check;
    expect(state.status()).toEqual({
      active: FOUND.encoder,
      maxCeiling: 1440,
      checking: false,
      disabledAfterFailure: false,
      candidates: FOUND.candidates,
    });
  });

  it("keeps the last result until a later check replaces it", async () => {
    const { state, checks, checkFinds } = arrangeState();
    await checkFinds(FOUND);

    const again = state.check();
    expect(state.status()).toMatchObject({
      active: FOUND.encoder,
      checking: true,
    });

    checks[1].resolve(NONE);
    await again;
    expect(state.status()).toMatchObject({ active: null, maxCeiling: 1080 });
  });

  it("shares one running check between callers", async () => {
    const { state, checks } = arrangeState();

    const both = [state.check(), state.check()];
    expect(checks).toHaveLength(1);
    checks[0].resolve(FOUND);
    await Promise.all(both);

    void state.check();
    expect(checks).toHaveLength(2);
  });

  it("stops a running check, keeps the last result, and starts no other", async () => {
    const { state, checks, checkFinds } = arrangeState();
    await checkFinds(FOUND);
    const check = state.check();

    await state.stop();
    await check;
    await state.check();

    expect(state.status()).toMatchObject({
      active: FOUND.encoder,
      checking: false,
    });
    expect(checks).toHaveLength(2);
  });

  it("disables hardware after three retries in a row, once", async () => {
    const { state, logger, checkFinds } = arrangeState();
    await checkFinds(FOUND);

    state.recordSoftwareRetryReady();
    state.recordSoftwareRetryReady();
    expect(state.status().active).toEqual(FOUND.encoder);

    state.recordSoftwareRetryReady();
    state.recordSoftwareRetryReady();
    state.recordHardwareReady();
    expect(state.status()).toEqual({
      active: null,
      maxCeiling: 1080,
      checking: false,
      disabledAfterFailure: true,
      candidates: FOUND.candidates,
    });
    expect(logger.warns).toEqual([
      {
        message: "signal_hardware_encoder_disabled",
        context: { ...FOUND.encoder, retriesInARow: 3 },
      },
    ]);
  });

  it("starts counting again when a hardware process becomes ready", async () => {
    const { state, checkFinds } = arrangeState();
    await checkFinds(FOUND);

    state.recordSoftwareRetryReady();
    state.recordSoftwareRetryReady();
    state.recordHardwareReady();
    state.recordSoftwareRetryReady();
    state.recordSoftwareRetryReady();

    expect(state.status().disabledAfterFailure).toBe(false);
  });

  it("re-enables hardware and forgets the retries on the next check", async () => {
    const { state, checkFinds } = arrangeState();
    await checkFinds(FOUND);
    for (let retry = 0; retry < 3; retry += 1) state.recordSoftwareRetryReady();

    await checkFinds(FOUND);
    state.recordSoftwareRetryReady();

    expect(state.status()).toMatchObject({
      active: FOUND.encoder,
      disabledAfterFailure: false,
    });
  });
});
