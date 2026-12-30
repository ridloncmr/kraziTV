import type { ProcessSpawner } from "@krazitv/process";

/** What a function needs to decode a file with FFmpeg. */
export interface DecodeTools {
  /** Validated FFmpeg executable, e.g. the server's resolved `FFMPEG_PATH`. */
  ffmpegPath: string;
  spawner: ProcessSpawner;
  /**
   * Asks FFmpeg for its version after it failed; `spawner` when left out. Needed
   * beside one that yields the drive: there the answer may come too late, and a
   * bad file would pass for an FFmpeg that does not work.
   */
  versionSpawner?: ProcessSpawner;
  /**
   * Called as a run of FFmpeg has failed, before FFmpeg is asked whether it works
   * at all, which can take a while and decodes nothing.
   */
  onRunFailed?: (() => void) | undefined;
}
