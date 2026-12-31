import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  DEFAULT_BROADCAST_PROFILE,
  type StationBug,
} from "../../krazi-morph/contracts.js";
import { FakeProcess } from "../../testing/fake-process.js";
import {
  createPackagerHarness,
  fail,
  initialItem,
  stopSession,
  usablePacket,
  VAAPI,
  videoEncoderOf,
  write,
} from "../../testing/packager-harness.js";
import type { RecordingLogger } from "../../testing/recording-logger.js";
import { settlePromises } from "../../testing/settle-promises.js";
import { escapeFilterValue } from "./arguments/filters/escape-filter-value.js";

const BUG: StationBug = {
  logoPath: "C:/private/branding/the owner's logo.png",
  corner: "top_right",
  size: "medium",
  opacity: 0.7,
};

const first = initialItem({ stationBug: BUG });
const second = initialItem({
  scheduleEntryId: "entry-2",
  mediaItemId: "media-2",
  stationBug: BUG,
});

/** The context of each record of one kind, in order. */
const contextsOf = (
  records: RecordingLogger["infos"],
  message: string,
): Record<string, unknown>[] =>
  records
    .filter((record) => record.message === message)
    .map(({ context }) => ({ ...context }));

it("airs a tune, a prepared item, and a software retry without a bug whose logo is missing, and logs each", async () => {
  const [next, retry] = [new FakeProcess(), new FakeProcess()];
  const { child, logger, packager, spawner } = createPackagerHarness(
    [next, retry],
    { currentEncoder: () => VAAPI, isLogoPresent: () => false },
  );
  const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
  await write(child, usablePacket("first"));
  expect(session.describe().plan).not.toHaveProperty("stationBug");
  const preparation = await session.prepare(second);
  await fail(next);
  await write(retry, usablePacket("retry"));
  preparation.commit();
  await settlePromises();

  // The items themselves, none of them a card.
  expect(spawner.spawnCalls.map(({ args }) => videoEncoderOf(args))).toEqual([
    "h264_vaapi",
    "h264_vaapi",
    "libx264",
  ]);
  for (const { args } of spawner.spawnCalls) {
    expect(args).toContain(first.mediaPath);
    expect(args.join(" ")).not.toMatch(/movie=|overlay/);
  }
  const plans = contextsOf(logger.infos, "signal_item_planned");
  expect(plans).toHaveLength(3);
  for (const plan of plans) {
    expect(plan).not.toHaveProperty("stationBug");
    expect(plan.reasons).not.toContainEqual({ rule: "station_bug" });
  }
  const missing = contextsOf(logger.warns, "station_logo_missing");
  expect(missing.map(({ scheduleEntryId }) => scheduleEntryId)).toEqual([
    "entry-1",
    "entry-2",
    "entry-2",
  ]);
  expect(JSON.stringify(logger)).not.toContain("branding");
  await stopSession(session, child, retry);
});

it("draws the bug at a tune, for a prepared item, and in its software retry", async () => {
  const [next, retry] = [new FakeProcess(), new FakeProcess()];
  const { child, logger, packager, spawner } = createPackagerHarness(
    [next, retry],
    { currentEncoder: () => VAAPI },
  );
  const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
  await write(child, usablePacket("first"));
  const preparation = await session.prepare(second);
  await fail(next);
  await write(retry, usablePacket("retry"));

  expect(spawner.spawnCalls).toHaveLength(3);
  for (const { args } of spawner.spawnCalls) {
    expect(args.join(" ")).toContain(
      `movie=${escapeFilterValue(BUG.logoPath)}:`,
    );
  }
  expect(contextsOf(logger.warns, "station_logo_missing")).toEqual([]);
  preparation.commit();
  await stopSession(session, child, retry);
});

it("keeps the bug when an item starts again after a crash, but never draws it on the card before", async () => {
  const [card, restart] = [new FakeProcess(), new FakeProcess()];
  const { child, packager, spawner } = createPackagerHarness([card, restart]);
  const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
  await write(child, usablePacket("first"));
  child.exit({ code: null, signal: "SIGSEGV" });
  await settlePromises(3);

  const [, cardArgs, restartArgs] = spawner.spawnCalls.map(({ args }) =>
    args.join(" "),
  );
  expect(cardArgs).toContain("text=Programming offline");
  expect(cardArgs).not.toMatch(/movie=|overlay/);
  expect(restartArgs).toContain("overlay=x=W-w-44:y=44");
  await stopSession(session, card, restart);
});

