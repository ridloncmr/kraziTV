import { escapeFilterValue } from "../../ffmpeg/packaging/arguments/filters/escape-filter-value.js";
import { fitLine } from "../../ffmpeg/packaging/arguments/filters/fit-line.js";
import { drawLogo } from "../../ffmpeg/packaging/arguments/filters/logo-filter.js";
import { pictureMatrix } from "../../krazi-morph/plan-station-bug.js";
import type { GeneratedClip } from "../contracts.js";

const WIDTH = 1_920;
const HEIGHT = 1_080;
/** Frames a second, for every background. */
const CLIP_FPS = 30;

/** Leaves a twentieth of the frame free on each side. */
const MAX_TEXT_WIDTH = WIDTH * 0.9;
const NAME_SIZES = { fontSize: 150, smallestFontSize: 60 };
const LINE_SIZES = { fontSize: 88, smallestFontSize: 36 };
/** The most room a logo gets, which it fills one way or the other. */
const LOGO_BOX = { width: 960, height: 324 };
const ROW_GAP = 36;

/**
 * The most characters a line an owner types may hold. An ordinary sentence of
 * that many fits at the smallest size, with room for its capitals and wide
 * letters. One all in capitals, or made longer by a show's name, may be cut
 * short.
 */
export const MAX_LINE_CHARACTERS = 60;

/**
 * Tags the picture BT.709, as every 1080p file is read. FFmpeg 6.1 converts a
 * picture to it and leaves it untagged.
 */
const TAG_BT709 = "setparams=colorspace=bt709";

/** Converts a picture made here, which has no matrix of its own yet. */
const TO_BT709 = `scale=${WIDTH}:${HEIGHT}:flags=neighbor:out_color_matrix=bt709,format=yuv420p,${TAG_BT709}`;

/**
 * Fills the frame whatever a file's shape, cutting off what does not fit. In one
 * scale, which reads the shape of the pixels too, so a DVD's are made square.
 * Limited range, because a browser may ignore a tag that says full.
 */
const fillFrame = (scaleOptions = ""): string =>
  [
    `scale=w=max(${WIDTH}\\,2*round(${HEIGHT}*dar/2)):h=max(${HEIGHT}\\,2*round(${WIDTH}/dar/2)):out_range=tv${scaleOptions}`,
    `crop=${WIDTH}:${HEIGHT}`,
    "setsar=1",
  ].join(",");

/**
 * Static in blocks of four pixels, as a small picture enlarged. Never near
 * white, so the words stand out, and in gray, so it has no color to shift. Each
 * block's gray comes from its place and frame, not from FFmpeg's `random`, which
 * begins again in every part of the picture drawn at once and shows as stripes.
 */
const STATIC_GRAY =
  "16+150*mod(abs(sin(X*12.9898+Y*78.233+N*37.719))*43758.5453\\,1)";
const STATIC_SOURCE = `nullsrc=s=${WIDTH / 4}x${HEIGHT / 4}:r=${CLIP_FPS},format=gray,geq=lum=${STATIC_GRAY}`;

/** What a file is taken to last at least, which bounds how often it repeats. */
const SHORTEST_PASS_MS = 1_000;

