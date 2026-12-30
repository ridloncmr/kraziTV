// Picks the files the break accuracy test decodes: episodes and movies whose
// own chapter marks are good enough for kraziTV to use as breaks. It reads
// headers with ffprobe, decodes nothing, and never writes to a library.
//
// This is the first step of a run. The rest, each explained in its own file:
//   check-files.mjs      decodes the picks
//   record.mjs           writes `recorded-run.json`; then `npm run format:write`
//   score.mjs            prints the figures; update `recorded-run.test.mjs`
//   explain-misses.mjs   says why marks were missed; decodes media
//   show-frames.mjs      draws points to look at; decodes media
//   make-video.mjs       makes the owner's short video, from its own two runs
// Those that decode follow The FFmpeg Rule, with its lock and memory cap, in
// `docs/implementation_plan/006-breaks-and-branding/README.md`.
//
// Needs `npm run build:node` first. The run folder must stay out of the
// repository, because it holds the library's paths.
//
// Usage:
//   node scripts/break-accuracy/pick.mjs --run <folder> \
//     --shows "/media/TV Shows" --shows "/media/Cartoons" --movies "/media/Movies"
//
// `--without-marks` picks the other files instead: those kraziTV has to decode,
// because their own marks do not give them enough breaks. `--exclude <folder>`
// leaves out the files an earlier run picked, and may be given more than once.

import { basename, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  createMediaProber,
  derivePathHints,
  discoverMediaFiles,
  hasEnoughChapterMarks,
  readFileState,
} from "@krazitv/media";
import { openRunFolder } from "./run-folder.mjs";
import { spreadPicks } from "./spread-picks.mjs";

const PROBE_TIMEOUT_MS = 30_000;
// Shorter files are clips, trailers, and extras, whatever their folder.
const MIN_EPISODE_MS = 15 * 60_000;
const MIN_MOVIE_MS = 60 * 60_000;

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    shows: { type: "string", multiple: true, default: [] },
    movies: { type: "string", multiple: true, default: [] },
    "episode-count": { type: "string", default: "110" },
    "movie-count": { type: "string", default: "24" },
    // Another seed picks other files, for a fresh look after tuning.
    seed: { type: "string", default: "1" },
    "without-marks": { type: "boolean", default: false },
    exclude: { type: "string", multiple: true, default: [] },
  },
});
if (!values.run || values.shows.length + values.movies.length === 0) {
  console.error("Give --run <folder>, and --shows or --movies <folder>.");
  process.exit(1);
}

const run = openRunFolder(values.run);
if (run.picks.read().length > 0) {
  console.error(`${values.run} already has its picks. Use a new folder.`);
  process.exit(1);
}
const earlier = new Set(
  values.exclude.flatMap((folder) =>
    openRunFolder(folder)
      .picks.read()
      .map(({ path }) => path),
  ),
);
const prober = createMediaProber({
  ffprobePath: process.env.FFPROBE_PATH || "ffprobe",
  ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
  timeoutMs: PROBE_TIMEOUT_MS,
});
await pick(values.shows, Number(values["episode-count"]), false);
await pick(values.movies, Number(values["movie-count"]), true);

/** Probes files in a spread order until enough have the marks asked for. */
async function pick(roots, wanted, isMovie) {
  const files = (await Promise.all(roots.map(listFiles))).flat();
  let picked = 0;
  let read = 0;
  for (const { path, show } of spreadPicks(files, values.seed)) {
    if (picked === wanted) break;
    read += 1;
    const facts = await probe(path);
    const minMs = isMovie ? MIN_MOVIE_MS : MIN_EPISODE_MS;
    if (facts === undefined || !facts.hasVideo || facts.durationMs < minMs) {
      continue;
    }
    const { durationMs, hasAudio, chapters } = facts;
    const hasEnough = hasEnoughChapterMarks(chapters, { durationMs, isMovie });
    if (hasEnough === values["without-marks"]) continue;
    run.picks.add({
      path,
      show,
      isMovie,
      durationMs,
      hasAudio,
      marksMs: chapters.map(({ startMs }) => startMs),
    });
    picked += 1;
  }
  const kind = isMovie ? "movies" : "episodes";
  console.log(`Picked ${picked} of ${wanted} ${kind} after reading ${read}.`);
}

/** Lists a root's files with the show or movie each belongs to, extras left out. */
async function listFiles(root) {
  const found = await discoverMediaFiles(root);
  return found.flatMap(({ path }) => {
    const segments = relative(root, path).split(sep);
    // The same show or movie can sit in two roots, so its folder's name is it.
    const show = (segments.length > 1 ? segments[0] : basename(path)) ?? path;
    return derivePathHints(segments).extra || earlier.has(path)
      ? []
      : [{ path, show: show.toLowerCase() }];
  });
}

/** Reads one file's header, or nothing when ffprobe cannot. */
async function probe(path) {
  const { stamp } = await readFileState(path, {
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  // Without an earlier answer the prober would decode a sample of some files to
  // see whether they are interlaced, which nothing here needs.
  const storedDetection = { ...stamp, fieldOrder: null };
  return prober.probe(path, { storedDetection }).catch(() => undefined);
}
