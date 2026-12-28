import { describe, expect, it } from "vitest";

import { MediaProbeError } from "../media-probe-error.js";
import { parseFfprobeOutput } from "./parse-ffprobe-output.js";

// Builds ffprobe JSON whose streams carry nothing but their type.
function ffprobeJson(duration: unknown, codecTypes: string[] = ["video"]) {
  return JSON.stringify({
    streams: codecTypes.map((codec_type) => ({ codec_type })),
    format: duration === undefined ? {} : { duration },
  });
}

// Captures the typed error a parse failure must produce.
function parseError(stdout: string): MediaProbeError {
  try {
    parseFfprobeOutput(stdout);
  } catch (error) {
    expect(error).toBeInstanceOf(MediaProbeError);
    return error as MediaProbeError;
  }
  throw new Error("Expected parseFfprobeOutput to throw");
}

describe("parseFfprobeOutput", () => {
  it("converts fractional seconds to whole milliseconds", () => {
    expect(parseFfprobeOutput(ffprobeJson("1320.042000"))).toEqual({
      durationMs: 1_320_042,
      hasAudio: false,
      hasVideo: true,
      video: null,
      audio: null,
      subtitleTracks: [],
      chapters: [],
    });
  });

  it("rounds sub-millisecond durations to the nearest millisecond", () => {
    expect(parseFfprobeOutput(ffprobeJson("10.0004")).durationMs).toBe(10_000);
    expect(parseFfprobeOutput(ffprobeJson("10.0005")).durationMs).toBe(10_001);
    expect(parseFfprobeOutput(ffprobeJson("10.0006")).durationMs).toBe(10_001);
  });

  it("rounds exact half milliseconds up without float drift", () => {
    // Float math turns 0.5005 * 1000 into 500.49999..., rounding down.
    expect(parseFfprobeOutput(ffprobeJson("0.500500")).durationMs).toBe(501);
    expect(parseFfprobeOutput(ffprobeJson("4999.999500")).durationMs).toBe(
      5_000_000,
    );
  });

  it("accepts whole-second durations", () => {
    expect(parseFfprobeOutput(ffprobeJson("42")).durationMs).toBe(42_000);
  });

  it("detects audio from any audio stream", () => {
    const stdout = ffprobeJson("5", ["video", "subtitle", "audio"]);
    expect(parseFfprobeOutput(stdout).hasAudio).toBe(true);
  });

  it("reports no audio when the stream list has none or is absent", () => {
    expect(parseFfprobeOutput(ffprobeJson("5", ["video"])).hasAudio).toBe(
      false,
    );
    const noStreams = JSON.stringify({ format: { duration: "5" } });
    expect(parseFfprobeOutput(noStreams).hasAudio).toBe(false);
  });

  it("reports no video for audio-only media", () => {
    expect(parseFfprobeOutput(ffprobeJson("5", ["audio"])).hasVideo).toBe(
      false,
    );
    const noStreams = JSON.stringify({ format: { duration: "5" } });
    expect(parseFfprobeOutput(noStreams).hasVideo).toBe(false);
  });

  // Audio files carry cover art as a one-frame video stream; packaging it
  // would freeze the picture instead of showing black.
  it("ignores attached cover art when detecting video", () => {
    const coverArtOnly = JSON.stringify({
      streams: [
        { codec_type: "audio", disposition: { attached_pic: 0 } },
        { codec_type: "video", disposition: { attached_pic: 1 } },
      ],
      format: { duration: "5" },
    });
    expect(parseFfprobeOutput(coverArtOnly).hasVideo).toBe(false);

    const realVideo = JSON.stringify({
      streams: [{ codec_type: "video", disposition: { attached_pic: 0 } }],
      format: { duration: "5" },
    });
    expect(parseFfprobeOutput(realVideo).hasVideo).toBe(true);
  });

  it("exposes only normalized fields, never raw ffprobe JSON", () => {
    const stdout = JSON.stringify({
      streams: [{ codec_type: "audio", codec_name: "aac" }],
      format: { duration: "5", format_name: "matroska" },
    });
    expect(Object.keys(parseFfprobeOutput(stdout)).sort()).toEqual([
      "audio",
      "chapters",
      "durationMs",
      "hasAudio",
      "hasVideo",
      "subtitleTracks",
      "video",
    ]);
  });

  it("rejects malformed JSON", () => {
    expect(parseError("{not json").code).toBe("invalid_json");
    expect(parseError("").code).toBe("invalid_json");
  });

  it.each([
    ["a non-object document", "[]"],
    ["a missing format section", JSON.stringify({ streams: [] })],
    ["a missing duration", ffprobeJson(undefined)],
    ["a non-numeric duration", ffprobeJson("N/A")],
    ["an empty duration", ffprobeJson("")],
    ["a zero duration", ffprobeJson("0.000000")],
    ["a negative duration", ffprobeJson("-3.5")],
    ["a duration that rounds to zero", ffprobeJson("0.0004")],
    ["a non-finite duration", ffprobeJson("Infinity")],
    ["an exponent-notation duration", ffprobeJson("1e3")],
    ["a numeric rather than decimal-string duration", ffprobeJson(5)],
    ["an unsafe-integer duration", ffprobeJson("9007199254740.992")],
    [
      "a non-array stream list",
      JSON.stringify({ streams: {}, format: { duration: "5" } }),
    ],
  ])("rejects %s as invalid metadata", (_case, stdout) => {
    expect(parseError(stdout).code).toBe("invalid_metadata");
  });

  describe("chapters", () => {
    // Parses a playable file whose chapter list is exactly this value.
    const parseChapters = (chapters: unknown) =>
      parseFfprobeOutput(
        JSON.stringify({ format: { duration: "1320.042000" }, chapters }),
      ).chapters;

    it("reads each chapter's instant and title in file order", () => {
      expect(
        parseChapters([
          { start_time: "0.000000", tags: { title: "Cold Open" } },
          { start_time: "431.014500", tags: { title: "Act One" } },
          { start_time: "902.5" },
        ]),
      ).toEqual([
        { startMs: 0, title: "Cold Open" },
        { startMs: 431_015, title: "Act One" },
        { startMs: 902_500, title: null },
      ]);
    });

    it.each([
      ["an absent list", undefined],
      ["an empty list", []],
      ["a list that is not an array", {}],
    ])("reads %s as no chapters", (_case, chapters) => {
      expect(parseChapters(chapters)).toEqual([]);
    });

    it.each([
      ["no start", { tags: { title: "Lost" } }],
      ["a start that is not a time", { start_time: "N/A" }],
      ["a negative start", { start_time: "-0.021000" }],
      ["a numeric rather than decimal-string start", { start_time: 60 }],
      ["an unsafe-integer start", { start_time: "9007199254740.992" }],
      ["no object at all", null],
    ])("drops a chapter with %s and keeps the rest", (_case, malformed) => {
      expect(parseChapters([malformed, { start_time: "60.000000" }])).toEqual([
        { startMs: 60_000, title: null },
      ]);
    });

    it.each([
      ["empty", { title: "" }],
      ["not text", { title: 3 }],
    ])("keeps a chapter whose title is %s", (_case, tags) => {
      expect(parseChapters([{ start_time: "60.000000", tags }])).toEqual([
        { startMs: 60_000, title: null },
      ]);
    });
  });

  describe("source facts", () => {
    const VIDEO = {
      codec_type: "video",
      codec_name: "h264",
      profile: "High",
      level: 41,
      width: 720,
      height: 480,
      sample_aspect_ratio: "32:27",
      pix_fmt: "yuv420p",
      field_order: "progressive",
      avg_frame_rate: "24000/1001",
      disposition: { attached_pic: 0 },
    };
    const AUDIO = {
      codec_type: "audio",
      codec_name: "ac3",
      channels: 6,
      sample_rate: "48000",
      channel_layout: "5.1(side)",
      avg_frame_rate: "0/0",
    };
    const VIDEO_FACTS = {
      codec: "h264",
      profile: "High",
      level: 41,
      width: 720,
      height: 480,
      sampleAspectRatio: { num: 32, den: 27 },
      pixelFormat: "yuv420p",
      fieldOrder: "progressive",
      fieldOrderSource: "header",
      frameRate: { num: 24_000, den: 1_001 },
    };
    const AUDIO_FACTS = {
      codec: "ac3",
      channels: 6,
      sampleRate: 48_000,
      channelLayout: "5.1(side)",
    };

    // Parses a five-second file with exactly these streams.
    const parse = (...streams: unknown[]) =>
      parseFfprobeOutput(
        JSON.stringify({ streams, format: { duration: "5" } }),
      );

    it("reads the video and audio blocks of a file with both", () => {
      expect(parse(VIDEO, AUDIO)).toMatchObject({
        video: VIDEO_FACTS,
        audio: AUDIO_FACTS,
      });
    });

    it("leaves the block of a missing stream null", () => {
      expect(parse(AUDIO)).toMatchObject({ video: null, audio: AUDIO_FACTS });
      expect(parse(VIDEO)).toMatchObject({ video: VIDEO_FACTS, audio: null });
    });

    it("reads the first of several streams, never cover art", () => {
      const cover = {
        ...VIDEO,
        codec_name: "mjpeg",
        disposition: { attached_pic: 1 },
      };
      const facts = parse(
        cover,
        VIDEO,
        { ...VIDEO, codec_name: "hevc" },
        AUDIO,
        { ...AUDIO, codec_name: "aac" },
      );
      expect(facts).toMatchObject({ video: VIDEO_FACTS, audio: AUDIO_FACTS });
    });

    it.each(["tt", "bb", "tb", "bt"])(
      "reads field order %s as interlaced",
      (field_order) => {
        expect(parse({ ...VIDEO, field_order }).video).toMatchObject({
          fieldOrder: "interlaced",
          fieldOrderSource: "header",
        });
      },
    );

    it.each([undefined, "unknown"])(
      "leaves field order %s and its source unknown",
      (field_order) => {
        expect(parse({ ...VIDEO, field_order }).video).toMatchObject({
          fieldOrder: null,
          fieldOrderSource: null,
        });
      },
    );

    it.each([
      ["a 0/0 frame rate", { avg_frame_rate: "0/0" }, { frameRate: null }],
      ["a malformed rate", { avg_frame_rate: "25" }, { frameRate: null }],
      [
        "a 0:1 sample aspect",
        { sample_aspect_ratio: "0:1" },
        { sampleAspectRatio: null },
      ],
      [
        "an absent sample aspect",
        { sample_aspect_ratio: undefined },
        { sampleAspectRatio: null },
      ],
      ["an absent profile", { profile: undefined }, { profile: null }],
      ["ffprobe's unknown level", { level: -99 }, { level: null }],
    ])("reads %s as unknown and keeps the block", (_case, change, unknown) => {
      expect(parse({ ...VIDEO, ...change }).video).toEqual({
        ...VIDEO_FACTS,
        ...unknown,
      });
    });

    it("keeps the audio block when the channel layout is absent", () => {
      expect(parse({ ...AUDIO, channel_layout: undefined }).audio).toEqual({
        ...AUDIO_FACTS,
        channelLayout: null,
      });
    });

    it.each([
      ["no codec", { codec_name: undefined }],
      ["no pixel format", { pix_fmt: undefined }],
      ["a zero width", { width: 0 }],
      ["a non-numeric height", { height: "480" }],
    ])("nulls a video block with %s without failing", (_case, change) => {
      expect(parse({ ...VIDEO, ...change }, AUDIO)).toMatchObject({
        durationMs: 5_000,
        hasVideo: true,
        video: null,
        audio: AUDIO_FACTS,
      });
    });

    it.each([
      ["no codec", { codec_name: undefined }],
      ["zero channels", { channels: 0 }],
      ["no sample rate", { sample_rate: undefined }],
      ["a malformed sample rate", { sample_rate: "fast" }],
    ])("nulls an audio block with %s without failing", (_case, change) => {
      expect(parse(VIDEO, { ...AUDIO, ...change })).toMatchObject({
        durationMs: 5_000,
        hasAudio: true,
        video: VIDEO_FACTS,
        audio: null,
      });
    });

    it("lists every subtitle track by its place among subtitles", () => {
      const { subtitleTracks } = parse(
        VIDEO,
        {
          codec_type: "subtitle",
          codec_name: "subrip",
          disposition: { default: 1, forced: 0 },
          tags: { language: "eng" },
        },
        AUDIO,
        { codec_type: "subtitle" },
        {
          codec_type: "subtitle",
          codec_name: "hdmv_pgs_subtitle",
          disposition: { default: 0, forced: 1 },
          tags: { language: "jpn" },
        },
      );
      expect(subtitleTracks).toEqual([
        {
          index: 0,
          codec: "subrip",
          language: "eng",
          forced: false,
          default: true,
        },
        {
          index: 1,
          codec: null,
          language: null,
          forced: false,
          default: false,
        },
        {
          index: 2,
          codec: "hdmv_pgs_subtitle",
          language: "jpn",
          forced: true,
          default: false,
        },
      ]);
    });

    it("lists no subtitle tracks for a file without any", () => {
      expect(parse(VIDEO, AUDIO).subtitleTracks).toEqual([]);
    });
  });
});
