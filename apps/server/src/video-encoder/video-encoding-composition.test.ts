import {
  DEFAULT_BROADCAST_PROFILE,
  SystemRuntime,
  type SignalPackager,
} from "@krazitv/signal";
import { pino } from "pino";
import { afterEach, describe, expect, it } from "vitest";

import { send } from "../testing/api-requests.js";
import { writeFailingHardwareFfmpeg } from "../testing/failing-hardware-ffmpeg.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  startTestServer,
} from "../testing/test-environment.js";
import { composeVideoEncoding } from "./video-encoding-composition.js";

afterEach(cleanUpTestEnvironment);

const URL = "/settings/video-encoder";

/** Tunes a channel until its first item is on the air, then stops it. */
async function airOneItem(packager: SignalPackager): Promise<void> {
  const session = packager.start(
    {
      kind: "program",
      channelId: "channel-1",
      scheduleEntryId: "entry-1",
      mediaItemId: "media-1",
      mediaPath: "/media/movie.mkv",
      hasAudio: true,
      hasVideo: true,
      sourceFacts: null,
      sourceHints: null,
      canvasSource: null,
      clipLoudness: null,
      startsAt: 0,
      startOffsetMs: 0,
      mediaOffsetMs: 0,
      airsAt: Date.now(),
      playDurationMs: 60_000,
      blackTailMs: 0,
      stopsMidMedia: false,
    },
    DEFAULT_BROADCAST_PROFILE,
  );
  session.output.resume();
  try {
    await session.ready;
  } finally {
    await session.stop();
  }
}

describe("composeVideoEncoding", () => {
  // The executable that plays FFmpeg is a shell script.
  it.runIf(process.platform !== "win32")(
    "reports hardware disabled after three software retries in a row, until a test clears it",
    async () => {
      const ffmpegPath = await writeFailingHardwareFfmpeg(
        await createTemporaryDirectory(),
      );
      let packager: SignalPackager | undefined;
      const { server } = await startTestServer({
        overrides: (db) => {
          const encoding = composeVideoEncoding({
            db,
            log: pino({ level: "silent" }),
            runtime: new SystemRuntime(),
            ffmpegPath,
            hasCatchUpRate: false,
            offAirFontFile: undefined,
          });
          packager = encoding.packager;
          return { videoEncoder: encoding.videoEncoder };
        },
      });
      if (packager === undefined) throw new Error("No packager was composed");
      const working = {
        active: expect.stringMatching(/^h264_/),
        maxCeiling: 2160,
        disabledAfterFailure: false,
      };
      await expect(send(server, "POST", `${URL}/test`)).resolves.toMatchObject({
        body: working,
      });

      await airOneItem(packager);
      await airOneItem(packager);
      await expect(send(server, "GET", URL)).resolves.toMatchObject({
        body: working,
      });

      await airOneItem(packager);
      await expect(send(server, "GET", URL)).resolves.toMatchObject({
        status: 200,
        body: { active: null, maxCeiling: 1080, disabledAfterFailure: true },
      });

      await expect(send(server, "POST", `${URL}/test`)).resolves.toMatchObject({
        body: working,
      });
    },
  );
});
