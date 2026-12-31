import { describe, expect, it } from "vitest";

import { generatedClip } from "../../testing/generated-clip.js";
import type { GeneratedClip } from "../contracts.js";
import { buildClipArguments } from "./clip-arguments.js";
import { MAX_LINE_CHARACTERS } from "./clip-picture.js";

const OUTPUT = "/data/branding/clip.mp4.partial";

const argumentsOf = (
  overrides: Partial<GeneratedClip> = {},
  fontFile?: string,
): string[] =>
  buildClipArguments(generatedClip(overrides), {
    outputFile: OUTPUT,
    fontFile,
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

  it.each([0, -1, 2.5, Number.NaN])("refuses a length of %s", (lengthMs) => {
    expect(() => argumentsOf({ lengthMs })).toThrow("lengthMs");
  });

  describe("background", () => {
    const FILL =
      "setparams=colorspace=bt709," +
      "scale=w=max(1920\\,2*round(1080*dar/2)):h=max(1080\\,2*round(1920/dar/2)):out_range=tv," +
      "crop=1920:1080,setsar=1,fps=30:start_time=0,format=yuv420p,drawtext=";
    const CONVERT =
      "scale=1920:1080:flags=neighbor:out_color_matrix=bt709," +
      "format=yuv420p,setparams=colorspace=bt709,drawtext=";

    it.each<[string, GeneratedClip["background"], string[], string]>([
      [
        "repeats a loop from its start",
        { kind: "loop", file: "/assets/rain.mp4" },
        ["-stream_loop", "-1", "-ss", "0", "-i", "/assets/rain.mp4"],
        FILL,
      ],
      [
        "starts a media file a tenth of the way in",
        { kind: "media", file: "/media/Show, [1].mkv", durationMs: 1_234_567 },
        ["-stream_loop", "-1", "-ss", "123.456", "-i", "/media/Show, [1].mkv"],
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
          "nullsrc=s=480x270:r=30,format=gray,geq=lum=16+random(1)*150",
        ],
        CONVERT,
      ],
    ])("%s", (_label, background, input, filter) => {
      const args = argumentsOf({ background });
      const start = args.indexOf("error") + 1;

      expect(args.slice(start, start + input.length)).toEqual(input);
      expect(valuesOf(args, "-vf")[0]?.startsWith(filter)).toBe(true);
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

    it("draws a line of the most characters an owner may type whole", () => {
      const line = "n".repeat(MAX_LINE_CHARACTERS);
      const [, row] = drawn(argumentsOf({ lines: [line] }));

      expect(row).toMatchObject({ text: line, fontSize: 40 });
      expect(drawn(argumentsOf({ lines: [`${line}n`] }))[1]?.text).toMatch(
        /^n+…$/,
      );
    });

    it("uses the font it is given, and else names none", () => {
      const filter = valuesOf(argumentsOf({}, "C:/Fonts/arial.ttf"), "-vf")[0];

      expect(filter).toContain(":fontfile=C\\\\:/Fonts/arial.ttf:");
      expect(valuesOf(argumentsOf(), "-vf")[0]).not.toContain("fontfile");
    });
  });
});
