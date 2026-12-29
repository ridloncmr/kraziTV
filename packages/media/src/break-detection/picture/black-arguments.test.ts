import { describe, expect, it } from "vitest";

import { buildWindowArguments } from "./black-arguments.js";

// The parts of the arguments that say which stretch is decoded and reported.
const stretch = (path: string, startMs: number, endMs: number) => {
  const args = buildWindowArguments(path, { startMs, endMs });
  const after = (option: string) => args[args.indexOf(option) + 1];
  return { seek: after("-ss"), length: after("-t"), filters: after("-vf") };
};

const FILTERS =
  "scale=320:-2,tpad=stop=1:color=white,blackdetect=d=0.1:pic_th=0.98:pix_th=0.05";

describe("buildWindowArguments", () => {
  it.each(["/media/Show.ts", "/media/Show.TS"])(
    "decodes %s from before the window and reports only the window",
    (path) => {
      expect(stretch(path, 298_500, 302_000)).toEqual({
        seek: "286.500",
        length: "15.500",
        filters: `trim=start=298.500:end=302.000,${FILTERS}`,
      });
    },
  );

  it("never seeks an MPEG-TS file to before its start", () => {
    expect(stretch("/media/Show.ts", 5_000, 8_500)).toEqual({
      seek: "0.000",
      length: "8.500",
      filters: `trim=start=5.000:end=8.500,${FILTERS}`,
    });
  });

  it.each(["/media/Show.mkv", "/media/Show.mp4", "/media.ts/Show"])(
    "decodes only the window of %s",
    (path) => {
      expect(stretch(path, 298_500, 302_000)).toEqual({
        seek: "298.500",
        length: "3.500",
        filters: FILTERS,
      });
    },
  );
});
