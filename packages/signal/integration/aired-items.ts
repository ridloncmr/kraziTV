// Airs hand-scheduled items through one packager, with no manager or schedule behind them.
import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
  type SignalPackager,
  type SignalPlayoutItem,
} from "../src/index.js";
import { wait } from "./real-ffmpeg.js";

/** How long before its commit each item is prepared. */
const LEAD_MS = 2_000;

/** The item as the schedule would hand it over, airing in `delayMs`. */
const dueIn = (item: SignalPlayoutItem, delayMs: number): SignalPlayoutItem =>
  item.kind === "program"
    ? { ...item, airsAt: Date.now() + Math.round(delayMs) }
    : item;

/**
 * Airs the items back to back, each committed when the one before it is due to
 * end, or `lateMs` after that, as a boundary that waits for a scan is.
 */
export async function airItems(
  packager: SignalPackager,
  items: readonly {
    item: SignalPlayoutItem;
    airtimeMs: number;
    lateMs?: number;
  }[],
  profile: BroadcastProfile = DEFAULT_BROADCAST_PROFILE,
): Promise<Buffer> {
  const [first, ...rest] = items;
  if (first === undefined) throw new Error("Nothing to broadcast");
  let boundaryAt = performance.now();
  const session = packager.start(dueIn(first.item, 0), profile);
  const chunks: Buffer[] = [];
  session.output.on("data", (chunk: Buffer) => chunks.push(chunk));
  await session.ready;
  boundaryAt += first.airtimeMs;
  for (const { item, airtimeMs, lateMs = 0 } of rest) {
    await wait(boundaryAt - LEAD_MS - performance.now());
    const preparation = await session.prepare(
      dueIn(item, boundaryAt - performance.now()),
    );
    await wait(boundaryAt + lateMs - performance.now());
    preparation.commit();
    boundaryAt += airtimeMs;
  }
  await wait(boundaryAt - performance.now());
  await session.stop();
  return Buffer.concat(chunks);
}
