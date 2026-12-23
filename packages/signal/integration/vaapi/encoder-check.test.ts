// Opt-in check of the encoder detection against the reference machine's RX 480.
import { expect, it } from "vitest";

import { createEncoderState } from "../../src/create-encoder-state.js";
import { SystemRuntime } from "../../src/index.js";
import { RecordingLogger } from "../../src/testing/recording-logger.js";
import { ffmpegPath } from "../real-ffmpeg.js";

it("finds VAAPI and offers 1440p but not 4K", async () => {
  const logger = new RecordingLogger();
  const state = createEncoderState({
    logger,
    timers: new SystemRuntime(),
    ffmpegPath,
  });

  await state.check();

  // The log carries FFmpeg's reason when this machine finds something else.
  expect(state.status(), JSON.stringify(logger.infos)).toMatchObject({
    active: { name: "h264_vaapi" },
    maxCeiling: 1440,
    checking: false,
  });
}, 60_000);
