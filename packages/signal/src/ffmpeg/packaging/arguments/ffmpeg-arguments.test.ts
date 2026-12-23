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
  programSignalItem,
  type ProgramSignalItem,
} from "../../../testing/program-signal-item.js";
import { packagingPlan } from "../../../testing/packaging-plan.js";
import {
  buildFfmpegArguments,
  buildStandInArguments,
} from "./ffmpeg-arguments.js";

type FillerItem = Extract<SignalPlayoutItem, { kind: "filler" }>;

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
  options: { startsSession?: boolean; fontFile?: string } = {},
): readonly string[] =>
  buildFfmpegArguments(
    planned,
    planPackaging(planned, {
      profile: DEFAULT_BROADCAST_PROFILE,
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
      "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1",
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

  it("starts a first program at its offset with no burst when there is nothing before it or it has a black tail", () => {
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

  it("leaves the command unchanged when media covers its airtime", () => {
    const args = defaultArguments(item());

    expect(args).not.toContain("-af");
    expect(args.filter((arg) => arg === "-t")).toHaveLength(1);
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

describe("buildFfmpegArguments: filler", () => {
  const filler = (overrides: Partial<FillerItem> = {}): FillerItem => ({
    kind: "filler",
    channelId: "channel-1",
    message: "Programming resumes at 8:00 PM",
    airtimeMs: 900_000,
    ...overrides,
  });

  it("renders black video with the message over silence for exactly its airtime, with no media input", () => {
    expect(defaultArguments(filler())).toEqual([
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
      "-f",
      "mpegts",
      "pipe:1",
    ]);
  });

  it("escapes what the filter options or the filtergraph would read as syntax, leaving % literal", () => {
    const args = defaultArguments(
      filler({ message: "It's 50%: a\\b, [c]; d" }),
    );

    // Option level: \ ' : gain a backslash; then filtergraph level: \ ' [ ] , ;
    expect(args[args.indexOf("-vf") + 1]).toMatch(
      /^drawtext=text=It\\\\\\'s 50%\\\\: a\\\\\\\\b\\, \\\[c\\\]\\; d:expansion=none:/,
    );
  });

  it("names a configured font file, escaped like the message", () => {
    const args = defaultArguments(filler(), {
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
    expect(() => defaultArguments(filler(overrides))).toThrow(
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
      "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1",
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
        "scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2,setsar=1",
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
        "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1",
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
        "scale=720:480:force_original_aspect_ratio=decrease,pad=720:480:(ow-iw)/2:(oh-ih)/2,setsar=1",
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

  it("draws a card on the plan's canvas with text sized to its width", () => {
    const args = buildFfmpegArguments(
      {
        kind: "filler",
        channelId: "channel-1",
        message: "Programming resumes at 8:00 PM",
        airtimeMs: 60_000,
      },
      smallFilmPlan(),
    );

    expect(lavfiSources(args)[0]).toBe("color=c=black:s=640x480:r=24000/1001");
    expect(valueOf(args, "-vf")).toContain(":fontsize=21:");
    expect(valueOf(args, "-r")).toBe("24000/1001");
  });
});

describe("buildStandInArguments", () => {
  it("airs filler's offline card for the failed item's whole airtime", () => {
    const options = { fontFile: "/fonts/DejaVuSans.ttf" };

    // Media and black tail together: the next commit truncates the rest.
    expect(
      buildStandInArguments(
        item({ mediaOffsetMs: 5_000, playDurationMs: 1_500, blackTailMs: 250 }),
        smallFilmPlan(),
        options,
      ),
    ).toEqual(
      buildFfmpegArguments(
        {
          kind: "filler",
          channelId: "channel-1",
          message: "Programming offline",
          airtimeMs: 1_750,
        },
        smallFilmPlan(),
        options,
      ),
    );
    const filler: FillerItem = {
      kind: "filler",
      channelId: "channel-1",
      message: "Programming resumes at 8:00 PM",
      airtimeMs: 4_000,
    };
    expect(buildStandInArguments(filler, smallFilmPlan(), options)).toEqual(
      buildFfmpegArguments(
        { ...filler, message: "Programming offline" },
        smallFilmPlan(),
        options,
      ),
    );
  });

  it("never reads the failed item's media", () => {
    expect(
      buildStandInArguments(item(), packagingPlan()).join(" "),
    ).not.toContain("My Movie");
  });
});
