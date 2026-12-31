import { readFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { cleanUpTestEnvironment } from "../../server/src/testing/test-environment.js";
import { startScheduleScenarioServer } from "../../server/src/testing/schedule-server.js";
import {
  detachBrowserApi,
  injectBrowserApi,
} from "../src/testing/injected-api.js";
import { declineTmdbReminder } from "../src/testing/declined-tmdb-reminder.js";

// The scenario's seeded media root and missing TMDB key would open the
// TMDB balloon by itself; this file is not about reminders.
test.beforeEach(({ page }) => declineTmdbReminder(page));
let streamServer: Server | undefined;
test.afterEach(async ({ page }) => {
  await detachBrowserApi(page);
  streamServer?.closeAllConnections();
  streamServer?.close();
  streamServer = undefined;
  await cleanUpTestEnvironment();
});

/**
 * Answers the stream route with one whole committed recording, which ends the
 * broadcast once it has arrived; TV plays what it holds to the end. Call it
 * after the API route is set, so it answers the stream route first. Returns
 * the paths of the streams TV has asked for so far.
 */
async function fulfillStream(page: Page, fixture: string): Promise<string[]> {
  const body = await readFile(new URL(`fixtures/${fixture}`, import.meta.url));
  const streams: string[] = [];
  await page.route("http://127.0.0.1:3000/channels/*/stream", (route) => {
    streams.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "video/MP2T",
        "Access-Control-Allow-Origin": "http://127.0.0.1:5173",
      },
      body,
    });
  });
  return streams;
}

/**
 * TV plays a channel's MPEG-TS stream through mpegts.js and Media Source
 * Extensions in real Chromium. The browser test job has no FFmpeg, so the
 * stream route answers with three seconds of a committed test pattern; the
 * rest of the API is the real server.
 */
test("TV plays a channel's stream in the browser and says when the broadcast stops", async ({
  page,
}) => {
  const { server } = await startScheduleScenarioServer();
  await injectBrowserApi(page, server);
  const streams = await fulfillStream(page, "test-pattern.mpegts");
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "TV", exact: true })
    .click();
  const tv = page.getByRole("region", { name: "TV", exact: true });
  const video = tv.getByLabel("69 Example Channel");

  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(1);
  expect(streams).toEqual(["/channels/channel-fixture-001/stream"]);
  expect(
    await video.evaluate(
      (element: HTMLVideoElement) =>
        element.getVideoPlaybackQuality().totalVideoFrames,
    ),
  ).toBeGreaterThan(20);
  // The pattern's three seconds end the response, as a stopped broadcast does.
  await expect(tv.getByRole("alert")).toContainText("The broadcast stopped.");
});

