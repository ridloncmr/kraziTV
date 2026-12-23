import type { EncoderState } from "@krazitv/signal";
import { afterEach, describe, expect, it, vi } from "vitest";

import { send } from "../testing/api-requests.js";
import { captureLogLines } from "../testing/captured-log-lines.js";
import { ControlledChannelStreams } from "../testing/controlled-channel-streams.js";
import {
  encoderStateOver,
  vaapiCheckResult,
} from "../testing/encoder-states.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
  type StartTestServerOptions,
} from "../testing/test-environment.js";
import { VideoEncoderService } from "./video-encoder-service.js";

afterEach(cleanUpTestEnvironment);

const URL = "/settings/video-encoder";
const TEST_URL = `${URL}/test`;
const LOOPBACK = { host: "127.0.0.1", port: 0 };

const UNCHECKED = {
  choice: "auto",
  active: null,
  maxCeiling: 1080,
  checking: false,
  disabledAfterFailure: false,
  candidates: [],
};
const FOUND = {
  ...UNCHECKED,
  active: "h264_vaapi",
  maxCeiling: 1440,
  candidates: vaapiCheckResult.candidates,
};

/** Boots a server whose encoder checks run against the given state. */
async function startOver(
  state: EncoderState,
  options: Omit<StartTestServerOptions, "overrides"> = {},
) {
  const streams = new ControlledChannelStreams();
  const { server, dependencies } = await startTestServer({
    ...options,
    overrides: (db) => ({
      channelStreams: streams,
      videoEncoder: new VideoEncoderService(db, state),
    }),
  });
  return { server, streams, videoEncoder: dependencies.videoEncoder };
}

/** A state whose every check finds the reference machine's chip. */
function stateFindingVaapi() {
  return encoderStateOver(() => Promise.resolve(vaapiCheckResult));
}

/** A state whose check runs until the test releases it or the server stops. */
function heldState() {
  const barrier = createBarrier();
  const aborted = vi.fn();
  const state = encoderStateOver(async (signal) => {
    await Promise.race([
      barrier.wait(),
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted();
          reject(signal.reason as Error);
        });
      }),
    ]);
    return vaapiCheckResult;
  });
  return { state, barrier, aborted };
}

