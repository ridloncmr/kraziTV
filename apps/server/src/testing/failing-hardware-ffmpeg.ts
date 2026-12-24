// A stand-in FFmpeg executable for tests; production code must never import this module.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { JOINABLE_OUTPUT } from "./scripted-signal-packager.js";

/**
 * Writes an executable that passes every encoder check, then fails each item
 * encoded on hardware and airs each one encoded in software: a graphics chip
 * that breaks after startup. A shell script, so it needs a POSIX host.
 */
export async function writeFailingHardwareFfmpeg(
  directory: string,
): Promise<string> {
  const path = join(directory, "ffmpeg");
  // Twice over, for enough packets to count as usable output.
  await writeFile(
    `${path}.ts`,
    Buffer.concat([JOINABLE_OUTPUT, JOINABLE_OUTPUT]),
  );
  await writeFile(
    path,
    `#!/bin/sh
case " $* " in
  *" -progress "*) printf 'speed=9x\\nprogress=end\\n' ;;
  *" libx264 "*) cat "$0.ts"; exec sleep 60 ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  return path;
}
