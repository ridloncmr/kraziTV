// A stand-in FFmpeg executable for tests; production code must never import this module.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const TRANSPORT_PACKET_BYTES = 188;

/**
 * Writes an executable that passes every encoder check, then fails each item
 * encoded on hardware and airs each one encoded in software: a graphics chip
 * that breaks after startup. A shell script, so it needs a POSIX host.
 */
export async function writeFailingHardwareFfmpeg(
  directory: string,
): Promise<string> {
  const path = join(directory, "ffmpeg");
  // Enough aligned packets to count as usable output.
  const packets = Buffer.alloc(TRANSPORT_PACKET_BYTES * 4);
  for (let at = 0; at < packets.length; at += TRANSPORT_PACKET_BYTES) {
    packets[at] = 0x47;
  }
  await writeFile(`${path}.ts`, packets);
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
