import { describe, expect, it } from "vitest";

import { generatedClip } from "../../testing/generated-clip.js";
import type { GeneratedClip } from "../contracts.js";
import {
  buildClipArguments,
  buildLoudnessArguments,
} from "./clip-arguments.js";
import { MAX_LINE_CHARACTERS } from "./clip-picture.js";

const OUTPUT = "/data/branding/clip.mp4.partial";

const argumentsOf = (
  overrides: Partial<GeneratedClip> = {},
  options: { fontFile?: string; gainDb?: number } = {},
): string[] =>
  buildClipArguments(generatedClip(overrides), {
    outputFile: OUTPUT,
    gainDb: 0,
    ...options,
  });

/** Every value given to an option, in order. */
const valuesOf = (args: readonly string[], option: string): string[] =>
  args.flatMap((arg, index) => (args[index - 1] === option ? [arg] : []));

/** The words drawn, as FFmpeg is given them, with each one's font size. */
const drawn = (args: readonly string[]) =>
  [
    ...(valuesOf(args, "-vf")[0] ?? "").matchAll(
      /drawtext=text=(.*?):expansion=none.*?:fontsize=(\d+):.*?:y=(\d+)-text_h\/2/g,
    ),
  ].map(([, text, fontSize, middle]) => ({
    text,
    fontSize: Number(fontSize),
    middle: Number(middle),
  }));

