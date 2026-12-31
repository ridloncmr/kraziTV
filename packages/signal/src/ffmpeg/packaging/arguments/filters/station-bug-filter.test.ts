import { describe, expect, it } from "vitest";

import type {
  PackagingPlan,
  PlannedBug,
  StationBug,
} from "../../../../krazi-morph/contracts.js";
import { packagingPlan } from "../../../../testing/packaging-plan.js";
import {
  programSignalItem,
  type ProgramSignalItem,
} from "../../../../testing/program-signal-item.js";
import { buildFfmpegArguments } from "../ffmpeg-arguments.js";

const STATION_BUG: StationBug = {
  logoPath: "/data/branding/logo.png",
  corner: "top_right",
  size: "large",
  opacity: 0.7,
};

const PLANNED: PlannedBug = {
  corner: "top_right",
  box: { width: 480, height: 130 },
  margin: 44,
  opacity: 0.7,
  colorMatrix: "bt709",
};

const VIDEOS: readonly PackagingPlan["video"][] = [
  { encoder: "libx264", preset: "medium", crf: 23 },
  { encoder: "h264_vaapi", device: "/dev/dri/renderD128", qp: 22 },
  { encoder: "h264_nvenc", preset: "p4", cq: 23 },
];
const [SOFTWARE, VAAPI] = VIDEOS;

/** The argv of a program, with and without the bug and alike in all else. */
const bothArguments = ({
  bug = {},
  logoPath = STATION_BUG.logoPath,
  video = SOFTWARE,
  ...overrides
}: Partial<ProgramSignalItem> & {
  bug?: Partial<PlannedBug>;
  logoPath?: string;
  video?: PackagingPlan["video"] | undefined;
} = {}) => {
  const item = programSignalItem(overrides);
  const plan = packagingPlan(video && { video });
  return {
    plain: buildFfmpegArguments(item, plan),
    drawn: buildFfmpegArguments(
      { ...item, stationBug: { ...STATION_BUG, logoPath } },
      { ...plan, stationBug: { ...PLANNED, ...bug } },
    ),
  };
};

/** The one filter graph a command holds. */
const filterOf = (args: readonly string[]): string =>
  args[args.indexOf("-vf") + 1] ?? "";

const LOGO =
  "movie=/data/branding/logo.png:format_name=png_pipe," +
  "format=gbrap,premultiply=inplace=1," +
  "scale=w=max(2\\,2*round(min(480\\,130*a)/2)):h=max(2\\,2*round(min(130\\,480/a)/2))," +
  "unpremultiply=inplace=1,colorchannelmixer=aa=0.7,scale=out_color_matrix=bt709," +
  "format=yuva420p,setparams=colorspace=unknown,scale=in_color_matrix=bt709";
const OVER = "[logo];[picture][logo]overlay=x=W-w-44:y=44";
const UPLOAD = ",format=nv12,hwupload";

describe("the station bug's filter", () => {
  it.each(VIDEOS)(
    "is drawn over the finished picture on $encoder, before any upload, and changes nothing else",
    (video) => {
      const { plain, drawn } = bothArguments({ video });
      const upload = video === VAAPI ? UPLOAD : "";
      const picture = filterOf(plain).slice(
        0,
        filterOf(plain).length - upload.length,
      );

      expect(filterOf(plain)).toBe(`${picture}${upload}`);
      expect(filterOf(drawn)).toBe(
        `[in]${picture}[picture];${LOGO}${OVER}${upload}`,
      );
      expect(
        drawn.map((arg) => (arg === filterOf(drawn) ? filterOf(plain) : arg)),
      ).toEqual(plain);
    },
  );

  it.each([
    [
      "a held last frame",
      {},
      "tpad=stop_mode=clone:stop_duration=3.5[picture];",
    ],
    [
      "a black tail",
      { blackTailMs: 5_000 },
      "tpad=stop_mode=add:stop=-1:color=black[picture];",
    ],
    [
      "a picture that ends with its file",
      { hasAudio: false },
      ",trim=duration=1.000[picture];",
    ],
    [
      "the black of a program with no picture",
      { hasVideo: false },
      "tpad=stop_mode=clone:stop_duration=3.5[picture];",
    ],
  ])("is drawn after %s", (_label, overrides, end) => {
    const filter = filterOf(bothArguments(overrides).drawn);

    expect(filter).toContain(`${end}movie=`);
    expect(filter.endsWith(OVER)).toBe(true);
  });

  it.each([
    ["top_left", "x=44:y=44"],
    ["top_right", "x=W-w-44:y=44"],
    ["bottom_left", "x=44:y=H-h-44"],
    ["bottom_right", "x=W-w-44:y=H-h-44"],
  ] as const)("sits in its corner, %s", (corner, offset) => {
    const filter = filterOf(bothArguments({ bug: { corner } }).drawn);

    expect(filter.endsWith(`overlay=${offset}`)).toBe(true);
  });

  it("uses the plan's color matrix and never picks one", () => {
    const filter = filterOf(
      bothArguments({ bug: { colorMatrix: "smpte170m" } }).drawn,
    );

    expect(filter).toContain("scale=out_color_matrix=smpte170m,");
    expect(filter).toContain("scale=in_color_matrix=smpte170m[logo]");
    expect(filter).not.toContain("bt709");
  });

  it("escapes the logo's path as filter syntax", () => {
    const filter = filterOf(
      bothArguments({ logoPath: "C:/100%d/a, [b]/logo.png" }).drawn,
    );

    expect(filter).toContain(
      "movie=C\\\\:/100%d/a\\, \\[b\\]/logo.png:format_name=png_pipe,",
    );
  });

  it("is not drawn when only the item has a bug, as when its logo is missing", () => {
    const item = programSignalItem();
    const plan = packagingPlan();

    expect(
      buildFfmpegArguments({ ...item, stationBug: STATION_BUG }, plan),
    ).toEqual(buildFfmpegArguments(item, plan));
  });
});
