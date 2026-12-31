import { describe, expect, it } from "vitest";

import { SignalError } from "../../../errors.js";
import {
  DEFAULT_BROADCAST_PROFILE,
  type PackagingPlan,
} from "../../../krazi-morph/contracts.js";
import { planPackaging } from "../../../krazi-morph/plan-packaging.js";
import type { SourceFacts } from "../../../playout/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import {
  offAirSignalItem,
  type OffAirSignalItem,
} from "../../../testing/off-air-signal-item.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../../../testing/program-signal-item.js";
import { packagingPlan } from "../../../testing/packaging-plan.js";
import { SOFTWARE_ENCODER } from "../../../video-encoder/contracts.js";
import { buildFfmpegArguments } from "./ffmpeg-arguments.js";

const item = (overrides: Partial<ProgramSignalItem> = {}): ProgramSignalItem =>
  programSignalItem({
    mediaOffsetMs: 12_345,
    playDurationMs: 67_890,
    ...overrides,
  });

/** The stream each `-map` selects, in output order. */
const mappedStreams = (args: readonly string[]): string[] =>
  args.flatMap((arg, index) => (arg === "-map" ? [args[index + 1] ?? ""] : []));

/** The generated sources each lavfi input reads, in input order. */
const lavfiSources = (args: readonly string[]): string[] =>
  args.flatMap((arg, index) =>
    arg === "lavfi" && args[index + 1] === "-i" ? [args[index + 2] ?? ""] : [],
  );

/**
 * The argv of an item under the default profile, planned as the packager plans
 * it, so these tests cover an unprobed library end to end.
 */
const defaultArguments = (
  planned: SignalPlayoutItem,
  options: Parameters<typeof buildFfmpegArguments>[2] = {},
): readonly string[] =>
  buildFfmpegArguments(
    planned,
    planPackaging(planned, {
      profile: DEFAULT_BROADCAST_PROFILE,
      encoder: SOFTWARE_ENCODER,
      startsSession: options.startsSession ?? false,
      previous: undefined,
    }),
    options,
  );

/** The value following an option, which appears once in the argv. */
const valueOf = (args: readonly string[], option: string): string | undefined =>
  args[args.indexOf(option) + 1];

const FILM = { num: 24_000, den: 1_001 };

/** A plan for a small film-rate picture, unlike the default in every value. */
const smallFilmPlan = (overrides: Partial<PackagingPlan> = {}): PackagingPlan =>
  packagingPlan({
    canvas: { width: 640, height: 480 },
    frameRate: FILM,
    video: { encoder: "libx264", preset: "slow", crf: 20 },
    ...overrides,
  });

/** Facts that differ from a plain square-pixel file only in what a test names. */
const factsWith = (
  overrides: Partial<NonNullable<SourceFacts["video"]>>,
): SourceFacts => ({
  video: {
    codec: "mpeg2video",
    width: 720,
    height: 480,
    sampleAspectRatio: { num: 1, den: 1 },
    fieldOrder: "progressive",
    fieldOrderSource: "header",
    frameRate: FILM,
    ...overrides,
  },
  audio: null,
});

/** What every program without a black tail adds in case its file is cut off. */
const CUT_OFF_TAIL = "tpad=stop_mode=clone:stop_duration=3.5";

