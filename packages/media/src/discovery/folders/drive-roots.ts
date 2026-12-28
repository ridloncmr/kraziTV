import { stat } from "node:fs/promises";

import { answerWithin } from "../../drive-calls/answer-within.js";
import { MediaDiscoveryError } from "../media-discovery-error.js";

const DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Long enough for a sleeping local disk to answer, short enough that the
// folder picker never waits on an offline network drive's SMB timeout.
const DRIVE_PROBE_TIMEOUT_MS = 1_500;

/**
 * Lists the Windows drive roots that answer in time. Node has no drive
 * enumeration, so each letter's root is probed; an empty, disconnected, or
 * unresponsive drive is left out, and its path can still be typed. Drives that
 * never answer can hold every place for a file call, so finding none at all
 * fails rather than saying the server has no drives.
 */
export async function driveRoots(
  isDirectory: (path: string) => Promise<boolean> = isDirectoryOnDisk,
  timeoutMs = DRIVE_PROBE_TIMEOUT_MS,
): Promise<string[]> {
  const probes = [...DRIVE_LETTERS].map(async (letter) => {
    const root = `${letter}:\\`;
    try {
      return (await answerWithin(() => isDirectory(root), timeoutMs))
        ? root
        : undefined;
    } catch {
      return undefined;
    }
  });
  const roots = (await Promise.all(probes)).filter(
    (root) => root !== undefined,
  );
  if (roots.length === 0) {
    throw new MediaDiscoveryError("no_answer", "No drive answered in time", "");
  }
  return roots;
}

// The production probe: a drive root exists when it stats as a directory.
async function isDirectoryOnDisk(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}