describe("video encoder routes", () => {
  it("reports software until a test finds the graphics chip", async () => {
    const { server, videoEncoder } = await startOver(stateFindingVaapi());

    await expect(send(server, "GET", URL)).resolves.toEqual({
      status: 200,
      body: UNCHECKED,
    });
    expect(videoEncoder.currentEncoder()).toEqual({
      hardware: null,
      because: "none_found",
    });

    for (const [method, url] of [
      ["POST", TEST_URL],
      ["GET", URL],
    ] as const) {
      await expect(send(server, method, url)).resolves.toEqual({
        status: 200,
        body: FOUND,
      });
    }
    expect(videoEncoder.currentEncoder()).toEqual({
      hardware: vaapiCheckResult.encoder,
      maxCeiling: 1440,
    });
  });

  it("turns the chip off and on again, still reporting what was found", async () => {
    const { server, videoEncoder } = await startOver(stateFindingVaapi());
    await send(server, "POST", TEST_URL);

    await expect(
      send(server, "PUT", URL, { choice: "software" }),
    ).resolves.toEqual({
      status: 200,
      body: {
        ...UNCHECKED,
        choice: "software",
        candidates: vaapiCheckResult.candidates,
      },
    });
    expect(videoEncoder.currentEncoder()).toEqual({
      hardware: null,
      because: "software_only",
    });

    await expect(send(server, "PUT", URL, { choice: "auto" })).resolves.toEqual(
      { status: 200, body: FOUND },
    );
  });

  it("keeps the choice across a restart", async () => {
    const dataDirectory = await createTemporaryDirectory();
    const first = await startOver(stateFindingVaapi(), { dataDirectory });
    await send(first.server, "PUT", URL, { choice: "software" });
    await first.server.close();

    const second = await startOver(stateFindingVaapi(), { dataDirectory });

    await expect(send(second.server, "GET", URL)).resolves.toMatchObject({
      body: { choice: "software" },
    });
  });

  it.each([{ choice: "h264_vaapi" }, {}, { choice: "auto", device: "x" }])(
    "refuses %o and keeps the saved choice",
    async (body) => {
      const { server } = await startOver(stateFindingVaapi());
      await send(server, "PUT", URL, { choice: "software" });

      await expect(send(server, "PUT", URL, body)).resolves.toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request" } },
      });
      await expect(send(server, "GET", URL)).resolves.toMatchObject({
        body: { choice: "software" },
      });
    },
  );

  it("refuses a test while a channel has a worker, then allows it", async () => {
    const { server, streams } = await startOver(stateFindingVaapi());
    const tune = streams.subscribe("channel-1");
    const viewer = (await streams.nextSubscribe()).open();

    await expect(send(server, "POST", TEST_URL)).resolves.toMatchObject({
      status: 409,
      body: { error: { code: "channels_airing" } },
    });
    await expect(send(server, "GET", URL)).resolves.toMatchObject({
      body: UNCHECKED,
    });

    (await tune).close();
    expect(viewer.closeCount).toBe(1);
    await expect(send(server, "POST", TEST_URL)).resolves.toEqual({
      status: 200,
      body: FOUND,
    });
  });

  it("reports hardware disabled by failures until a test clears it", async () => {
    const state = stateFindingVaapi();
    const { server, videoEncoder } = await startOver(state);
    await send(server, "POST", TEST_URL);
    for (let retry = 0; retry < 3; retry += 1) state.recordSoftwareRetryReady();

    await expect(send(server, "GET", URL)).resolves.toMatchObject({
      body: { active: null, maxCeiling: 1080, disabledAfterFailure: true },
    });
    expect(videoEncoder.currentEncoder()).toEqual({
      hardware: null,
      because: "disabled_after_failure",
    });

    await expect(send(server, "POST", TEST_URL)).resolves.toMatchObject({
      body: FOUND,
    });
  });
});

describe("encoder check lifecycle", () => {
  it("listens without waiting for the check, reporting it as running", async () => {
    const { state, barrier } = heldState();
    const { server, videoEncoder } = await startOver(state);
    await server.ready();
    expect(videoEncoder.report().checking).toBe(false);

    await server.listen(LOOPBACK);
    await barrier.reached;

    await expect(send(server, "GET", URL)).resolves.toMatchObject({
      body: { ...UNCHECKED, checking: true },
    });

    // Joins the running check, so its answer is the finished result.
    const test = send(server, "POST", TEST_URL);
    barrier.release();
    await expect(test).resolves.toMatchObject({ body: FOUND });
  });

  it("ends a running check at shutdown", async () => {
    const { state, barrier, aborted } = heldState();
    const { server, videoEncoder } = await startOver(state);
    await server.listen(LOOPBACK);
    await barrier.reached;

    await server.close();

    expect(aborted).toHaveBeenCalledOnce();
    expect(videoEncoder.report()).toMatchObject(UNCHECKED);
  });

  it("logs a startup check that breaks and keeps serving", async () => {
    const { lines, stream } = captureLogLines();
    const state = encoderStateOver(() =>
      Promise.reject(new Error("no such directory")),
    );
    const { server } = await startOver(state, {
      logger: { level: "error", stream },
    });

    await server.listen(LOOPBACK);

    await vi.waitFor(() =>
      expect(lines).toContainEqual(
        expect.objectContaining({
          msg: "Checking the video encoder failed",
          err: expect.objectContaining({ message: "no such directory" }),
        }),
      ),
    );
    await expect(send(server, "GET", URL)).resolves.toMatchObject({
      status: 200,
      body: UNCHECKED,
    });
  });
});