describe("buildFfmpegArguments", () => {
  it("builds the paced 1080p MPEG-TS command for a program with unknown facts", () => {
    expect(defaultArguments(item())).toEqual([
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "warning",
      "-re",
      "-ss",
      "12.345",
      "-i",
      "C:/media/My Movie.mkv",
      "-t",
      "67.890",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0",
      "-abort_on",
      "empty_output_stream",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-g",
      "30",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-vf",
      `scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,${CUT_OFF_TAIL}`,
      "-af",
      "apad=pad_dur=3.5",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-streamid",
      "0:256",
      "-streamid",
      "1:257",
      "-mpegts_start_pid",
      "256",
      "-mpegts_pmt_start_pid",
      "4096",
      "-pes_payload_size",
      "0",
      "-f",
      "mpegts",
      "pipe:1",
    ]);
  });

  it("synthesizes one stereo audio stream for silent media at the stable audio PID", () => {
    const args = defaultArguments(item({ hasAudio: false }));

    expect(args).toEqual(
      expect.arrayContaining([
        "-f",
        "lavfi",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=48000",
        "-map",
        "1:a:0",
        "-streamid",
        "1:257",
      ]),
    );
    expect(args).not.toContain("0:a:0?");
  });

  it("renders black video for media without a video stream", () => {
    const args = defaultArguments(item({ hasVideo: false }));

    expect(args.slice(args.indexOf("C:/media/My Movie.mkv") + 1)).toEqual(
      expect.arrayContaining([
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=1920x1080:r=30",
      ]),
    );
    expect(mappedStreams(args)).toEqual(["1:v:0", "0:a:0"]);
    expect(args).toEqual(expect.arrayContaining(["-streamid", "0:256"]));
  });

  it("synthesizes both streams for media with neither audio nor video", () => {
    const args = defaultArguments(item({ hasAudio: false, hasVideo: false }));

    expect(lavfiSources(args)).toEqual([
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "color=c=black:s=1920x1080:r=30",
    ]);
    expect(mappedStreams(args)).toEqual(["2:v:0", "1:a:0"]);
  });

  it("drops encoder lookahead from a session's first program when it has nothing to burst", () => {
    const first = defaultArguments(item({ mediaOffsetMs: 0 }), {
      startsSession: true,
    });
    const libx264 = first.indexOf("libx264");

    // Sliced threads fall behind real time on a busy machine (ADR 0018).
    expect(first.slice(libx264 + 1, libx264 + 9)).toEqual([
      "-preset",
      "medium",
      "-crf",
      "23",
      "-tune",
      "zerolatency",
      "-x264-params",
      "sliced-threads=0",
    ]);
    expect(defaultArguments(item(), { startsSession: false })).toEqual(
      defaultArguments(item()),
    );
  });

  it("starts a session's first program the join backlog early and bursts it", () => {
    const args = defaultArguments(item({ mediaOffsetMs: 62_345 }), {
      startsSession: true,
    });

    expect(args.slice(4, 10)).toEqual([
      "-re",
      "-readrate_initial_burst",
      "10.000",
      "-ss",
      "52.345",
      "-i",
    ]);
    // The output runs the backlog longer, so it still ends at the boundary.
    expect(args[args.indexOf("-map") - 1]).toBe("77.890");
    // The tune waits on the burst, so it encodes fast, keeping lookahead.
    const libx264 = args.indexOf("libx264");
    expect(args.slice(libx264 + 1, libx264 + 5)).toEqual([
      "-preset",
      "veryfast",
      "-crf",
      "23",
    ]);
    expect(args).not.toContain("zerolatency");
  });

  it("bursts no further back than the start of the media", () => {
    const args = defaultArguments(item({ mediaOffsetMs: 4_000 }), {
      startsSession: true,
    });

    expect(args.slice(4, 9)).toEqual([
      "-re",
      "-readrate_initial_burst",
      "4.000",
      "-ss",
      "0.000",
    ]);
    expect(args[args.indexOf("-map") - 1]).toBe("71.890");
  });

  it("bursts no further back than where a segment after a break begins", () => {
    const joined = (mediaOffsetMs: number) =>
      defaultArguments(item({ startOffsetMs: 60_000, mediaOffsetMs }), {
        startsSession: true,
      });

    expect(valueOf(joined(62_000), "-ss")).toBe("60.000");
    expect(valueOf(joined(62_000), "-readrate_initial_burst")).toBe("2.000");
    expect(valueOf(joined(75_000), "-ss")).toBe("65.000");
    expect(valueOf(joined(60_000), "-ss")).toBe("60.000");
  });

  it.each([
    { name: "a full lead", leadMs: 3_000, burst: undefined },
    { name: "a lead a timer's jitter short", leadMs: 2_990, burst: "0.510" },
    { name: "a short lead", leadMs: 1_000, burst: "2.500" },
    { name: "no lead", leadMs: 0, burst: "3.500" },
    { name: "a start after its airtime", leadMs: -800, burst: "4.300" },
  ])(
    "reads ahead by what $name does not cover of its startup",
    ({ leadMs, burst }) => {
      const args = defaultArguments(item(), { leadMs });

      expect(args.includes("-readrate_initial_burst")).toBe(
        burst !== undefined,
      );
      if (burst !== undefined) {
        expect(valueOf(args, "-readrate_initial_burst")).toBe(burst);
      }
      // It reads the same media sooner, never more of it or from elsewhere.
      expect(valueOf(args, "-ss")).toBe("12.345");
      expect(args[args.indexOf("-map") - 1]).toBe("67.890");
    },
  );

  it("reads a session's first program ahead on top of its backlog, and less without lookahead", () => {
    const tuned = { startsSession: true, leadMs: 0 };
    const joined = defaultArguments(item({ mediaOffsetMs: 62_345 }), tuned);
    const atStart = defaultArguments(item({ mediaOffsetMs: 0 }), tuned);

    expect(valueOf(joined, "-readrate_initial_burst")).toBe("13.500");
    // The backlog alone decides where it starts and how long it runs.
    expect(valueOf(joined, "-ss")).toBe("52.345");
    expect(joined[joined.indexOf("-map") - 1]).toBe("77.890");
    expect(valueOf(atStart, "-readrate_initial_burst")).toBe("1.500");
    expect(atStart).toContain("zerolatency");
  });

  it("lets any program make up lost time at once where FFmpeg limits it", () => {
    for (const options of [{ startsSession: true, leadMs: 0 }, {}]) {
      const args = defaultArguments(item(), {
        ...options,
        hasCatchUpRate: true,
      });

      expect(args.slice(4, 7)).toEqual(["-re", "-readrate_catchup", "1000"]);
      // An FFmpeg that does not know the option would refuse the command.
      expect(defaultArguments(item(), options)).toEqual(args.toSpliced(5, 2));
    }
  });

  it("never reads a program with a black tail ahead, which its real-time filter would undo", () => {
    expect(
      defaultArguments(item({ blackTailMs: 6_500 }), { leadMs: 0 }),
    ).not.toContain("-readrate_initial_burst");
  });

  it("starts a first program at its offset with no backlog when there is nothing before it or it has a black tail", () => {
    for (const first of [
      item({ mediaOffsetMs: 0 }),
      item({ playDurationMs: 4_000, blackTailMs: 6_500 }),
    ]) {
      const args = defaultArguments(first, { startsSession: true });

      expect(args).not.toContain("-readrate_initial_burst");
      expect(args[args.indexOf("-ss") + 1]).toBe(
        (first.mediaOffsetMs / 1_000).toFixed(3),
      );
    }
  });

  it("reads only the media span and extends the output with a black tail", () => {
    const args = defaultArguments(
      item({ playDurationMs: 4_000, blackTailMs: 6_500 }),
    );

    expect(args.slice(4, 11)).toEqual([
      "-re",
      "-ss",
      "12.345",
      "-t",
      "4.000",
      "-i",
      "C:/media/My Movie.mkv",
    ]);
    expect(args).toEqual(expect.arrayContaining(["-t", "10.500"]));
    const libx264 = args.indexOf("libx264");
    expect(args.slice(libx264 + 1, libx264 + 9)).toEqual([
      "-preset",
      "medium",
      "-crf",
      "23",
      "-tune",
      "zerolatency",
      "-x264-params",
      "sliced-threads=0",
    ]);
    expect(args[args.indexOf("-vf") + 1]).toBe(
      "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1," +
        "tpad=stop_mode=add:stop=-1:color=black",
    );
    expect(args[args.indexOf("-af") + 1]).toBe("apad,arealtime");
  });

  it("paces synthesized silence through a black tail without padding it", () => {
    const args = defaultArguments(
      item({ hasAudio: false, playDurationMs: 4_000, blackTailMs: 6_500 }),
    );

    expect(args[args.indexOf("-af") + 1]).toBe("arealtime");
    expect(args).toEqual(expect.arrayContaining(["-map", "1:a:0"]));
  });

  it("fills the airtime a cut-off file leaves with its last frame and silence", () => {
    const args = defaultArguments(item());

    expect(args[args.indexOf("-vf") + 1]).toMatch(
      new RegExp(`,${CUT_OFF_TAIL}$`),
    );
    expect(args[args.indexOf("-af") + 1]).toBe("apad=pad_dur=3.5");
    // The airtime still ends it, so a file that lasts adds nothing.
    expect(args.filter((arg) => arg === "-t")).toHaveLength(1);
    // Silence made for a file with no sound already lasts.
    expect(defaultArguments(item({ hasAudio: false }))).not.toContain("-af");
  });

  it.each([
    {
      kind: "sound",
      planned: item({ hasAudio: false }),
      filter: "-vf",
      trim: "trim",
    },
    {
      kind: "picture",
      planned: item({ hasVideo: false }),
      filter: "-af",
      trim: "atrim",
    },
  ])(
    "ends $kind generated for a file that lacks it with that file, held to its airtime",
    ({ planned, filter, trim }) => {
      const args = defaultArguments(planned);
      expect(args).toContain("-shortest");
      // A limit on both would cost a whole file its last frame.
      expect(args).not.toContain("-t");
      expect(args[args.indexOf(filter) + 1]).toMatch(
        new RegExp(`,${trim}=duration=67\\.890$`),
      );

      // A black tail runs on past the file, to the end of the airtime.
      const tail = defaultArguments({ ...planned, blackTailMs: 5_000 });
      expect(tail).not.toContain("-shortest");
      expect(defaultArguments(item())).not.toContain("-shortest");
    },
  );

  it("fails a file cut off before the item starts in it, so a card airs instead", () => {
    expect(defaultArguments(item())).toEqual(
      expect.arrayContaining(["-abort_on", "empty_output_stream"]),
    );
  });

  it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid black tail %s before process creation",
    (blackTailMs) => {
      expect(() => defaultArguments(item({ blackTailMs }))).toThrowError(
        expect.objectContaining<Partial<SignalError>>({
          code: "invalid_playout_item",
          details: { field: "blackTailMs" },
        }),
      );
    },
  );

  it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid media offset %s before process creation",
    (mediaOffsetMs) => {
      expect(() => defaultArguments(item({ mediaOffsetMs }))).toThrowError(
        expect.objectContaining<Partial<SignalError>>({
          code: "invalid_playout_item",
          details: { field: "mediaOffsetMs" },
        }),
      );
    },
  );

  it.each([NaN, Infinity, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid play duration %s before process creation",
    (playDurationMs) => {
      expect(() => defaultArguments(item({ playDurationMs }))).toThrowError(
        expect.objectContaining<Partial<SignalError>>({
          code: "invalid_playout_item",
          details: { field: "playDurationMs" },
        }),
      );
    },
  );

  it.each([undefined, null, 0, "yes"])(
    "rejects invalid video-presence metadata %s before process creation",
    (hasVideo) => {
      expect(() =>
        defaultArguments(
          item({ hasVideo } as unknown as Partial<ProgramSignalItem>),
        ),
      ).toThrowError(
        expect.objectContaining<Partial<SignalError>>({
          code: "invalid_playout_item",
          details: { field: "hasVideo" },
        }),
      );
    },
  );

  it.each([undefined, null, 0, "yes"])(
    "rejects invalid audio-presence metadata %s before process creation",
    (hasAudio) => {
      expect(() =>
        defaultArguments(
          item({ hasAudio } as unknown as Partial<ProgramSignalItem>),
        ),
      ).toThrowError(
        expect.objectContaining<Partial<SignalError>>({
          code: "invalid_playout_item",
          details: { field: "hasAudio" },
        }),
      );
    },
  );
});