it.each([
  ["on the air", true],
  ["before it is ready", false],
])(
  "starts a program that crashed %s again without its bug when the logo is gone since",
  async (_label, aired) => {
    let present = true;
    const [card, restart] = [new FakeProcess(), new FakeProcess()];
    const { child, logger, packager, spawner } = createPackagerHarness(
      aired ? [card, restart] : [restart],
      { isLogoPresent: () => present },
    );
    const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
    if (aired) await write(child, usablePacket("first"));
    present = false;
    child.exit({ code: null, signal: "SIGSEGV" });
    await settlePromises(3);

    const args = spawner.spawnCalls.at(-1)?.args ?? [];
    expect(args).toContain(first.mediaPath);
    expect(args.join(" ")).not.toMatch(/movie=|overlay/);
    const plan = contextsOf(logger.infos, "signal_item_planned").at(-1);
    expect(plan).not.toHaveProperty("stationBug");
    expect(plan?.reasons).not.toContainEqual({ rule: "station_bug" });
    expect(contextsOf(logger.warns, "station_logo_missing")).toHaveLength(1);
    if (!aired) {
      expect(session.describe().plan).not.toHaveProperty("stationBug");
    }
    await stopSession(session, ...(aired ? [card] : []), restart);
  },
);

it("goes on without its bug when FFmpeg ends over a logo that is gone, and gives up as ever when it ends over something else", async () => {
  let present = true;
  const [card, restart] = [new FakeProcess(), new FakeProcess()];
  const { child, logger, packager, spawner } = createPackagerHarness(
    [card, restart],
    { isLogoPresent: () => present },
  );
  const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
  await write(child, usablePacket("first"));
  present = false;
  // Not a crash: how FFmpeg ends when it opens the logo again and cannot.
  await fail(child);

  expect(spawner.spawnCalls).toHaveLength(3);
  const args = spawner.spawnCalls[2]?.args ?? [];
  expect(args).toContain(first.mediaPath);
  expect(args.join(" ")).not.toContain("movie=");
  expect(contextsOf(logger.warns, "station_logo_missing")).toHaveLength(1);

  // It draws no logo now, so this is the file's own fault, and nothing follows.
  await fail(restart);
  expect(spawner.spawnCalls).toHaveLength(3);
  await stopSession(session, card);
});

it("retries in software without its bug when the logo is gone since the graphics chip started", async () => {
  let present = true;
  const retry = new FakeProcess();
  const { child, packager, spawner } = createPackagerHarness([retry], {
    currentEncoder: () => VAAPI,
    isLogoPresent: () => present,
  });
  const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
  present = false;
  await fail(child);

  const [hardware, software] = spawner.spawnCalls.map(({ args }) => args);
  expect(hardware?.join(" ")).toContain("movie=");
  expect(videoEncoderOf(software ?? [])).toBe("libx264");
  expect(software?.join(" ")).not.toContain("movie=");
  await stopSession(session, retry);
});

it.each([
  ["as it is", BUG.logoPath],
  ["as the filters spell it", escapeFilterValue(BUG.logoPath)],
])(
  "logs why FFmpeg failed with the logo's path redacted, %s",
  async (_form, path) => {
    const card = new FakeProcess();
    const { child, logger, packager } = createPackagerHarness([card]);
    const session = packager.start(first, DEFAULT_BROADCAST_PROFILE);
    child.writeStderr(`Failed to avformat_open_input '${path}'\n`);
    await fail(child);

    expect(logger.errors.map(({ context }) => context)).toMatchObject([
      { stderrSummary: "Failed to avformat_open_input '[redacted]'" },
    ]);
    expect(JSON.stringify(logger)).not.toContain("branding");
    await stopSession(session, card);
  },
);

it("looks for the logo on disk unless told how", async () => {
  const directory = await mkdtemp(join(tmpdir(), "krazitv-logo-"));
  try {
    const logoPath = join(directory, "logo.png");
    const drawn = async (): Promise<boolean> => {
      const { child, packager, spawner } = createPackagerHarness([], {
        isLogoPresent: undefined,
      });
      const session = packager.start(
        initialItem({ stationBug: { ...BUG, logoPath } }),
        DEFAULT_BROADCAST_PROFILE,
      );
      await stopSession(session, child);
      return spawner.spawnCalls[0]?.args.join(" ").includes("overlay") ?? false;
    };

    expect(await drawn()).toBe(false);
    await writeFile(logoPath, "");
    expect(await drawn()).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
