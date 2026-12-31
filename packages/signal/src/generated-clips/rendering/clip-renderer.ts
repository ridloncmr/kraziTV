import { rename, rm } from "node:fs/promises";

import { withinBudget } from "@krazitv/process";

import { escapeFilterValue } from "../../ffmpeg/packaging/arguments/filters/escape-filter-value.js";
import { buildClipArguments } from "../arguments/clip-arguments.js";
import type { GeneratedClip } from "../contracts.js";
import { ClipRenderError } from "./clip-render-error.js";
import { findMusicGain } from "./music-gain.js";
import { runClipFfmpeg, type ClipRenderTools } from "./run-clip-ffmpeg.js";

/**
 * Far more than 15 seconds of video take, even while a channel and a busy drive
 * come first, so only a drive that stopped answering meets it.
 */
const RENDER_TIMEOUT_MS = 10 * 60_000;

type ClipRendererOptions = ClipRenderTools & {
  /** The font words are drawn in; unset uses fontconfig's default. */
  fontFile?: string | undefined;
};

/**
 * Makes generated clips, one at a time however many are asked for, because a
 * channel on the air shares the processor. One instance must serve the whole
 * process for that to hold.
 */
export class ClipRenderer {
  readonly #options: ClipRendererOptions;
  /** Settles, never rejecting, when the last render asked for has ended. */
  #lastEnded: Promise<unknown> = Promise.resolve();

  /** Takes the FFmpeg to run; its spawner decides the priority. */
  constructor(options: ClipRendererOptions) {
    this.#options = options;
  }

  /**
   * Makes a clip at `file`, in a folder that exists. The file appears only once
   * whole, and one already there stays until then. Rejects with the signal's
   * reason once cancelled, and with a ClipRenderError when FFmpeg did not make
   * the clip; either way it settles only after FFmpeg has closed and leaves
   * nothing behind. A render cancelled while it waits settles at its turn.
   */
  render(
    clip: GeneratedClip,
    file: string,
    signal: AbortSignal,
  ): Promise<void> {
    const render = this.#lastEnded.then(() =>
      renderClip(clip, file, this.#options, signal),
    );
    this.#lastEnded = render.catch(() => {});
    return render;
  }
}

/** Renders to a name of its own first, so no reader ever sees half a clip. */
async function renderClip(
  clip: GeneratedClip,
  file: string,
  { fontFile, ...tools }: ClipRendererOptions,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const partialFile = `${file}.partial`;
  const redactions = filesOf(clip, partialFile, fontFile);
  try {
    await withinBudget(RENDER_TIMEOUT_MS, signal, async (stop) => {
      const gainDb = await findMusicGain(clip, tools, stop, redactions);
      assertRunning(stop.signal);
      const renderTo = async (outputFile: string | null): Promise<void> => {
        const args = buildClipArguments(clip, { outputFile, gainDb, fontFile });
        await runClipFfmpeg(args, tools, stop, redactions);
        assertRunning(stop.signal);
      };
      await renderTo(partialFile).catch((error: unknown) =>
        rejudge(error, () => renderTo(null)),
      );
    });
    await rename(partialFile, file).catch((cause: unknown) => {
      const { code } = cause as NodeJS.ErrnoException;
      throw new ClipRenderError(
        false,
        `The clip could not be put in place: ${code}`,
        { cause },
      );
    });
  } catch (error) {
    await rm(partialFile, { force: true });
    // A cancelled FFmpeg may fail in any way at all.
    signal.throwIfAborted();
    throw error;
  }
}

/**
 * Clears a clip of a failure that was its folder's or drive's: missing, full, or
 * not writable. FFmpeg ends alike whether it cannot read or cannot write, so the
 * clip is made once more with nothing kept. Always rejects.
 */
async function rejudge(
  error: unknown,
  renderToNowhere: () => Promise<void>,
): Promise<never> {
  if (error instanceof ClipRenderError && error.isClipAtFault) {
    await renderToNowhere();
    throw new ClipRenderError(
      false,
      `The clip could not be written: ${error.message}`,
    );
  }
  throw error;
}

/** Rejects a run that was stopped, since its FFmpeg may still have ended cleanly. */
function assertRunning(stopped: AbortSignal): void {
  if (!stopped.aborted) return;
  throw new ClipRenderError(false, `FFmpeg was stopped: ${stopped.reason}`);
}

/**
 * Every path FFmpeg may quote in a message, which no log should show, both as
 * it is and as the filter syntax writes it. The longest go first, so one that
 * begins another never leaves its end behind.
 */
function filesOf(
  clip: GeneratedClip,
  partialFile: string,
  fontFile: string | undefined,
): string[] {
  const { background, musicFile, logoFile } = clip;
  return [
    partialFile,
    ...(musicFile === null ? [] : [musicFile]),
    ...(logoFile === null ? [] : [logoFile]),
    ...(fontFile === undefined ? [] : [fontFile]),
    ...("file" in background ? [background.file] : []),
  ]
    .flatMap((path) => [path, escapeFilterValue(path)])
    .sort((a, b) => b.length - a.length);
}
