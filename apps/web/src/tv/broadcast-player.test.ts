// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Mpegts from "mpegts.js";
import { BrowserApi } from "../testing/browser-api.js";
import { fakeMpegts } from "../testing/fake-mpegts.js";
import { FakeVideo } from "../testing/fake-video.js";
import { startBroadcast, type BroadcastProblem } from "./broadcast-player.js";

vi.mock("mpegts.js", async (importOriginal) => {
  const { fakeMpegts } = await import("../testing/fake-mpegts.js");
  const real = await importOriginal<{ default: typeof Mpegts }>();
  return fakeMpegts.module(real.default);
});

let api: BrowserApi;
beforeEach(() => {
  api = new BrowserApi();
  vi.stubGlobal("fetch", api.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fakeMpegts.reset();
});

/** Starts a broadcast and waits for its player, recording each problem it reports. */
async function start(video = document.createElement("video")) {
  const problems: BroadcastProblem[] = [];
  const playback = startBroadcast(
    video,
    "http://ui.test/channels/one/stream",
    (problem) => problems.push(problem),
  );
  await vi.waitFor(() => expect(fakeMpegts.loaded).toBe(true));
  return { playback, problems };
}

/** Drops the connection mid-stream, as Chromium reports it. */
const dropStream = () =>
  fakeMpegts.raise("error", "NetworkError", "UnrecoverableEarlyEof", {
    code: undefined,
    msg: "Fetch stream meet Early-EOF",
  });

it("says the broadcast ended when its connection drops while kraziTV still answers", async () => {
  api.reply("/health", { status: "ok" });
  const { problems } = await start();

  dropStream();
  await vi.waitFor(() => expect(problems).toEqual([{ kind: "ended" }]));
});

it("says kraziTV is unreachable when its connection drops and nothing answers", async () => {
  api.handle("/health", () => Promise.reject(new TypeError("Failed to fetch")));
  const { problems } = await start();

  dropStream();
  await vi.waitFor(() => expect(problems).toEqual([{ kind: "unreachable" }]));
});

it("reports a refused tune by its status without asking whether kraziTV answers", async () => {
  const { problems } = await start();

  fakeMpegts.raise("error", "NetworkError", "HttpStatusCodeInvalid", {
    code: 409,
    msg: "Conflict",
  });
  expect(problems).toEqual([{ kind: "refused", status: 409 }]);
  expect(api.requests).toEqual([]);
});

it("reports nothing for a dropped stream once stopped, though kraziTV answers later", async () => {
  api.hold("/health");
  const { playback, problems } = await start();

  dropStream();
  await vi.waitFor(() => expect(api.requestsTo("/health")).toHaveLength(1));
  playback.stop();
  api.release("/health", { status: "ok" });
  await new Promise((resolve) => setTimeout(resolve));
  expect(problems).toEqual([]);
});

describe("a hole where the picture changes size", () => {
  const { HAVE_METADATA, HAVE_CURRENT_DATA } = HTMLMediaElement;
  let video: FakeVideo;
  beforeEach(() => {
    video = new FakeVideo();
  });

  it("is skipped once the clock reaches it, not before", async () => {
    await start(video.element);
    video.receive([
      [0, 10],
      [10.2, 15],
    ]);

    video.playTo(9.95);
    expect(video.seeks).toEqual([]);
    video.playTo(10);
    expect(video.seeks).toEqual([10.2]);
  });

  it("is left behind in place, once, when the clock ran past it with the sound", async () => {
    await start(video.element);
    video.receive([
      [0, 10],
      [10.2, 15],
    ]);

    video.playTo(10.4);
    video.playTo(10.6);
    video.receive([
      [0, 10],
      [10.2, 16],
    ]);
    expect(video.seeks).toEqual([10.4]);
  });

  it("is skipped when playback starts too close before it to ever begin", async () => {
    await start(video.element);
    video.playTo(9.95);

    video.receive(
      [
        [0, 10],
        [10.2, 15],
      ],
      HAVE_METADATA,
    );
    expect(video.seeks).toEqual([10.2]);
  });

  it("is skipped by a player stuck just before it though no more data arrives", async () => {
    await start(video.element);
    video.receive([
      [0, 10],
      [10.2, 15],
    ]);
    video.playTo(9.95);
    expect(video.seeks).toEqual([]);

    video.wait();
    expect(video.seeks).toEqual([10.2]);
  });

  it("does not cut short a player buffering well before it", async () => {
    await start(video.element);
    video.playTo(9);

    video.receive(
      [
        [0, 10],
        [10.2, 15],
      ],
      HAVE_METADATA,
    );
    expect(video.seeks).toEqual([]);
  });

  it("waits for a paused player to play again", async () => {
    await start(video.element);
    video.paused = true;
    video.playTo(10);
    video.receive([
      [0, 10],
      [10.2, 15],
    ]);
    expect(video.seeks).toEqual([]);

    video.paused = false;
    video.playTo(10);
    expect(video.seeks).toEqual([10.2]);
  });

  it("costs one seek when a hidden page's clock passes two before it ticks", async () => {
    await start(video.element);
    video.receive([
      [0, 10],
      [10.2, 12],
      [12.2, 20],
    ]);

    video.playTo(13);
    video.playTo(14);
    expect(video.seeks).toEqual([13]);
  });

  it("is skipped on the next channel too, though its times start over", async () => {
    const first = await start(video.element);
    video.receive([
      [0, 100],
      [100.2, 105],
    ]);
    video.playTo(100);
    first.playback.stop();
    video.playTo(0);
    video.receive([
      [0, 5],
      [5.2, 9],
    ]);
    // Nothing is skipped for a broadcast already left.
    video.playTo(5);
    expect(video.seeks).toEqual([100.2]);

    await start(video.element);
    video.playTo(5);
    expect(video.seeks).toEqual([100.2, 5.2]);
  });

  it("is not mistaken for picture that is late or for the broadcast's end", async () => {
    await start(video.element);
    video.receive([[0, 10]], HAVE_CURRENT_DATA);
    video.playTo(10);
    video.receive([[0, 12]]);
    video.playTo(12);
    expect(video.seeks).toEqual([]);
  });
});
