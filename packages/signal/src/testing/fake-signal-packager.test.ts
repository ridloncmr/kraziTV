import { describe, expect, it } from "vitest";

import type { SignalPlayoutItem } from "../index.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import { FakeSignalPackager } from "./fake-signal-packager.js";

const item = (scheduleEntryId: string): SignalPlayoutItem => ({
  kind: "program",
  channelId: "comedy",
  scheduleEntryId,
  mediaItemId: `media-${scheduleEntryId}`,
  mediaPath: `/media/${scheduleEntryId}.mkv`,
  hasAudio: true,
  hasVideo: true,
  sourceFacts: null,
  sourceHints: null,
  canvasSource: null,
  clipLoudness: null,
  startsAt: 0,
  startOffsetMs: 0,
  mediaOffsetMs: 0,
  airsAt: 0,
  playDurationMs: 30_000,
  blackTailMs: 0,
  stopsMidMedia: false,
});

describe("FakeSignalPackager", () => {
  it("starts a synchronously returned session and records the item", () => {
    const packager = new FakeSignalPackager();

    const session = packager.start(item("entry-1"), DEFAULT_BROADCAST_PROFILE);

    expect(packager.startCalls).toEqual([item("entry-1")]);
    expect(packager.sessions).toEqual([session]);
  });

  it("keeps preparation output-neutral until commit", async () => {
    const packager = new FakeSignalPackager();
    const session = packager.start(item("entry-1"), DEFAULT_BROADCAST_PROFILE);
    const preparation = await session.prepare(item("entry-2"));

    expect(session.committedItems).toEqual([item("entry-1")]);

    preparation.commit();

    expect(session.committedItems).toEqual([item("entry-1"), item("entry-2")]);
    expect(() => preparation.commit()).toThrow(/already committed/i);
  });

  it("discards an unused preparation idempotently and permits another", async () => {
    const packager = new FakeSignalPackager();
    const session = packager.start(item("entry-1"), DEFAULT_BROADCAST_PROFILE);
    const preparation = await session.prepare(item("entry-2"));

    await preparation.discard();
    await preparation.discard();

    expect(session.discardedItems).toEqual([item("entry-2")]);
    expect(() => preparation.commit()).toThrow(/discarded/i);
    await expect(session.prepare(item("entry-3"))).resolves.toBeDefined();
  });

  it("allows only its own current preparation to change the session", async () => {
    const packager = new FakeSignalPackager();
    const firstSession = packager.start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    const secondSession = packager.start(
      item("entry-10"),
      DEFAULT_BROADCAST_PROFILE,
    );
    const firstPreparation = await firstSession.prepare(item("entry-2"));
    await secondSession.prepare(item("entry-11"));

    expect(() => secondSession.commitPreparation(firstPreparation)).toThrow(
      /not owned/i,
    );
    firstPreparation.commit();

    expect(firstSession.committedItems).toEqual([
      item("entry-1"),
      item("entry-2"),
    ]);
    expect(secondSession.committedItems).toEqual([item("entry-10")]);
  });

  it("allows at most one outstanding preparation", async () => {
    const packager = new FakeSignalPackager();
    const session = packager.start(item("entry-1"), DEFAULT_BROADCAST_PROFILE);
    await session.prepare(item("entry-2"));

    await expect(session.prepare(item("entry-3"))).rejects.toThrow(
      /outstanding preparation/i,
    );
  });

  it("stops idempotently and discards an outstanding preparation", async () => {
    const packager = new FakeSignalPackager();
    const session = packager.start(item("entry-1"), DEFAULT_BROADCAST_PROFILE);
    await session.prepare(item("entry-2"));

    await session.stop();
    await session.stop();

    expect(session.stopCalls).toBe(1);
    expect(session.discardedItems).toEqual([item("entry-2")]);
  });

  it("rejects an in-flight preparation before stop settles", async () => {
    const session = new FakeSignalPackager().start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    session.pauseNextPrepare();
    const preparing = session.prepare(item("entry-2"));
    let prepareSettled = false;
    void preparing.catch(() => (prepareSettled = true));

    await session.stop();

    expect(prepareSettled).toBe(true);
    await expect(preparing).rejects.toMatchObject({
      code: "packaging_stopped",
    });
    expect(session.hasOutstandingPreparation).toBe(false);
  });

  it("settles an in-flight discard before stop settles", async () => {
    const session = new FakeSignalPackager().start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    const preparation = await session.prepare(item("entry-2"));
    session.pauseNextDiscard();
    const discarding = preparation.discard();
    let discardSettled = false;
    void discarding.then(() => (discardSettled = true));
    expect(() => preparation.commit()).toThrow(/being discarded/i);

    await session.stop();

    expect(discardSettled).toBe(true);
    expect(session.hasOutstandingPreparation).toBe(false);
  });

  it("leaves a commit the stopping session refuses committed, so a later discard changes nothing", async () => {
    const session = new FakeSignalPackager().start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    const preparation = await session.prepare(item("entry-2"));

    const stopping = session.stop();
    expect(() => preparation.commit()).toThrow(/stopped/i);
    await stopping;

    expect(preparation.pending).toBe(false);
    await expect(preparation.discard()).resolves.toBeUndefined();
    expect(session.committedItems).toEqual([item("entry-1")]);
    expect(session.discardedItems).toEqual([]);
    expect(session.hasOutstandingPreparation).toBe(false);
    expect(session.unreleasedAtStop).toBe(0);
  });

  it("rejects preparation once stopped and makes stale preparations inert", async () => {
    const session = new FakeSignalPackager().start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    const preparation = await session.prepare(item("entry-2"));
    await session.stop();

    await expect(session.prepare(item("entry-3"))).rejects.toMatchObject({
      code: "packaging_stopped",
    });
    await expect(preparation.discard()).resolves.toBeUndefined();
    expect(() => preparation.commit()).toThrow();
    expect(session.committedItems).toEqual([item("entry-1")]);
  });

  it("reports stopped only after cleanup succeeds and permits a retry", async () => {
    const session = new FakeSignalPackager().start(
      item("entry-1"),
      DEFAULT_BROADCAST_PROFILE,
    );
    await session.prepare(item("entry-2"));
    const failure = new Error("FFmpeg process refused discard");
    session.failDiscards(failure);

    await expect(session.stop()).rejects.toBe(failure);
    expect(session.isStopped).toBe(false);

    await session.stop();
    expect(session.isStopped).toBe(true);
    expect(session.discardedItems).toEqual([item("entry-2")]);
  });
});