/** The clip's picture before anything is drawn on it: an input, and its filters. */
export function clipBackground({
  background,
  lengthMs,
}: Pick<GeneratedClip, "background" | "lengthMs">): {
  input: string[];
  filter: string;
} {
  switch (background.kind) {
    case "static":
      return { input: ["-f", "lavfi", "-i", STATIC_SOURCE], filter: TO_BT709 };
    case "color": {
      const color = escapeFilterValue(background.color);
      const source = `color=c=${color}:s=${WIDTH}x${HEIGHT}:r=${CLIP_FPS},format=gbrp`;
      return { input: ["-f", "lavfi", "-i", source], filter: TO_BT709 };
    }
    case "loop":
    case "media": {
      const startMs =
        background.kind === "media"
          ? Math.floor(background.durationMs / 10)
          : 0;
      const passMs = Math.max(
        SHORTEST_PASS_MS,
        background.kind === "media" ? background.durationMs : 0,
      );
      const repeats = Math.ceil((startMs + lengthMs) / passMs) - 1;
      const frame = background.kind === "media" ? background.frame : null;
      const isBt709 = frame === null || pictureMatrix(frame) === "bt709";
      return {
        // Repeats from the file's start if it ends before the clip does, but
        // never without end: FFmpeg would search a file with no picture left
        // in it for ever.
        input: [
          ...["-stream_loop", `${repeats}`, "-ss", `${startMs / 1_000}`],
          // One pass reads no further than it needs, or a long file with no
          // picture left would be read to its end.
          ...(repeats === 0 ? ["-t", `${lengthMs / 1_000}`] : []),
          ...["-i", background.file],
        ],
        // From the first instant, even where the picture begins a little late.
        filter: [
          // A tag alone converts nothing, and an HD file needs no more.
          ...(isBt709
            ? [TAG_BT709, fillFrame()]
            : [fillFrame(":out_color_matrix=bt709")]),
          `fps=${CLIP_FPS}:start_time=0`,
          // Holds the last frame of a file that is shorter than it says.
          "tpad=stop_mode=clone:stop=-1",
          "format=yuv420p",
          ...(isBt709 ? [] : [TAG_BT709]),
        ].join(","),
      };
    }
  }
}

/**
 * Draws the logo, or the name where there is none, over the lines, as one block
 * in the middle of the frame. `picture` is the chain it is all drawn on.
 */
export function drawClipFront(
  picture: string,
  { logoFile, name, lines }: Pick<GeneratedClip, "logoFile" | "name" | "lines">,
  fontFile: string | undefined,
): string {
  const rows = [
    ...(logoFile === null
      ? [fitLine(name, { maxWidth: MAX_TEXT_WIDTH, ...NAME_SIZES })]
      : []),
    ...lines.map((line) =>
      fitLine(line, { maxWidth: MAX_TEXT_WIDTH, ...LINE_SIZES }),
    ),
  ].filter(({ text }) => text !== "");
  const heights = [
    ...(logoFile === null ? [] : [LOGO_BOX.height]),
    ...rows.map(({ fontSize }) => fontSize),
  ];
  const blockHeight =
    heights.reduce((total, height) => total + height + ROW_GAP, 0) - ROW_GAP;

  let chain = picture;
  let top = (HEIGHT - blockHeight) / 2;
  if (logoFile !== null) {
    chain = drawLogo(chain, {
      logoPath: logoFile,
      box: LOGO_BOX,
      opacity: 1,
      colorMatrix: "bt709",
      position: {
        x: "(W-w)/2",
        y: `${Math.round(top + LOGO_BOX.height / 2)}-h/2`,
      },
    });
    top += LOGO_BOX.height + ROW_GAP;
  }
  for (const { text, fontSize } of rows) {
    const middle = Math.round(top + fontSize / 2);
    chain += `,${drawText(text, { fontSize, middle, fontFile })}`;
    top += fontSize + ROW_GAP;
  }
  return chain;
}

/** Draws one centered row, edged in black so it reads on any background. */
function drawText(
  text: string,
  {
    fontSize,
    middle,
    fontFile,
  }: { fontSize: number; middle: number; fontFile: string | undefined },
): string {
  const options = [
    `text=${escapeFilterValue(text)}`,
    // Words are shown as written; `%{...}` is never expanded.
    "expansion=none",
    ...(fontFile === undefined
      ? []
      : [`fontfile=${escapeFilterValue(fontFile)}`]),
    "fontcolor=white",
    `fontsize=${fontSize}`,
    "borderw=4",
    "bordercolor=black@0.6",
    "x=(w-text_w)/2",
    `y=${middle}-text_h/2`,
  ];
  return `drawtext=${options.join(":")}`;
}
