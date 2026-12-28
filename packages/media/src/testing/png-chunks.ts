import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { crc32, createDeflate, deflateSync } from "node:zlib";

const MEBIBYTE = Buffer.alloc(1024 * 1024);

/** Builds a valid 8x8 gray PNG, with extra chunks ahead of its picture. */
export function pngWithChunks(...extra: Buffer[]): Buffer {
  const header = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 0, 0, 0, 0]);
  const rows = Buffer.alloc(8 * 9); // A filter byte and eight pixels a row.
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    ...extra,
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Writes one PNG chunk with its length and checksum. */
export function pngChunk(type: string, content: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), content]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(content.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** Compresses this many MiB of zeros, never holding them all in memory. */
export function compressedZeros(mebibytes: number): Promise<Buffer> {
  const zeros = Readable.from(
    Array.from({ length: mebibytes }, () => MEBIBYTE),
  );
  return buffer(zeros.pipe(createDeflate({ level: 9 })));
}
