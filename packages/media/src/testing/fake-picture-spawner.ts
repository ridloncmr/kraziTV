import type { ProcessSpawner, ProcessSpawnRequest } from "@krazitv/process";

import { FakeProcess } from "./fake-process.js";

/** One black stretch in seconds from the file's start. */
type BlackStretch = [start: number, end: number];

/**
 * What FFmpeg prints to stderr for the break scan's picture decode, as FFmpeg
 * 6.1 writes it.
 */
export function blackReport(black: BlackStretch[]): string {
  return black
    .map(
      ([start, end]) =>
        `[blackdetect @ 0x7930b803b900] black_start:${start} ` +
        `black_end:${end} black_duration:${Number((end - start).toFixed(6))}\n`,
    )
    .join("");
}

/**
 * Stands in for FFmpeg decoding a film whose black stretches are known: each
 * picture decode reports the black inside the part it was asked for, cut at
 * that part's ends. A sound decode prints the report given for it. All exit
 * cleanly.
 */
export class FakePictureSpawner implements ProcessSpawner {
  /** The part each picture decode asked for in seconds, or null for the whole file. */
  readonly decodes: (BlackStretch | null)[] = [];

  /** Takes every black stretch of the film, and what its sound decode prints. */
  constructor(
    private readonly black: BlackStretch[],
    private readonly sound = "",
  ) {}

  /** Answers one decode once its caller is listening. */
  spawn({ args }: ProcessSpawnRequest): FakeProcess {
    const child = new FakeProcess();
    const report = args.includes("-af") ? this.sound : this.pictureReport(args);
    setImmediate(() => {
      child.stderr.write(`Input #0, matroska,webm\n${report}`);
      child.exit({ code: 0, signal: null });
    });
    return child;
  }

  /** Records one picture decode and reports the black it would see. */
  private pictureReport(args: readonly string[]): string {
    const seek = args.indexOf("-ss");
    const from = seek < 0 ? 0 : Number(args[seek + 1]);
    const to =
      seek < 0 ? Infinity : from + Number(args[args.indexOf("-t") + 1]);
    this.decodes.push(seek < 0 ? null : [from, to]);

    return blackReport(
      this.black
        .filter(([start, end]) => start < to && end > from)
        .map(([start, end]) => [Math.max(start, from), Math.min(end, to)]),
    );
  }
}
