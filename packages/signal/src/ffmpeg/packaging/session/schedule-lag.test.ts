import { describe, expect, it } from "vitest";

import { DEFAULT_BROADCAST_PROFILE } from "../../../krazi-morph/contracts.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import { FakeProcess } from "../../../testing/fake-process.js";
import { offAirSignalItem } from "../../../testing/off-air-signal-item.js";
import {
  createPackagerHarness,
  fail,
  initialItem,
  stopSession,
  usablePacket,
  VAAPI,
  write,
} from "../../../testing/packager-harness.js";
import { settlePromises } from "../../../testing/settle-promises.js";
import { transportPacket } from "../../../testing/transport-packet.js";
import {
  MPEG_TS_PACKET_BYTES,
  pesTimestampFields,
  readTimestamp,
  VIDEO_PID,
} from "../../mpeg-ts/mpeg-ts-packet-run.js";

const LEAD_MS = 3_000;
/** What every item airs for: under the five silent seconds that bring a card. */
const AIRTIME_MS = 4_000;
/** What each process sends beyond what it was asked for: AAC's first frame and its rounding. */
const OVERRUN_MS = 33;
/** What the fakes' last frame lasts, at 30 fps. */
const FRAME_TICKS = 3_000;

type Kind = "clip" | "show" | "tailed" | "off_air";

const canvasSource = { sourceFacts: null, sourceHints: null };

/** One item of a kind, airing at `at`. */
const itemOf = (kind: Kind, at: number): SignalPlayoutItem =>
  kind === "off_air"
    ? offAirSignalItem({ startsAt: at, airtimeMs: AIRTIME_MS })
    : initialItem({
        scheduleEntryId: `at-${at}`,
        mediaOffsetMs: 0,
        airsAt: at,
        playDurationMs: kind === "tailed" ? AIRTIME_MS - 1_000 : AIRTIME_MS,
        blackTailMs: kind === "tailed" ? 1_000 : 0,
        canvasSource: kind === "clip" ? canvasSource : null,
      });

/** How long a process was told to send for, in milliseconds. */
const askedForMs = (args: readonly string[]): number =>
  Math.round(Number(args[args.lastIndexOf("-t") + 1]) * 1_000);

/** The first and last frames of a process that sends `sentMs`, and its end. */
const sendAll = async (process: FakeProcess, sentMs: number): Promise<void> => {
  await write(
    process,
    Buffer.concat([
      usablePacket("item"),
      ...[0, sentMs * 90 - FRAME_TICKS].map((pts) =>
        transportPacket({ pid: VIDEO_PID, pts }),
      ),
    ]),
  );
  process.exit({ code: 0, signal: null });
  await settlePromises(3);
};

/** Airs items back to back and answers how far behind each one started, against the first of them. */
const airLag = async (
  kinds: readonly Kind[],
  { retried = false }: { retried?: boolean } = {},
): Promise<number[]> => {
  const { child, spawner, timers, packager } = createPackagerHarness(
    [],
    retried ? { currentEncoder: () => VAAPI } : {},
  );
  const session = packager.start(initialItem(), DEFAULT_BROADCAST_PROFILE);
  const startsMs: number[] = [];
  let frames = 0;
  session.output.on("data", (chunk: Buffer) => {
    for (let at = 0; at < chunk.byteLength; at += MPEG_TS_PACKET_BYTES) {
      const fields = pesTimestampFields(chunk, at);
      if (fields === undefined) continue;
      // Every process sends two frames, and its first is where its item starts.
      if (frames % 2 === 0) {
        startsMs.push(readTimestamp(chunk, fields.ptsAt) / 90);
      }
      frames += 1;
    }
  });
  await sendAll(child, 10_000);
  const startAt = timers.now() + LEAD_MS;
  for (const [index, kind] of kinds.entries()) {
    const process = new FakeProcess();
    spawner.enqueue(process);
    const item = itemOf(kind, startAt + index * AIRTIME_MS);
    const preparation = await session.prepare(item);
    let airing = process;
    if (retried && kind !== "off_air") {
      airing = new FakeProcess();
      spawner.enqueue(airing);
      await fail(process);
    }
    const args = spawner.spawnCalls.at(-1)?.args ?? [];
    await sendAll(airing, askedForMs(args) + OVERRUN_MS);
    timers.advanceBy(LEAD_MS);
    preparation.commit();
    await settlePromises();
    timers.advanceBy(AIRTIME_MS - LEAD_MS);
  }
  await stopSession(session);
  const [, first = Number.NaN, ...later] = startsMs;
  return later.map((ms, index) =>
    Math.round(ms - first - (index + 1) * AIRTIME_MS),
  );
};

/** The same few kinds over and over. */
const repeat = (kinds: readonly Kind[], times: number): Kind[] =>
  Array.from({ length: times }, () => kinds).flat();

describe("how far behind the schedule many joins leave a viewer", () => {
  it.each<{ what: string; kinds: Kind[]; retried?: boolean }>([
    { what: "clips", kinds: ["clip"] },
    { what: "a show with breaks", kinds: ["show", "clip", "clip"] },
    { what: "a show with one-clip breaks", kinds: ["show", "clip"] },
    { what: "programs with black tails", kinds: ["tailed"] },
    { what: "off-air time between clips", kinds: ["clip", "off_air"] },
    { what: "clips retried in software", kinds: ["clip"], retried: true },
  ])("never adds up over $what", async ({ kinds, retried = false }) => {
    const lagsMs = await airLag(repeat(kinds, 60 / kinds.length), { retried });

    expect(lagsMs).toHaveLength(59);
    expect(Math.max(...lagsMs)).toBeLessThanOrEqual(3 * OVERRUN_MS);
    expect(Math.min(...lagsMs)).toBeGreaterThanOrEqual(0);
  });

  it("settles over whole programs, which give up their ends only past a fifth of a second", async () => {
    const lagsMs = await airLag(repeat(["show"], 60));

    expect(Math.max(...lagsMs)).toBeLessThanOrEqual(200 + 2 * OVERRUN_MS);
    expect(lagsMs.at(-1)).toBe(lagsMs.at(-10));
  });
});