describe("buildFfmpegArguments: off-air time", () => {
  const offAir = (
    overrides: Partial<OffAirSignalItem> = {},
  ): OffAirSignalItem => offAirSignalItem({ airtimeMs: 900_000, ...overrides });

  it("renders black video with the message over silence for exactly its airtime, with no media input", () => {
    expect(defaultArguments(offAir())).toEqual([
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "warning",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=1920x1080:r=30",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-t",
      "900.000",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "23",
      "-tune",
      "zerolatency",
      "-x264-params",
      "sliced-threads=0",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-g",
      "30",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-vf",
      "drawtext=text=Programming resumes at 8\\\\:00 PM:expansion=none:fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2",
      // Generated sources are unpaced; pacing the audio holds the video too.
      "-af",
      "arealtime",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-streamid",
      "0:256",
      "-streamid",
      "1:257",
      "-mpegts_start_pid",
      "256",
      "-mpegts_pmt_start_pid",
      "4096",
      "-pes_payload_size",
      "0",
      "-f",
      "mpegts",
      "pipe:1",
    ]);
  });

  it("escapes what the filter options or the filtergraph would read as syntax, leaving % literal", () => {
    const args = defaultArguments(
      offAir({ message: "It's 50%: a\\b, [c]; d" }),
    );

    // Option level: \ ' : gain a backslash; then filtergraph level: \ ' [ ] , ;
    expect(args[args.indexOf("-vf") + 1]).toMatch(
      /^drawtext=text=It\\\\\\'s 50%\\\\: a\\\\\\\\b\\, \\\[c\\\]\\; d:expansion=none:/,
    );
  });

  it("names a configured font file, escaped like the message", () => {
    const args = defaultArguments(offAir(), {
      fontFile: "C:/Windows/Fonts/arial.ttf",
    });

    expect(args[args.indexOf("-vf") + 1]).toContain(
      ":fontfile=C\\\\:/Windows/Fonts/arial.ttf:",
    );
  });

  it.each([
    { name: "a zero airtime", overrides: { airtimeMs: 0 }, field: "airtimeMs" },
    { name: "an empty message", overrides: { message: "" }, field: "message" },
  ])("refuses $name", ({ overrides, field }) => {
    expect(() => defaultArguments(offAir(overrides))).toThrow(
      expect.objectContaining({
        code: "invalid_playout_item",
        details: { field },
      }),
    );
  });
});

