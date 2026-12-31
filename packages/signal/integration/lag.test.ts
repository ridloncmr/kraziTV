import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SelectedPlayoutItem } from "../src/index.js";
import type { SelectedProgram } from "../src/testing/selected-program.js";
import { decodeCapture } from "./captured-frames.js";
import { expectContinuousCounters, lagAtJoinsMs } from "./captured-packets.js";
import { longestSoundHoleMs } from "./captured-sound.js";
import {
  captureBroadcast,
  CHANNEL,
  makeTonedClip,
  MAX_SOUND_HOLE_MS,
  program,
  runFfmpeg,
  videoFacts,
} from "./real-ffmpeg.js";

const FILM = { num: 24_000, den: 1_001 };
const NTSC = { num: 30_000, den: 1_001 };
const PAL = { num: 25, den: 1 };
const FAST = { num: 60, den: 1 };
/** The slowest a picture airs, so its last frame is rounded up the most. */
const SLOW = { num: 10, den: 1 };
/** How far ahead the next FFmpeg process starts; production uses the same. */
const PREPARE_LEAD_MS = 3_000;
const JOINS = 40;
/** What a slow show plays between breaks, and what each clip in one airs for. */
const SLOW_PART_MS = 3_517;
const NTSC_CLIP_MS = 3_011;
/** What a show plays between breaks: a whole number of its frames. */
const PART_FRAMES = 72;
const PART_MS = 3_003;
const SHOW_MS = JOINS * 1_100;
/** Mean luma every show frame is above and every clip frame below. */
const SHOW_FLOOR = 180;
/** Mean luma a card is below and no clip is. */
const CARD_CEILING = 40;
/** The lag of a few joins with nothing to give it back. */
const MAX_LAG_MS = 200;
/** The same for joins that add the most: slow pictures, black tails, and off-air time. */
const MAX_SLOW_LAG_MS = 400;
/** The same once cards start on the air, each up to a second sooner than it is needed. */
const MAX_CARD_LAG_MS = 1_000;
/** Longer than a file cut to a quarter fills with its last frame, so it needs a card. */
const LONG_CLIP_MS = 7_000;

interface MediaFile {
  path: string;
  facts: ReturnType<typeof videoFacts>;
}

let fixtureDirectory: string;
let show: MediaFile;
let clips: (MediaFile & { airtimeMs: number })[];
let missingClips: typeof clips;
let cutOffClips: typeof clips;
let longCutOffClips: typeof clips;
/** The clips' files and one more rate, each aired as a program. */
let programs: typeof clips;
let pal: MediaFile;
let ntsc: MediaFile;
let slowShow: MediaFile;

beforeAll(async () => {
  runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
  fixtureDirectory = await mkdtemp(join(tmpdir(), "krazitv-lag-"));
  show = makeFile("show", "white", FILM, 48_000, SHOW_MS / 1_000);
  pal = makeFile("pal", "gray", PAL, 44_100, 5);
  ntsc = makeFile("ntsc", "gray", NTSC, 32_000, 5);
  clips = [
    { ...pal, airtimeMs: 3_137 },
    { ...ntsc, airtimeMs: 3_004 },
    { ...makeFile("fast", "gray", FAST, 48_000, 5), airtimeMs: 3_271 },
  ];
  missingClips = clips.map((clip) => ({
    ...clip,
    path: join(fixtureDirectory, "gone.mkv"),
  }));
  cutOffClips = await Promise.all(clips.map(cutToAQuarter));
  // A moving picture, so a quarter of the file is about a quarter of its time.
  const long = makeFile("long", "gray", NTSC, 48_000, 0.1);
  makeTonedClip(
    long.path,
    "testsrc2=s=320x240:r=30000/1001",
    { seconds: LONG_CLIP_MS / 1_000 },
    ...["-g", "15"],
  );
  longCutOffClips = [await cutToAQuarter({ ...long, airtimeMs: LONG_CLIP_MS })];
  slowShow = makeFile("slow", "white", SLOW, 48_000, 2 * JOINS);
  programs = [
    { ...makeFile("film-program", "gray", FILM, 48_000, 5), airtimeMs: 3_211 },
    ...clips,
  ];
}, 120_000);

