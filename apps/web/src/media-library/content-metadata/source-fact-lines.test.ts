import { expect, it } from "vitest";
import { SOURCE_FACTS } from "../../testing/admin-fixtures.js";
import { audioLine, videoLine } from "./source-fact-lines.js";

const { video, audio } = SOURCE_FACTS;

it.each([
  [
    "a film's exact rate in the owner's rounding",
    {},
    "1920x1080, 23.98 fps, H.264 (8-bit), progressive",
  ],
  [
    "a whole frame rate without decimals",
    { frameRate: { num: 25, den: 1 } },
    "1920x1080, 25 fps, H.264 (8-bit), progressive",
  ],
  [
    "a 10-bit picture",
    { codec: "hevc", pixelFormat: "yuv420p10le" },
    "1920x1080, 23.98 fps, HEVC (10-bit), progressive",
  ],
  [
    "a depth it cannot read by leaving it out",
    { codec: "rawvideo", pixelFormat: "rgb48le" },
    "1920x1080, 23.98 fps, RAWVIDEO, progressive",
  ],
  [
    "an anamorphic frame with its shown size",
    {
      codec: "mpeg2video",
      width: 720,
      height: 480,
      sampleAspectRatio: { num: 32, den: 27 },
      frameRate: { num: 30_000, den: 1_001 },
      fieldOrder: "interlaced",
    },
    "720x480 (shown as 854x480), 29.97 fps, MPEG-2 (8-bit), interlaced",
  ],
  [
    "an odd square-pixel width once",
    { width: 853, height: 480 },
    "853x480, 23.98 fps, H.264 (8-bit), progressive",
  ],
  [
    "a pixel shape too close to square to change the size once",
    { sampleAspectRatio: { num: 5120, den: 5121 } },
    "1920x1080, 23.98 fps, H.264 (8-bit), progressive",
  ],
  [
    "a shown width that rounds back to the stored one once",
    { width: 854, height: 480, sampleAspectRatio: { num: 1280, den: 1281 } },
    "854x480, 23.98 fps, H.264 (8-bit), progressive",
  ],
  [
    "interlacing the scan saw in the picture",
    { fieldOrder: "interlaced", fieldOrderSource: "detected" },
    "1920x1080, 23.98 fps, H.264 (8-bit), interlaced (detected)",
  ],
  [
    "a progressive picture the scan looked at",
    { fieldOrderSource: "detected" },
    "1920x1080, 23.98 fps, H.264 (8-bit), progressive (detected)",
  ],
  [
    "only what is known",
    {
      codec: "some_new_codec",
      sampleAspectRatio: null,
      frameRate: null,
      fieldOrder: null,
      fieldOrderSource: null,
    },
    "1920x1080, SOME NEW CODEC (8-bit)",
  ],
] as const)("words %s", (_case, facts, line) => {
  expect(videoLine({ ...video, ...facts }, true, null)).toBe(line);
});

it.each([
  ["stereo", {}, "AAC, stereo, 48 kHz"],
  [
    "surround without where its speakers sit",
    { codec: "ac3", channels: 6, channelLayout: "5.1(side)" },
    "AC-3, 5.1, 48 kHz",
  ],
  [
    "mono at a fractional rate",
    { codec: "mp3", channels: 1, channelLayout: "mono", sampleRate: 44_100 },
    "MP3, mono, 44.1 kHz",
  ],
  [
    "uncompressed sound in every sample format",
    { codec: "pcm_s16le" },
    "PCM, stereo, 48 kHz",
  ],
  [
    "a layout the file does not name by its channels",
    { channels: 6, channelLayout: null },
    "AAC, 6 channels, 48 kHz",
  ],
] as const)("words %s", (_case, facts, line) => {
  expect(audioLine({ ...audio, ...facts }, true)).toBe(line);
});

it.each([
  ["says a track the file has could not be read", true, "Could not be read"],
  ["has no line for a track the file lacks", false, null],
  ["has no line for a track no scan looked for", null, null],
] as const)("%s when it has no facts", (_case, hasTrack, line) => {
  expect(videoLine(null, hasTrack, null)).toBe(line);
  expect(audioLine(null, hasTrack)).toBe(line);
});

const NO_HINTS = { interlaced: null, shape: null, playSafe: false } as const;

it.each([
  [
    "an interlacing hint in place of what the scan saw",
    video,
    { ...NO_HINTS, interlaced: true },
    "1920x1080, 23.98 fps, H.264 (8-bit), interlaced (your hint)",
  ],
  [
    "a hint that the picture is progressive as set, not as none",
    { ...video, fieldOrder: "interlaced", fieldOrderSource: "detected" },
    { ...NO_HINTS, interlaced: false },
    "1920x1080, 23.98 fps, H.264 (8-bit), progressive (your hint)",
  ],
  [
    "a shape hint beside the interlacing the scan saw",
    { ...video, fieldOrder: "interlaced", fieldOrderSource: "detected" },
    { ...NO_HINTS, shape: "4:3" },
    "1920x1080, 23.98 fps, H.264 (8-bit), interlaced (detected), 4:3 inside black bars (your hint)",
  ],
  [
    "the hints alone before a scan has read the picture",
    null,
    { interlaced: true, shape: "16:9", playSafe: true },
    "interlaced (your hint), 16:9 inside black bars (your hint), play it safe (your hint)",
  ],
] as const)("words %s", (_case, facts, hints, line) => {
  expect(videoLine(facts, facts && true, hints)).toBe(line);
});

it("keeps the owner's hints beside a picture that could not be read", () => {
  expect(videoLine(null, true, { ...NO_HINTS, interlaced: true })).toBe(
    "Could not be read, interlaced (your hint)",
  );
});