describe("buildFfmpegArguments: packaging plan", () => {
  it("encodes at the plan's canvas, rate, preset, and quality with one keyframe a second", () => {
    const args = buildFfmpegArguments(item(), smallFilmPlan());

    expect(args.slice(args.indexOf("-c:v"), args.indexOf("-c:a"))).toEqual([
      ...["-c:v", "libx264", "-preset", "slow", "-crf", "20"],
      ...["-pix_fmt", "yuv420p"],
      ...["-r", "24000/1001", "-g", "24", "-keyint_min", "24"],
      ...["-sc_threshold", "0"],
      "-vf",
      `scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1,${CUT_OFF_TAIL}`,
      ...["-af", "apad=pad_dur=3.5"],
    ]);
  });

  it.each([
    { frameRate: { num: 30_000, den: 1_001 }, rate: "30000/1001", gop: "30" },
    { frameRate: { num: 60, den: 1 }, rate: "60", gop: "60" },
    { frameRate: { num: 25, den: 2 }, rate: "25/2", gop: "13" },
  ])("writes $rate fps exactly, with a $gop-frame GOP", (expected) => {
    const args = buildFfmpegArguments(
      item(),
      packagingPlan({ frameRate: expected.frameRate }),
    );

    expect(valueOf(args, "-r")).toBe(expected.rate);
    expect(valueOf(args, "-g")).toBe(expected.gop);
    expect(valueOf(args, "-keyint_min")).toBe(expected.gop);
  });

  it("deinterlaces before any scale", () => {
    const args = buildFfmpegArguments(
      item({
        sourceFacts: factsWith({ sampleAspectRatio: { num: 32, den: 27 } }),
      }),
      packagingPlan({
        canvas: { width: 854, height: 480 },
        deinterlace: true,
      }),
    );

    // Non-square pixels are made square before the fit, which ignores them.
    expect(valueOf(args, "-vf")).toBe(
      "bwdif=mode=send_frame,scale=iw*sar:ih," +
        `scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2,setsar=1,${CUT_OFF_TAIL}`,
    );
  });

  it("crops stored pixels after deinterlacing and before making them square", () => {
    const args = buildFfmpegArguments(
      item({
        sourceFacts: factsWith({ sampleAspectRatio: { num: 32, den: 27 } }),
      }),
      packagingPlan({
        canvas: { width: 640, height: 480 },
        crop: { width: 540, height: 480 },
        deinterlace: true,
      }),
    );

    expect(valueOf(args, "-vf")).toBe(
      "bwdif=mode=send_frame,crop=min(iw\\,540):min(ih\\,480),scale=iw*sar:ih," +
        `scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1,${CUT_OFF_TAIL}`,
    );
  });

  it.each([{ num: 1, den: 1 }, null])(
    "scales once when the pixels are square or unstated (%o)",
    (sampleAspectRatio) => {
      const args = buildFfmpegArguments(
        item({ sourceFacts: factsWith({ sampleAspectRatio }) }),
        packagingPlan({ canvas: { width: 720, height: 480 } }),
      );

      expect(valueOf(args, "-vf")).toBe(
        `scale=720:480:force_original_aspect_ratio=decrease,pad=720:480:(ow-iw)/2:(oh-ih)/2,setsar=1,${CUT_OFF_TAIL}`,
      );
    },
  );

  it("keeps a black tail and an audio-only item's picture on the plan's canvas and rate", () => {
    const tail = buildFfmpegArguments(
      item({ playDurationMs: 4_000, blackTailMs: 6_500 }),
      smallFilmPlan(),
    );
    const audioOnly = buildFfmpegArguments(
      item({ hasVideo: false }),
      smallFilmPlan(),
    );

    expect(valueOf(tail, "-vf")).toBe(
      "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1," +
        "tpad=stop_mode=add:stop=-1:color=black",
    );
    expect(valueOf(tail, "-r")).toBe("24000/1001");
    expect(lavfiSources(audioOnly)).toEqual([
      "color=c=black:s=640x480:r=24000/1001",
    ]);
  });

  it("fits a clip inside its show's canvas with bars, through its held last frame or black tail", () => {
    const clip = item({
      sourceFacts: factsWith({ sampleAspectRatio: { num: 8, den: 9 } }),
      canvasSource: {
        sourceFacts: factsWith({
          width: 1920,
          height: 1080,
          frameRate: { num: 30_000, den: 1_001 },
        }),
        sourceHints: null,
      },
    });
    // Squared to 640x480, then scaled up to the canvas's height and barred.
    const fit =
      "scale=iw*sar:ih,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1";

    const atShowRate = `${fit},fps=30000/1001`;
    const whole = defaultArguments(clip);
    const short = defaultArguments({ ...clip, blackTailMs: 2_000 });

    expect(valueOf(whole, "-vf")).toBe(`${atShowRate},${CUT_OFF_TAIL}`);
    expect(valueOf(short, "-vf")).toBe(
      `${atShowRate},tpad=stop_mode=add:stop=-1:color=black`,
    );
    expect(valueOf(whole, "-r")).toBe("30000/1001");
    expect(valueOf(whole, "-g")).toBe("30");
  });

  it("moves only a clip's picture to the plan's rate, and only when its own differs", () => {
    const canvasSource = { sourceFacts: null, sourceHints: null };
    const filterOf = (
      frameRate: PackagingPlan["frameRate"] | null,
      overrides: Partial<ProgramSignalItem>,
      plan: Partial<PackagingPlan> = {},
    ) =>
      valueOf(
        buildFfmpegArguments(
          item({ sourceFacts: factsWith({ frameRate }), ...overrides }),
          smallFilmPlan(plan),
        ),
        "-vf",
      );

    for (const frameRate of [{ num: 30, den: 1 }, { num: 15, den: 1 }, null]) {
      expect(filterOf(frameRate, { canvasSource })).toContain(
        `setsar=1,fps=24000/1001,${CUT_OFF_TAIL}`,
      );
      expect(filterOf(frameRate, {})).not.toContain("fps=");
    }
    expect(
      filterOf({ num: 48_000, den: 2_002 }, { canvasSource }),
    ).not.toContain("fps=");
    expect(
      filterOf({ num: 30, den: 1 }, { canvasSource }, { video: VAAPI_VIDEO }),
    ).toContain(`setsar=1,fps=24000/1001,${CUT_OFF_TAIL},format=nv12,hwupload`);
  });

  it("draws a card on the plan's canvas with text sized to its width", () => {
    const args = buildFfmpegArguments(offAirSignalItem(), smallFilmPlan());

    expect(lavfiSources(args)[0]).toBe("color=c=black:s=640x480:r=24000/1001");
    expect(valueOf(args, "-vf")).toContain(":fontsize=21:");
    expect(valueOf(args, "-r")).toBe("24000/1001");
  });
});

