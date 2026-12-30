// A stand-in FFmpeg and ffprobe for tests; production code must never import this module.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** An executable that notes at which drive priority it was run. */
interface DrivePriorityRecorder {
  path: string;
  /** What `ionice` said in every run so far, oldest first: `idle` for one that yields. */
  priorities(): Promise<string[]>;
}

/**
 * Writes an executable that records its own drive priority, then prints what
 * ffprobe says of a file without chapters. As FFmpeg's output that is only some
 * bytes, enough for a preview. It needs Linux, for `ionice`.
 */
export async function writeDrivePriorityRecorder(
  directory: string,
  name: string,
): Promise<DrivePriorityRecorder> {
  const path = join(directory, name);
  const log = `${path}.log`;
  await writeFile(log, "");
  await writeFile(
    path,
    `#!/bin/sh
ionice >> "$0.log"
echo '{"format":{"duration":"7200"},"streams":[]}'
`,
    { mode: 0o755 },
  );
  return {
    path,
    /** Reads the log, which every run adds one line to. */
    async priorities() {
      return (await readFile(log, "utf8")).split("\n").slice(0, -1);
    },
  };
}
