// Makes the owner's one short video: 30 numbered clips that each play straight
// across a break point, for them to name the ones that felt wrong. 22 are points
// kraziTV found with no chapter mark near them, and 8 are movie chapter marks
// with no black or silence. The spec's **Accuracy** section says what the
// owner's answer means.
//
// It takes two runs, both of files no earlier video or run used:
//   --found   picked with `--without-marks`, then decoded by check-files.mjs.
//             About half the episodes and a quarter of the movies have a point
//             to show, so pick three times as many episodes as clips and five
//             times as many movies.
//   --marks   movies picked with their marks; they need no decoding first.
//
// Needs `npm run build:node` first. It decodes media, so it follows The FFmpeg
// Rule like the others `pick.mjs` lists. The output folder must stay out of the
// repository, because it holds the owner's media: `breaks.mp4`, `key.json` with
// each number's file and instant, and `frames/` with sheets of the frames
// around each break, one a row in the video's order, for an agent to look at.
//
// Usage:
//   node scripts/break-accuracy/make-video.mjs --found <folder> \
//     --marks <folder> --out <folder>

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  FILE_TIMES,
  seekStretch,
} from "../../packages/media/dist/break-detection/decoding/seek-stretch.js";
import { foundPoints, spreadInstants, usableMarks } from "./choose-clips.mjs";
import { decodeAround } from "./decode-around.mjs";
import { drawFrames } from "./draw-frames.mjs";
import { explainMiss } from "./explain-miss.mjs";
import { openRunFolder } from "./run-folder.mjs";
import { runFfmpeg } from "./run-ffmpeg.mjs";
import { spreadPicks } from "./spread-picks.mjs";

// The spec asks for 22 found points. Most are from shows, as most breaks are.
const EPISODE_POINTS = 17;
const MOVIE_POINTS = 5;
const MOVIE_MARKS = 8;

/** How much plays on each side of a break, as **Play this break** does. */
const EACH_SIDE_MS = 5_000;
/** How long a card with only the number shows before each clip. */
const CARD_MS = 1_500;
const CLIP_MS = CARD_MS + 2 * EACH_SIDE_MS;

const { values } = parseArgs({
  options: {
    found: { type: "string" },
    marks: { type: "string" },
    out: { type: "string" },
    seed: { type: "string", default: "1" },
  },
});
if (!values.found || !values.marks || !values.out) {
  console.error("Give --found <folder>, --marks <folder> and --out <folder>.");
  process.exit(1);
}

const checked = openRunFolder(values.found).readChecked();
const found = spreadInstants(checked, foundPoints, values.seed);
const chosen = [
  ...take(
    found.filter(({ isMovie }) => !isMovie),
    EPISODE_POINTS,
    "found in an episode",
  ),
  ...take(
    found.filter(({ isMovie }) => isMovie),
    MOVIE_POINTS,
    "found in a movie",
  ),
  ...take(bareMovieMarks(), MOVIE_MARKS, "movie chapter mark"),
];
// Mixed, so the owner cannot tell from its number what a clip is.
const clips = spreadPicks(
  chosen.map((clip) => ({ ...clip, show: clip.path })),
  values.seed,
);

mkdirSync(values.out, { recursive: true });
const parts = join(values.out, "parts");
rmSync(parts, { recursive: true, force: true });
mkdirSync(parts);
const drawn = clips.map(({ file, instantMs }, index) => {
  const part = join(parts, `${index + 1}.mkv`);
  runFfmpeg(clipArguments(file, instantMs, index + 1, part));
  return { file: part, instantMs: CARD_MS + EACH_SIDE_MS };
});
const list = join(parts, "list.txt");
writeFileSync(
  list,
  clips.map((_, index) => `file '${index + 1}.mkv'\n`).join(""),
);
runFfmpeg([
  ...["-f", "concat", "-i", list, "-c:v", "copy", "-c:a", "aac"],
  ...["-b:a", "160k", "-movflags", "+faststart"],
  join(values.out, "breaks.mp4"),
]);
drawFrames(join(values.out, "frames"), drawn);
rmSync(parts, { recursive: true });
writeFileSync(
  join(values.out, "key.json"),
  JSON.stringify(
    clips.map(({ file, kind, hasMarks, instantMs }, index) => ({
      number: index + 1,
      kind,
      hasMarks,
      file,
      instantMs,
    })),
    null,
    2,
  ),
);
console.log(`Joined ${clips.length} clips in ${values.out}`);