const VAAPI_VIDEO = {
  encoder: "h264_vaapi",
  device: "/dev/dri/renderD129",
  qp: 22,
} as const;
const NVENC_VIDEO = { encoder: "h264_nvenc", preset: "p4", cq: 23 } as const;
const HARDWARE_VIDEOS = [VAAPI_VIDEO, NVENC_VIDEO];

/** The start of `smallFilmPlan`'s filter chain, which every encoder shares. */
const SMALL_FILM_FIT =
  "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1";

describe("buildFfmpegArguments: hardware encoders", () => {
  it("opens the graphics chip before the input and uploads each frame last for VAAPI, with no scaler of FFmpeg's own after it", () => {
    const args = buildFfmpegArguments(
      item(),
      smallFilmPlan({ video: VAAPI_VIDEO }),
    );

    expect(args.slice(0, args.indexOf("-ss"))).toEqual([
      ...["-hide_banner", "-nostdin", "-loglevel", "warning"],
      ...["-init_hw_device", "vaapi=va:/dev/dri/renderD129"],
      ...["-filter_hw_device", "va", "-re"],
    ]);
    expect(args.slice(args.indexOf("-c:v"), args.indexOf("-c:a"))).toEqual([
      ...["-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", "22"],
      ...["-noautoscale", "-r", "24000/1001", "-g", "24"],
      ...["-vf", `${SMALL_FILM_FIT},${CUT_OFF_TAIL},format=nv12,hwupload`],
      ...["-af", "apad=pad_dur=3.5"],
    ]);
  });

  it("gives NVENC frames in system memory and keyframes only where the GOP puts them", () => {
    const args = buildFfmpegArguments(
      item(),
      smallFilmPlan({ video: NVENC_VIDEO }),
    );

    expect(args.slice(0, 6)).toEqual([
      ...["-hide_banner", "-nostdin", "-loglevel", "warning", "-re", "-ss"],
    ]);
    expect(args.slice(args.indexOf("-c:v"), args.indexOf("-c:a"))).toEqual([
      ...["-c:v", "h264_nvenc", "-preset", "p4"],
      ...["-rc", "vbr", "-b:v", "0", "-cq", "23"],
      ...["-no-scenecut", "1", "-forced-idr", "1", "-pix_fmt", "yuv420p"],
      ...["-r", "24000/1001", "-g", "24", "-vf"],
      `${SMALL_FILM_FIT},${CUT_OFF_TAIL}`,
      ...["-af", "apad=pad_dur=3.5"],
    ]);
  });

  it("generates a black tail before the VAAPI upload", () => {
    const tail = item({ playDurationMs: 4_000, blackTailMs: 6_500 });

    expect(
      HARDWARE_VIDEOS.map((video) =>
        valueOf(buildFfmpegArguments(tail, smallFilmPlan({ video })), "-vf"),
      ),
    ).toEqual([
      `${SMALL_FILM_FIT},tpad=stop_mode=add:stop=-1:color=black,format=nv12,hwupload`,
      `${SMALL_FILM_FIT},tpad=stop_mode=add:stop=-1:color=black`,
    ]);
  });

  it("uploads the generated picture of audio-only media like any other", () => {
    const args = buildFfmpegArguments(
      item({ hasVideo: false }),
      smallFilmPlan({ video: VAAPI_VIDEO }),
    );

    expect(lavfiSources(args)).toEqual([
      "color=c=black:s=640x480:r=24000/1001",
    ]);
    expect(valueOf(args, "-vf")).toBe(
      `${SMALL_FILM_FIT},${CUT_OFF_TAIL},format=nv12,hwupload`,
    );
  });

  it.each(HARDWARE_VIDEOS)(
    "gives $encoder nothing only x264 understands, even where x264 drops its lookahead",
    (video) => {
      const plan = packagingPlan({ video });
      const commands = [
        buildFfmpegArguments(item({ mediaOffsetMs: 0 }), plan, {
          startsSession: true,
        }),
        buildFfmpegArguments(item({ blackTailMs: 5_000 }), plan),
      ];

      for (const args of commands) {
        for (const option of [
          ...["-crf", "-tune", "-x264-params", "-sc_threshold"],
        ]) {
          expect(args).not.toContain(option);
        }
      }
    },
  );

  it.each(HARDWARE_VIDEOS)(
    "keeps the join backlog burst of a session's first program on $encoder",
    (video) => {
      const args = buildFfmpegArguments(
        item({ mediaOffsetMs: 62_345 }),
        packagingPlan({ video }),
        { startsSession: true },
      );

      expect(valueOf(args, "-readrate_initial_burst")).toBe("10.000");
      expect(valueOf(args, "-ss")).toBe("52.345");
    },
  );
});

