// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Mpegts from "mpegts.js";
import { BrowserApi } from "../testing/browser-api.js";
import { fakeMpegts } from "../testing/fake-mpegts.js";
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
async function start() {
  const problems: BroadcastProblem[] = [];
  const playback = startBroadcast(
    document.createElement("video"),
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