/** Takes the first instants that exist, or stops when there are too few. */
function take(instants, count, kind) {
  const taken = [];
  for (const instant of instants) {
    if (taken.length === count) break;
    taken.push({ ...instant, kind });
  }
  if (taken.length < count) {
    console.error(`Only ${taken.length} of ${count} (${kind}). Pick more.`);
    process.exit(1);
  }
  return taken;
}

/**
 * Movie marks with no black or silence near them. The sound and picture around
 * each are read directly: in a long silence the detector's own instant can be
 * too far from the mark to count as near. Decodes one mark at a time, so
 * nothing is decoded past the last one taken.
 */
function* bareMovieMarks() {
  const movies = openRunFolder(values.marks)
    .picks.read()
    .filter(({ isMovie, hasAudio }) => isMovie && hasAudio);
  for (const mark of spreadInstants(movies, usableMarks, values.seed)) {
    const report = decodeAround(mark.file, mark.instantMs);
    const { reason } = explainMiss(report, mark.instantMs, []);
    if (reason === "neither") yield mark;
  }
}

/**
 * Cuts one clip in a shape every clip shares, so they can be joined. The number
 * stays in the corner and turns from white to yellow at the break, which is the
 * only sign of where a chapter mark sits.
 */
function clipArguments(file, instantMs, number, output) {
  const startMs = instantMs - EACH_SIDE_MS;
  const { inputOptions, trim } = seekStretch(file, {
    startMs,
    endMs: instantMs + EACH_SIDE_MS,
  });
  const breakAt = CARD_MS + EACH_SIDE_MS;
  const corner = (color, fromMs, toMs) =>
    `drawtext=text=${number}:fontsize=56:fontcolor=${color}:x=40:y=30:` +
    `box=1:boxcolor=black@0.7:boxborderw=14:enable='between(t,${fromMs / 1_000},${toMs / 1_000 - 0.001})'`;
  const picture = [
    ...(trim === undefined ? [] : [`trim=${trim}`]),
    `setpts=PTS-${startMs / 1_000}/TB`,
    "fps=30000/1001:start_time=0",
    "scale=w='iw*sar':h=ih,setsar=1",
    "scale=1280:720:force_original_aspect_ratio=decrease",
    "pad=1280:720:-1:-1,format=yuv420p",
    `tpad=start_duration=${CARD_MS}ms:stop_mode=clone:stop_duration=1`,
    `drawtext=text=${number}:fontsize=220:fontcolor=white:x=(w-tw)/2:y=(h-th)/2:enable='lt(t,${CARD_MS / 1_000})'`,
    corner("white", CARD_MS, breakAt),
    corner("yellow", breakAt, CLIP_MS),
    `trim=end=${CLIP_MS / 1_000}`,
  ];
  const sound = [
    ...(trim === undefined ? [] : [`atrim=${trim}`]),
    `asetpts=PTS-${startMs / 1_000}/TB`,
    "aresample=48000:async=1:first_pts=0",
    "aformat=channel_layouts=stereo:sample_fmts=s16",
    `adelay=${CARD_MS}:all=1,apad,atrim=end=${CLIP_MS / 1_000}`,
  ];
  return [
    ...[...FILE_TIMES, ...inputOptions, "-i", file],
    ...["-map", "0:V:0", "-map", "0:a:0", "-map_chapters", "-1"],
    ...["-map_metadata", "-1", "-vf", picture.join(",")],
    ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
    ...["-af", sound.join(","), "-c:a", "pcm_s16le", output],
  ];
}