describe("buildFfmpegArguments: surround", () => {
  const SILENCE = "anullsrc=channel_layout=5.1:sample_rate=48000";
  const LAYOUT = "aformat=channel_layouts=5.1";

  it.each([
    {
      kind: "a program",
      planned: item(),
      sources: [],
      filter: `${LAYOUT},apad=pad_dur=3.5`,
    },
    {
      kind: "a program with no sound",
      planned: item({ hasAudio: false }),
      sources: [SILENCE],
      filter: LAYOUT,
    },
    {
      kind: "a black tail",
      planned: item({ blackTailMs: 5_000 }),
      sources: [],
      filter: `${LAYOUT},apad,arealtime`,
    },
    {
      kind: "a black tail after no sound",
      planned: item({ hasAudio: false, blackTailMs: 5_000 }),
      sources: [SILENCE],
      filter: `${LAYOUT},arealtime`,
    },
    {
      kind: "off_air",
      planned: offAirSignalItem(),
      sources: ["color=c=black:s=1920x1080:r=30", SILENCE],
      filter: `${LAYOUT},arealtime`,
    },
  ])("airs $kind in 5.1 on every encoder", ({ planned, sources, filter }) => {
    for (const video of [packagingPlan().video, ...HARDWARE_VIDEOS]) {
      const args = buildFfmpegArguments(
        planned,
        packagingPlan({
          video,
          audio: { codec: "aac", channels: 6, bitrate: "384k" },
        }),
      );

      expect(lavfiSources(args)).toEqual(sources);
      expect(
        args.slice(args.indexOf("-af"), args.indexOf("-streamid")),
      ).toEqual([
        ...["-af", filter, "-c:a", "aac", "-ar", "48000"],
        ...["-ac", "6", "-b:a", "384k"],
      ]);
    }
  });
});