afterAll(async () => {
  if (fixtureDirectory !== undefined) {
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
});

/** Makes one small toned file of one shade and records what a scan would know of it. */
function makeFile(
  name: string,
  shade: string,
  frameRate: typeof FILM,
  soundRate: number,
  seconds: number,
): MediaFile {
  const path = join(fixtureDirectory, `${name}.mkv`);
  makeTonedClip(
    path,
    `color=c=${shade}:s=320x240:r=${frameRate.num}/${frameRate.den}`,
    { seconds },
    ...["-ar", `${soundRate}`],
  );
  return { path, facts: videoFacts(320, 240, { frameRate }) };
}

/** A copy of a clip whose file ends early, as a half-copied one does. */
async function cutToAQuarter(
  clip: (typeof clips)[number],
): Promise<(typeof clips)[number]> {
  const path = `${clip.path}.cut.mkv`;
  const whole = await readFile(clip.path);
  await writeFile(path, whole.subarray(0, whole.length / 4));
  return { ...clip, path };
}

/** Lays items back to back from `startsAt`, one more than there are joins. */
function layOut(
  startsAt: number,
  joins: number,
  itemAt: (index: number, at: number) => SelectedPlayoutItem,
): readonly [SelectedProgram, ...SelectedPlayoutItem[]] {
  const items: SelectedPlayoutItem[] = [];
  for (let index = 0; index <= joins; index += 1) {
    items.push(itemAt(index, items.at(-1)?.endsAt ?? startsAt));
  }
  return items as [SelectedProgram, ...SelectedPlayoutItem[]];
}

/** The file a rotation gives an item, which every index has. */
function fileAt<T>(files: readonly T[], index: number): T {
  const file = files[index % files.length];
  if (file === undefined) throw new Error("No file to air");
  return file;
}

/** One whole program, which fills its airtime or leaves `tailMs` of it black. */
function wholeProgram(index: number, at: number, tailMs = 0): SelectedProgram {
  const { path, facts, airtimeMs } = fileAt(programs, index);
  return program(`program-${index}`, path, at, airtimeMs, {
    sourceFacts: facts,
    durationMs: airtimeMs - tailMs,
  });
}

/** The `nth` of some clips, on the show's canvas. */
function clip(
  index: number,
  at: number,
  nth: number,
  files = clips,
): SelectedProgram {
  const { path, facts, airtimeMs } = fileAt(files, nth);
  return program("show", path, at, airtimeMs, {
    position: index,
    mediaItemId: `clip-${index}`,
    sourceFacts: facts,
    clip: {
      kind: "commercial",
      canvasSource: { sourceFacts: show.facts, sourceHints: null },
      programLoudnessLufs: null,
    },
  });
}

/** The next part of the show after `parts` of them. */
function showPart(index: number, at: number, parts: number): SelectedProgram {
  return program("show", show.path, at, PART_MS, {
    position: index,
    durationMs: SHOW_MS,
    startOffsetMs: parts * PART_MS,
    sourceFacts: show.facts,
  });
}

/**
 * Airs a channel and answers its recording, with how far behind the schedule a
 * viewer is at each join after the first.
 */
async function recordLag(
  itemAt: (index: number, at: number) => SelectedPlayoutItem,
  joins = JOINS,
): Promise<{ capture: Buffer; lagsMs: number[] }> {
  const airedMs = layOut(0, joins, itemAt).at(-1)?.startsAt ?? Number.NaN;
  const { capture, chunks, arrivals, startsAt } = await captureBroadcast(
    (at) => layOut(at, joins, itemAt),
    { captureMs: airedMs + 1_000, prepareLeadMs: PREPARE_LEAD_MS },
  );
  const boundaries = layOut(startsAt, joins, itemAt)
    .slice(1)
    .map((item) => item.startsAt);
  return { capture, lagsMs: lagAtJoinsMs(chunks, arrivals, boundaries) };
}

/** A show whose every break is `count` of these clips. */
const showWithBreaksOf =
  (files: typeof clips, count: number) => (index: number, at: number) => {
    const breaks = Math.floor(index / (count + 1));
    return index % (count + 1) === 0
      ? showPart(index, at, breaks)
      : clip(index, at, index - breaks - 1, files);
  };

/**
 * A slow show with one good clip a break. Each of its parts ends just past a
 * frame, which leaves the clips the most to give back.
 */
function slowShowItem(index: number, at: number): SelectedProgram {
  if (index % 2 === 1) return ntscClip(index, at, slowShow);
  return program("show", slowShow.path, at, SLOW_PART_MS, {
    position: index,
    durationMs: 2_000 * JOINS,
    startOffsetMs: (index / 2) * SLOW_PART_MS,
    sourceFacts: slowShow.facts,
  });
}

/**
 * Whole programs of two rates by turns, with a clip after each. A join into a
 * slow program after a fast one adds the most of any.
 */
function changingRateItem(index: number, at: number): SelectedProgram {
  const aired = [pal, slowShow][Math.floor(index / 2) % 2] ?? pal;
  if (index % 2 === 1) return ntscClip(index, at, aired);
  return program(`program-${index}`, aired.path, at, NTSC_CLIP_MS, {
    sourceFacts: aired.facts,
  });
}

/** One good clip of 29.97 fps, on the canvas of the program around it. */
function ntscClip(
  index: number,
  at: number,
  { facts }: MediaFile,
): SelectedProgram {
  return program(`program-${index - 1}`, ntsc.path, at, NTSC_CLIP_MS, {
    position: 1,
    mediaItemId: `clip-${index}`,
    sourceFacts: ntsc.facts,
    clip: {
      kind: "commercial",
      canvasSource: { sourceFacts: facts, sourceHints: null },
      programLoudnessLufs: null,
    },
  });
}

/** Asserts every part of the show in a recording aired whole. */
function expectWholeParts(capture: Buffer, parts: number): void {
  expect(framesPerPart(capture)).toEqual(
    Array.from({ length: parts }, () => PART_FRAMES),
  );
}

/** How many frames each part of the show aired, in order. */
function framesPerPart(capture: Buffer): number[] {
  const parts: number[] = [];
  let wasShow = false;
  for (const { brightness } of decodeCapture(capture).frames) {
    const isShow = brightness > SHOW_FLOOR;
    if (isShow) parts.push((wasShow ? (parts.pop() ?? 0) : 0) + 1);
    wasShow = isShow;
  }
  return parts;
}

describe("real FFmpeg lag", () => {
  it(
    "does not add up over forty joins, and costs a show in breaks no frame",
    async () => {
      const [withBreaks, programsOnly, withBlack, slow, changing] =
        await Promise.all([
          recordLag(showWithBreaksOf(clips, 2)),
          recordLag((index, at) => wholeProgram(index, at)),
          recordLag((index, at) => {
            if (index % 4 === 1) return wholeProgram(index, at, 500);
            if (index % 4 !== 3) return clip(index, at, index / 2);
            return {
              kind: "off_air",
              channelId: CHANNEL,
              scheduleRevision: 7,
              message: "Programming resumes at 8:00 PM",
              startsAt: at,
              endsAt: at + 3_500,
            };
          }),
          recordLag(slowShowItem),
          recordLag(changingRateItem),
        ]);
      for (const [channel, limitMs] of [
        [withBreaks, MAX_LAG_MS],
        [programsOnly, MAX_LAG_MS],
        [withBlack, MAX_SLOW_LAG_MS],
        [slow, MAX_SLOW_LAG_MS],
        [changing, MAX_SLOW_LAG_MS],
      ] as const) {
        console.log(channel.lagsMs.map(Math.round).join(" "));
        expect(channel.lagsMs).toHaveLength(JOINS - 1);
        expect(Math.max(...channel.lagsMs)).toBeLessThan(limitMs);
        // Nor does giving time back ever eat into what the viewer has in hand.
        expect(Math.min(...channel.lagsMs)).toBeGreaterThan(-MAX_LAG_MS);
      }
      for (const { capture } of [withBreaks, programsOnly]) {
        expectContinuousCounters(capture);
        expect(longestSoundHoleMs(capture)).toBeLessThan(MAX_SOUND_HOLE_MS);
      }
      // Only clips gave anything up: every part of the show aired whole.
      expectWholeParts(withBreaks.capture, Math.floor(JOINS / 3) + 1);
    },
    JOINS * 6_000,
  );

  it("does not add up, or cost the show a frame, when no clip of its breaks can air", async () => {
    const [missing, cutOff, longCutOff, barelyShort] = await Promise.all([
      recordLag(showWithBreaksOf(missingClips, 4), 44),
      recordLag(showWithBreaksOf(cutOffClips, 4), 44),
      recordLag(showWithBreaksOf(longCutOffClips, 4), 24),
      // Its black tail is too short to give anything back.
      recordLag((index, at) => wholeProgram(index, at, 20), 44),
    ]);
    for (const [channel, limitMs] of [
      [missing, MAX_SLOW_LAG_MS],
      [cutOff, MAX_SLOW_LAG_MS],
      [longCutOff, MAX_CARD_LAG_MS],
      [barelyShort, MAX_LAG_MS],
    ] as const) {
      console.log(channel.lagsMs.map(Math.round).join(" "));
      expect(Math.max(...channel.lagsMs)).toBeLessThan(limitMs);
    }
    // Those clips' cards really started on the air.
    const { frames } = decodeCapture(longCutOff.capture);
    expect(frames.some(({ brightness }) => brightness < CARD_CEILING)).toBe(
      true,
    );
    expectWholeParts(missing.capture, 9);
    expectWholeParts(cutOff.capture, 9);
    expectWholeParts(longCutOff.capture, 5);
  }, 240_000);
});