/** Answers every request with a stream that `send` writes over a real socket, and returns its URL. */
async function serveStream(
  send: (response: ServerResponse) => void,
): Promise<string> {
  const started = createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "video/MP2T",
      "Access-Control-Allow-Origin": "http://127.0.0.1:5173",
    });
    send(response);
  });
  streamServer = started;
  await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}/`;
}

/**
 * Serves the test pattern, then drops the connection without ending the
 * response, as the server drops a restarted channel's viewers. A fulfilled
 * route can only end cleanly, which TV reads otherwise.
 */
async function startDroppingServer(): Promise<string> {
  const pattern = await readFile(
    new URL("fixtures/test-pattern.mpegts", import.meta.url),
  );
  return serveStream((response) => {
    response.write(pattern, () => setTimeout(() => response.destroy(), 500));
  });
}

/**
 * Serves a kraziTV broadcast that goes from 160x90 to 128x96 about half a
 * second in: two test patterns, encoded and spliced by SignalPackager at a
 * cut that leaves a hole in Chromium's picture. As a live channel does, it
 * sends the backlog at once and the rest over time, and stays connected after
 * the recording runs out.
 */
async function startSizeChangeServer(): Promise<string> {
  const recording = await readFile(
    new URL("fixtures/size-change.mpegts", import.meta.url),
  );
  const backlog = 45_000;
  return serveStream((response) => {
    response.write(recording.subarray(0, backlog));
    let sent = backlog;
    const live = setInterval(() => {
      response.write(recording.subarray(sent, (sent += 4_000)));
      if (sent >= recording.length) clearInterval(live);
    }, 200);
    response.on("close", () => clearInterval(live));
  });
}

for (const { start, leadS } of [
  { start: "well before", leadS: undefined },
  { start: "just before", leadS: 0.04 },
])
  test(`TV keeps the picture moving when it starts ${start} a change of picture size`, async ({
    page,
  }) => {
    const { server } = await startScheduleScenarioServer();
    await injectBrowserApi(page, server);
    const url = await startSizeChangeServer();
    await page.route("http://127.0.0.1:3000/channels/*/stream", (route) =>
      route.continue({ url }),
    );
    await page.goto("/");
    await page
      .getByLabel("Desktop programs")
      .getByRole("button", { name: "TV", exact: true })
      .click();
    const video = page
      .getByRole("region", { name: "TV", exact: true })
      .getByLabel("69 Example Channel");

    // Waits in the page, because the clock reaches the hole a third of a
    // second after TV starts. Without a hole this never ends and fails.
    const resumesAt = await video.evaluate(
      async (element: HTMLVideoElement, leadS) => {
        const showFrame: VideoFrameRequestCallback = (_now, { mediaTime }) => {
          element.dataset.pictureAt = String(mediaTime);
          element.requestVideoFrameCallback(showFrame);
        };
        element.requestVideoFrameCallback(showFrame);
        while (element.buffered.length < 2)
          await new Promise((resolve) => setTimeout(resolve));
        if (leadS !== undefined)
          element.currentTime = element.buffered.end(0) - leadS;
        return element.buffered.start(1);
      },
      leadS,
    );
    // The clock alone proves nothing: it runs on with the sound for three
    // seconds after the picture stops.
    await expect
      .poll(() =>
        video.evaluate((element) => Number(element.dataset.pictureAt)),
      )
      .toBeGreaterThan(resumesAt + 0.5);
  });

/**
 * Notes every picture TV shows from here on: when it came, and how bright its
 * middle is, from 0 to 255.
 */
function notePictures(video: Locator) {
  return video.evaluateHandle((element: HTMLVideoElement) => {
    const pictures: { atMs: number; brightness: number }[] = [];
    const canvas = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    });
    const note: VideoFrameRequestCallback = (atMs) => {
      const { videoWidth, videoHeight } = element;
      canvas?.drawImage(element, -videoWidth / 2, -videoHeight / 2);
      const [brightness = Number.NaN] =
        canvas?.getImageData(0, 0, 1, 1).data ?? [];
      pictures.push({ atMs, brightness });
      element.requestVideoFrameCallback(note);
    };
    element.requestVideoFrameCallback(note);
    return pictures;
  });
}

/**
 * Plays a show, a break of two clips of other sizes and frame rates, and the
 * show again, joined by SignalPackager with one FFmpeg process each, as a break
 * airs. The show is light, its first clip gray, and its second dark.
 */
test("TV plays a show through a break and back without freezing", async ({
  page,
}) => {
  const { server } = await startScheduleScenarioServer();
  await injectBrowserApi(page, server);
  await fulfillStream(page, "break.mpegts");
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "TV", exact: true })
    .click();
  const tv = page.getByRole("region", { name: "TV", exact: true });
  const video = tv.getByLabel("69 Example Channel");
  const noted = await notePictures(video);

  // The recording runs 13.7 s, its last 3.6 s back in the show.
  await expect
    .poll(
      () => video.evaluate((element: HTMLVideoElement) => element.currentTime),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(13);

  const pictures = await noted.jsonValue();
  const looks = pictures.map(({ brightness }) =>
    brightness > 180 ? "show" : brightness > 112 ? "first clip" : "second clip",
  );
  expect(looks.filter((look, index) => look !== looks[index - 1])).toEqual([
    "show",
    "first clip",
    "second clip",
    "show",
  ]);
  const waits = pictures
    .slice(1)
    .map(({ atMs }, index) => atMs - (pictures[index]?.atMs ?? 0));
  // A splice held a picture 83 ms at most when measured; CI may drop a few.
  expect(Math.max(...waits)).toBeLessThan(500);
  // One stretch of picture and sound, so TV had no hole to seek past.
  expect(
    await video.evaluate(
      (element: HTMLVideoElement) => element.buffered.length,
    ),
  ).toBe(1);
});

/**
 * What Web Audio reads from TV while it plays the whole buffer again: the
 * loudest sample in each of the six channels the browser decoded, and in its
 * own fold to stereo, about every 20 ms.
 */
function readSoundLevels(video: Locator) {
  return video.evaluate(async (element: HTMLVideoElement) => {
    const context = new AudioContext();
    const source = context.createMediaElementSource(element);
    /** Splits a node into its channels and returns how to read each one's peak. */
    const meter = (node: AudioNode, channels: number) => {
      const splitter = context.createChannelSplitter(channels);
      node.connect(splitter);
      const analysers = Array.from({ length: channels }, (_, channel) => {
        const analyser = new AnalyserNode(context, { fftSize: 2048 });
        splitter.connect(analyser, channel);
        return analyser;
      });
      const samples = new Float32Array(2048);
      return () =>
        analysers.map((analyser) => {
          analyser.getFloatTimeDomainData(samples);
          return Math.max(...samples);
        });
    };
    const folded = new GainNode(context, {
      channelCount: 2,
      channelCountMode: "explicit",
    });
    source.connect(folded).connect(context.destination);
    const readChannels = meter(source, 6);
    const readFolded = meter(folded, 2);
    await context.resume();
    element.currentTime = 0;
    await element.play();
    const levels = [];
    // The meter hears a full window only once the clock has run a little.
    while (element.currentTime < 1.2) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (element.currentTime > 0.2 && !element.seeking)
        levels.push({ channels: readChannels(), folded: readFolded() });
    }
    return levels;
  });
}

/**
 * Plays a surround channel's splice from a stereo file to a 5.1 file, about
 * 0.6 s in: bars with a different tone for each speaker, encoded and spliced
 * by SignalPackager. `docs/knowledge_base/surround-browser-check.md` holds
 * the two-minute check in Chromium and Firefox that this keeps honest.
 */
test("TV plays a surround channel with sound across a stereo and a 5.1 program", async ({
  page,
}) => {
  const { server } = await startScheduleScenarioServer();
  await injectBrowserApi(page, server);
  await fulfillStream(page, "surround-splice.mpegts");
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "TV", exact: true })
    .click();
  const tv = page.getByRole("region", { name: "TV", exact: true });
  const video = tv.getByLabel("69 Example Channel");
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(1.2);

  const levels = await readSoundLevels(video);

  // The stereo file fills the front left and right only; the 5.1 file all six.
  const loud = levels.map(({ channels }) =>
    channels.map((level) => level > 0.05),
  );
  expect(loud[0]).toEqual([true, true, false, false, false, false]);
  expect(loud.at(-1)).toEqual([true, true, true, true, true, true]);
  // What the owner hears never falls silent, the splice included.
  expect(Math.min(...levels.flatMap(({ folded }) => folded))).toBeGreaterThan(
    0.05,
  );
  // The recording ended; nothing in it was unplayable.
  await expect(tv.getByRole("alert")).toContainText("The broadcast stopped.");
});

for (const { state, answers, words } of [
  {
    state: "kraziTV still answers",
    answers: true,
    words: "The broadcast stopped.",
  },
  {
    state: "kraziTV is gone",
    answers: false,
    words: "Can't reach kraziTV.",
  },
])
  test(`TV says "${words}" when its connection drops and ${state}`, async ({
    page,
  }) => {
    const { server } = await startScheduleScenarioServer();
    await injectBrowserApi(page, server);
    const url = await startDroppingServer();
    await page.route("http://127.0.0.1:3000/channels/*/stream", (route) =>
      route.continue({ url }),
    );
    if (!answers)
      await page.route("http://127.0.0.1:3000/health", (route) =>
        route.abort("connectionrefused"),
      );
    await page.goto("/");
    await page
      .getByLabel("Desktop programs")
      .getByRole("button", { name: "TV", exact: true })
      .click();
    const tv = page.getByRole("region", { name: "TV", exact: true });

    await expect(tv.getByRole("alert")).toContainText(words);
  });