describe("buildClipArguments", () => {
  it("writes an MP4 of exactly the length asked, with one picture and one stereo sound", () => {
    const args = argumentsOf({ lengthMs: 3_333 });

    expect(valuesOf(args, "-t")).toEqual(["3.333"]);
    expect(valuesOf(args, "-map")).toEqual(["0:V:0", "1:a:0"]);
    expect(valuesOf(args, "-c:v")).toEqual(["libx264"]);
    expect(valuesOf(args, "-c:a")).toEqual(["aac"]);
    expect(valuesOf(args, "-ac")).toEqual(["2"]);
    expect(valuesOf(args, "-f").at(-1)).toBe("mp4");
    expect(args.slice(-2)).toEqual(["-y", OUTPUT]);
  });

  it("makes the same clip and keeps nothing of it when given no file", () => {
    const clip = generatedClip();
    const kept = buildClipArguments(clip, { outputFile: OUTPUT, gainDb: 0 });
    const args = buildClipArguments(clip, { outputFile: null, gainDb: 0 });

    expect(args.slice(-3)).toEqual(["-f", "null", "-"]);
    expect(args.slice(0, -3)).toEqual(kept.slice(0, -6));
  });

  it.each([0, -1, 2.5, Number.NaN])("refuses a length of %s", (lengthMs) => {
    expect(() => argumentsOf({ lengthMs })).toThrow("lengthMs");
  });

  describe("background", () => {
    const FILL =
      "setparams=colorspace=bt709," +
      "scale=w=max(1920\\,2*round(1080*dar/2)):h=max(1080\\,2*round(1920/dar/2)):out_range=tv," +
      "crop=1920:1080,setsar=1,fps=30:start_time=0,tpad=stop_mode=clone:stop=-1,format=yuv420p,drawtext=";
    const CONVERT =
      "scale=1920:1080:flags=neighbor:out_color_matrix=bt709," +
      "format=yuv420p,setparams=colorspace=bt709,drawtext=";

    it.each<[string, GeneratedClip["background"], string[], string]>([
      [
        "repeats a loop from its start",
        { kind: "loop", file: "/assets/rain.mp4" },
        ["-stream_loop", "4", "-ss", "0", "-i", "/assets/rain.mp4"],
        FILL,
      ],
      [
        "starts a media file a tenth of the way in",
        {
          kind: "media",
          file: "/media/Show, [1].mkv",
          durationMs: 1_234_567,
          frame: null,
        },
        [
          "-stream_loop",
          "0",
          "-ss",
          "123.456",
          "-t",
          "5",
          "-i",
          "/media/Show, [1].mkv",
        ],
        FILL,
      ],
      [
        "makes a plain color in RGB",
        { kind: "color", color: "#1a2b3c" },
        ["-f", "lavfi", "-i", "color=c=#1a2b3c:s=1920x1080:r=30,format=gbrp"],
        CONVERT,
      ],
      [
        "makes static in gray",
        { kind: "static" },
        [
          ...["-f", "lavfi", "-i"],
          "nullsrc=s=480x270:r=30,format=gray,geq=lum=16+150*mod(abs(sin(X*12.9898+Y*78.233+N*37.719))*43758.5453\\,1)",
        ],
        CONVERT,
      ],
    ])("%s", (_label, background, input, filter) => {
      const args = argumentsOf({ background });
      const start = args.indexOf("error") + 1;

      expect(args.slice(start, start + input.length)).toEqual(input);
      expect(valuesOf(args, "-vf")[0]?.startsWith(filter)).toBe(true);
    });

    it.each([
      ["long enough", 6_000, "0"],
      ["a little too short", 5_000, "1"],
      ["much shorter", 2_000, "2"],
      ["of no known length", 0, "4"],
    ])(
      "repeats a media file %s only as often as the clip needs",
      (_label, durationMs, repeats) => {
        const args = argumentsOf({
          background: {
            kind: "media",
            file: "/a.mkv",
            durationMs,
            frame: null,
          },
        });

        expect(valuesOf(args, "-stream_loop")).toEqual([repeats]);
      },
    );

    it("converts a small media file's color, which is BT.601", () => {
      const filterFor = (width: number, height: number) =>
        valuesOf(
          argumentsOf({
            background: {
              kind: "media",
              file: "/media/a.mkv",
              durationMs: 60_000,
              frame: { width, height },
            },
          }),
          "-vf",
        )[0];

      expect(filterFor(720, 576)).toMatch(
        /^scale=[^,]*\\,.*:out_range=tv:out_color_matrix=bt709,crop=.*,format=yuv420p,setparams=colorspace=bt709,drawtext=/,
      );
      expect(filterFor(1_280, 536)?.startsWith(FILL)).toBe(true);
    });

    it("reads a color as text, never as more filters", () => {
      const args = argumentsOf({
        background: { kind: "color", color: "red,movie=/etc/passwd" },
      });

      expect(valuesOf(args, "-i")[0]).toContain("c=red\\,movie=/etc/passwd:s=");
    });
  });

  describe("music", () => {
    it("is silence when there is none", () => {
      const args = argumentsOf();

      expect(valuesOf(args, "-i")[1]).toBe(
        "anullsrc=channel_layout=stereo:sample_rate=48000",
      );
      expect(args).not.toContain("-af");
    });

    it("plays a file from its start, as long as the clip, and fades out at its end", () => {
      const args = argumentsOf({ musicFile: "/music/bed.m4a" });

      expect(valuesOf(args, "-i")[1]).toBe("/music/bed.m4a");
      expect(valuesOf(args, "-af")).toEqual([
        "aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000," +
          "asetpts=PTS-STARTPTS,apad,atrim=duration=5,afade=t=out:st=4.5:d=0.5",
      ]);
    });
  });

  describe("loudness", () => {
    it("levels the music last, as every clip on the air is", () => {
      const filters = valuesOf(
        argumentsOf({ musicFile: "/music/bed.m4a" }, { gainDb: -6.5 }),
        "-af",
      )[0];

      expect(filters?.endsWith(":d=0.5,volume=-6.5dB")).toBe(true);
    });

    it("measures exactly what the clip plays", () => {
      const played = valuesOf(
        argumentsOf({ musicFile: "/music/bed.m4a" }),
        "-af",
      )[0];
      const args = buildLoudnessArguments("/music/bed.m4a", 5_000);

      expect(valuesOf(args, "-i")).toEqual(["/music/bed.m4a"]);
      expect(valuesOf(args, "-af")).toEqual([
        `${played},ebur128=framelog=quiet:peak=sample`,
      ]);
      expect(args.slice(-3)).toEqual(["-f", "null", "-"]);
    });
  });

  describe("logo", () => {
    it("is drawn in the place of the name, over the background and under the lines", () => {
      const args = argumentsOf({ logoFile: "/data/100%d/a:b.png" });
      const filter = valuesOf(args, "-vf")[0] ?? "";

      expect(filter).toMatch(
        /^\[in\]scale=1920:1080:.*\[picture\];movie=.*\[picture\]\[logo\]overlay=x=\(W-w\)\/2:y=478-h\/2,drawtext=/,
      );
      expect(filter).toContain(
        "movie=/data/100%d/a\\\\:b.png:format_name=png_pipe,",
      );
      expect(drawn(args)).toEqual([
        {
          text: expect.stringContaining("right back"),
          fontSize: 88,
          middle: 720,
        },
      ]);
    });
  });

  describe("words", () => {
    it("draws the name large over the lines, around the middle of the frame", () => {
      const rows = drawn(
        argumentsOf({ name: "Comedy", lines: ["One", "Two"] }),
      );

      expect(rows).toEqual([
        { text: "Comedy", fontSize: 150, middle: 416 },
        { text: "One", fontSize: 88, middle: 571 },
        { text: "Two", fontSize: 88, middle: 695 },
      ]);
    });

    it("leaves no room for an empty line, and draws none", () => {
      expect(
        drawn(argumentsOf({ name: "Comedy", lines: ["", " \n"] })),
      ).toEqual([{ text: "Comedy", fontSize: 150, middle: 540 }]);
    });

    it("draws nothing at all when there are no words", () => {
      const args = argumentsOf({ name: "", lines: [] });

      expect(valuesOf(args, "-vf")[0]).not.toContain("drawtext");
    });

    it("escapes every character the filter syntax treats specially", () => {
      const [, row] = drawn(argumentsOf({ lines: ["a\\b'c:d,e;f[g]h%{i}=#"] }));

      expect(row?.text).toBe("a\\\\\\\\b\\\\\\'c\\\\:d\\,e\\;f\\[g\\]h%{i}=#");
    });

    it.each([
      "Stay right where you are, more classic comedy is coming next",
      "We will be right back after these messages, so do not move.",
      "Welcome Home To Saturday Morning Cartoons With Mom And Micky",
      "The Wednesday Night Mystery Movie Marathon Will Return Soon!",
    ])(
      "draws an ordinary line as long as an owner may type whole: %s",
      (line) => {
        const [, row] = drawn(argumentsOf({ lines: [line] }));

        expect(line.length).toBeGreaterThanOrEqual(MAX_LINE_CHARACTERS - 1);
        expect(row?.text?.replaceAll("\\", "")).toBe(line);
      },
    );

    it("cuts a line that long short when it is all in capitals", () => {
      const [, row] = drawn(
        argumentsOf({ lines: ["M".repeat(MAX_LINE_CHARACTERS)] }),
      );

      expect(row).toMatchObject({
        text: expect.stringMatching(/^M+…$/),
        fontSize: 36,
      });
    });

    it("uses the font it is given, and else names none", () => {
      const filter = valuesOf(
        argumentsOf({}, { fontFile: "C:/Fonts/arial.ttf" }),
        "-vf",
      )[0];

      expect(filter).toContain(":fontfile=C\\\\:/Fonts/arial.ttf:");
      expect(valuesOf(argumentsOf(), "-vf")[0]).not.toContain("fontfile");
    });
  });
});
