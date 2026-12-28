import { promisify } from "node:util";
import { inflate } from "node:zlib";

const PNG_SIGNATURE_BYTES = 8;
// Far more than a real color profile and its notes, and nothing to hold.
const LARGEST_EXPANDED_BYTES = 8 * 1024 * 1024;

const inflateAsync = promisify(inflate);

/**
 * Whether the compressed text and color profiles in a PNG expand past 8 MiB in
 * all, or do not expand at all. A tiny file can hold gigabytes there, and
 * FFmpeg expands them whenever it opens the picture, so such a file must never
 * be kept as a logo.
 */
export async function holdsOversizedData(png: Buffer): Promise<boolean> {
  let expanded = 0;
  for (const data of compressedData(png)) {
    try {
      const { length } = await inflateAsync(data, {
        maxOutputLength: LARGEST_EXPANDED_BYTES,
      });
      expanded += length;
    } catch {
      return true;
    }
    if (expanded > LARGEST_EXPANDED_BYTES) return true;
  }
  return false;
}

/**
 * Finds the compressed part of each text and color profile chunk. A PNG is a
 * signature, then chunks of a length, a type, content, and a checksum.
 */
function* compressedData(png: Buffer): Generator<Buffer> {
  let offset = PNG_SIGNATURE_BYTES;
  while (offset + 8 <= png.length) {
    const start = offset + 8;
    const end = start + png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, start);
    const content = png.subarray(start, end);
    // Each starts with a name ended by a zero byte.
    const afterName = content.indexOf(0) + 1;
    if (type === "zTXt" || type === "iCCP") {
      yield content.subarray(afterName + 1); // Past the method byte.
    } else if (type === "iTXt" && content[afterName] === 1) {
      // Past the flag and method bytes, a language and a translated name.
      const afterLanguage = content.indexOf(0, afterName + 2) + 1;
      yield content.subarray(content.indexOf(0, afterLanguage) + 1);
    }
    offset = end + 4;
  }
}
