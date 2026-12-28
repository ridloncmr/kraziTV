import { describe, expect, it } from "vitest";

import {
  buildClipArguments,
  buildFrameArguments,
} from "./preview-arguments.js";

// The value that follows an option.
const after = (args: string[], option: string) =>
  args[args.indexOf(option) + 1];

describe("buildFrameArguments", () => {
  it("takes one frame from the instant on, fitted to the dialog in square pixels", () => {
    const args = buildFrameArguments("/media/Show.mkv", 299_250);

    expect(after(args, "-ss")).toBe("299.250");
    expect(after(args, "-frames:v")).toBe("1");
    expect(after(args, "-vf")).toBe(
      "scale=w='trunc(min(min(640,480*dar),iw*sar)/2)*2':h='trunc(ow/dar/2)*2'," +
        "setsar=1,format=yuvj420p",
    );
  });

  it("decodes an MPEG-TS file from before the instant and drops what comes first", () => {
    const args = buildFrameArguments("/media/Show.ts", 299_250);

    expect(after(args, "-ss")).toBe("287.250");
    expect(after(args, "-vf")).toMatch(/^trim=start=299\.250:/);
  });
});

describe("buildClipArguments", () => {
  const STRETCH = { startMs: 294_250, endMs: 304_250 };

  it("moves the picture and sound of a stretch back to zero together", () => {
    const args = buildClipArguments("/media/Show.mkv", STRETCH);

    expect(after(args, "-ss")).toBe("294.250");
    expect(after(args, "-t")).toBe("10.000");
    expect(after(args, "-vf")).toMatch(/^setpts=PTS-294\.250\/TB,scale=/);
    expect(after(args, "-af")).toBe("asetpts=PTS-294.250/TB");
  });

  it("keeps only the stretch of an MPEG-TS file's picture and sound", () => {
    const args = buildClipArguments("/media/Show.ts", STRETCH);

    expect(after(args, "-ss")).toBe("282.250");
    expect(after(args, "-t")).toBe("22.000");
    expect(after(args, "-vf")).toMatch(
      /^trim=start=294\.250:end=304\.250,setpts=PTS-294\.250\/TB,/,
    );
    expect(after(args, "-af")).toBe(
      "atrim=start=294.250:end=304.250,asetpts=PTS-294.250/TB",
    );
  });

  it("does not need the file to have sound", () => {
    expect(buildClipArguments("/media/Show.mkv", STRETCH)).toContain("0:a:0?");
  });
});
