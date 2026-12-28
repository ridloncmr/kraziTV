import { crc32, createInflate } from "node:zlib";

import { LogoRefusedError, type LogoRefusal } from "./logo-refused-error.js";

const SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
const HEADER_BYTES = 13;
const LONGEST_SIDE = 4096;
// Four 16-bit colors.
const LARGEST_PIXEL_BYTES = 8;
// A length, a type, and a checksum surround each chunk's content.
const CHUNK_OVERHEAD_BYTES = 12;
// Far more than a real color profile and its notes, and nothing to hold.
const LARGEST_EXPANDED_BYTES = 8 * 1024 * 1024;
// Far more than a real picture has. FFmpeg slows with the square of the count.
const MOST_EXTRA_CHUNKS = 256;

/** One part of a PNG: its four-letter type and its content. */
interface PngChunk {
  type: string;
  content: Buffer;
}

/**
 * Throws a `LogoRefusedError` unless the bytes are one well-formed still PNG
 * of at most 4096 pixels on a side and nothing else, with little besides its
 * picture. An upload is kept as it is, and FFmpeg puts no useful limit on what
 * it expands or collects from one, so this runs before any FFmpeg tool opens
 * the file.
 */
export async function checkPngChunks(png: Buffer): Promise<void> {
  const picture: Buffer[] = [];
  let largestPictureBytes = 0;
  let extraChunks = 0;
  let expandedBytes = 0;
  for (const chunk of pngChunks(png)) {
    if (chunk.type === "IDAT") {
      picture.push(chunk.content);
      continue;
    }
    if (chunk.type === "acTL") throw new LogoRefusedError("animated");
    if (chunk.type === "IHDR") {
      largestPictureBytes = pictureBytesLimit(chunk.content);
    }
    extraChunks += 1;
    const data = compressedData(chunk);
    if (data !== undefined) {
      expandedBytes += await expandedLength(data, {
        limit: LARGEST_EXPANDED_BYTES,
        ifDamaged: "oversized_data",
      });
    }
    if (
      extraChunks > MOST_EXTRA_CHUNKS ||
      expandedBytes > LARGEST_EXPANDED_BYTES
    ) {
      throw new LogoRefusedError("oversized_data");
    }
  }

  const pictureBytes = await expandedLength(Buffer.concat(picture), {
    limit: largestPictureBytes,
    ifDamaged: "not_png",
  });
  if (pictureBytes > largestPictureBytes) {
    throw new LogoRefusedError("oversized_data");
  }
}

/**
 * The most bytes a picture of the header's size can hold, refusing a size no
 * logo may have. FFmpeg expands everything given as the picture, even far past
 * its last row. Doubled, because an interlaced picture has more, shorter rows.
 */
function pictureBytesLimit(header: Buffer): number {
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  if (Math.max(width, height) > LONGEST_SIDE) {
    throw new LogoRefusedError("too_large");
  }
  // Each row starts with one byte naming its filter.
  return 2 * height * (1 + width * LARGEST_PIXEL_BYTES);
}

/**
 * Yields each chunk, refusing the first thing that is not as the format says.
 * The end chunk must be the end of the file: FFmpeg reads on past it, and
 * could find a second picture there that nothing here had checked.
 */
function* pngChunks(png: Buffer): Generator<PngChunk> {
  if (!png.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    throw new LogoRefusedError("not_png");
  }
  let offset = SIGNATURE.length;
  let type = "";
  while (type !== "IEND") {
    if (offset + CHUNK_OVERHEAD_BYTES > png.length) {
      throw new LogoRefusedError("not_png");
    }
    const length = png.readUInt32BE(offset);
    const end = offset + CHUNK_OVERHEAD_BYTES + length;
    if (end > png.length) throw new LogoRefusedError("not_png");
    const body = png.subarray(offset + 4, end - 4);
    type = body.toString("latin1", 0, 4);
    const isFirst = offset === SIGNATURE.length;
    if (
      crc32(body) !== png.readUInt32BE(end - 4) ||
      isFirst !== (type === "IHDR") ||
      (type === "IHDR" && length !== HEADER_BYTES) ||
      (type === "IEND" && length !== 0)
    ) {
      throw new LogoRefusedError("not_png");
    }
    yield { type, content: body.subarray(4) };
    offset = end;
  }
  if (offset !== png.length) throw new LogoRefusedError("oversized_data");
}

/**
 * Counts the bytes that compressed data expands to, holding only a piece at a
 * time and stopping soon after the limit. Refuses damaged data.
 */
async function expandedLength(
  data: Buffer,
  { limit, ifDamaged }: { limit: number; ifDamaged: LogoRefusal },
): Promise<number> {
  const expanding = createInflate();
  expanding.end(data);
  let length = 0;
  try {
    for await (const piece of expanding) {
      length += (piece as Buffer).length;
      if (length > limit) break;
    }
  } catch {
    throw new LogoRefusedError(ifDamaged);
  }
  return length;
}

/** Finds the compressed part of a text or color profile chunk. */
function compressedData({ type, content }: PngChunk): Buffer | undefined {
  // Each starts with a name ended by a zero byte.
  const afterName = content.indexOf(0) + 1;
  if (type === "zTXt" || type === "iCCP") {
    return content.subarray(afterName + 1); // Past the method byte.
  }
  if (type === "iTXt" && content[afterName] !== 0) {
    // Past the flag and method bytes, a language and a translated name.
    const afterLanguage = content.indexOf(0, afterName + 2) + 1;
    return content.subarray(content.indexOf(0, afterLanguage) + 1);
  }
  return undefined;
}