describe("buildFfmpegArguments: gain", () => {
  const SURROUND = { codec: "aac", channels: 6, bitrate: "384k" } as const;
  const RAISE =
    "aresample=48000,compand=attacks=0:decays=0.05:points=-90/-83.5|-12.5/-6|-6/-6|0/0";

  it.each([
    ["lowers", -12.5, {}, {}, "volume=-12.5dB,apad=pad_dur=3.5"],
    [
      "raises, holding peaks down,",
      6.5,
      {},
      {},
      `aformat=sample_fmts=fltp:channel_layouts=stereo,${RAISE},apad=pad_dur=3.5`,
    ],
    [
      "raises in 5.1",
      6.5,
      {},
      { audio: SURROUND },
      `aformat=sample_fmts=fltp:channel_layouts=5.1,${RAISE},apad=pad_dur=3.5`,
    ],
    [
      "lowers in 5.1",
      -3,
      {},
      { audio: SURROUND },
      "aformat=channel_layouts=5.1,volume=-3dB,apad=pad_dur=3.5",
    ],
    [
      "lowers before a black tail",
      -3,
      { blackTailMs: 5_000 },
      {},
      "volume=-3dB,apad,arealtime",
    ],
  ])("%s the sound by the plan's gain", (_label, gainDb, known, plan, af) => {
    const args = buildFfmpegArguments(
      item(known),
      packagingPlan({ gainDb, ...plan }),
    );

    expect(valueOf(args, "-af")).toBe(af);
  });

  it("changes nothing else, and nothing at all without a gain", () => {
    const withGain = (gainDb: number) =>
      buildFfmpegArguments(item(), packagingPlan({ gainDb }));
    const plain = withGain(0);

    expect(valueOf(plain, "-af")).toBe("apad=pad_dur=3.5");
    expect(withGain(-3).map((arg) => arg.replace("volume=-3dB,", ""))).toEqual(
      plain,
    );
  });
});

describe("buildFfmpegArguments: sound packets", () => {
  it.each([
    { kind: "a program", planned: item() },
    { kind: "a program with no sound", planned: item({ hasAudio: false }) },
    { kind: "a program with no picture", planned: item({ hasVideo: false }) },
    { kind: "a black tail", planned: item({ blackTailMs: 5_000 }) },
    { kind: "off_air", planned: offAirSignalItem() },
  ])(
    "keeps the sound packets of $kind small on every encoder and layout",
    ({ planned }) => {
      const layouts: PackagingPlan["audio"][] = [
        packagingPlan().audio,
        { codec: "aac", channels: 6, bitrate: "384k" },
      ];
      for (const video of [packagingPlan().video, ...HARDWARE_VIDEOS]) {
        for (const audio of layouts) {
          for (const startsSession of [false, true]) {
            const args = buildFfmpegArguments(
              planned,
              packagingPlan({ video, audio }),
              { startsSession },
            );

            expect(valueOf(args, "-pes_payload_size")).toBe("0");
          }
        }
      }
    },
  );
});
