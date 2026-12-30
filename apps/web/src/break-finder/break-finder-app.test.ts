// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import { breakScanStatus } from "../testing/break-scan-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
import { elapse } from "../testing/fake-time.js";
import { BreakFinderApp } from "./break-finder-app.js";

const NOTHING_LEFT = { checking: 0, upNext: 0, checked: 12, failed: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 29, 18));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens Break Finder on a server that reports `status`, and lets it load. */
async function openBreakFinder(status: BreakScanStatus) {
  const api = new BrowserApi();
  api.reply("/break-scan", status);
  return openOn(api);
}

/** Opens Break Finder on a server a test set up itself, and lets it load. */
async function openOn(api: BrowserApi) {
  api.reply("/break-scan/files", { items: [], total: 0 });
  vi.stubGlobal("fetch", api.fetch);
  const view = render(createElement(BreakFinderApp, { visible: true }));
  await elapse(0);
  return { api, view, text: () => view.container.textContent };
}

/** The button that holds the work back or lets it go on, whichever is offered. */
const pauseButton = () =>
  screen.queryByRole("button", { name: /^(Pause|Resume)$/ });

it("shows how far it is, how long is left, and what to expect while it runs", async () => {
  const { text } = await openBreakFinder(breakScanStatus());

  expect(screen.getByRole("status").textContent).toBe("Looking for breaks");
  expect(text()).toContain("Looking for breaks: 1,204 of 12,455 files checked");
  const bar = screen.getByRole("progressbar", { name: "Files checked" });
  expect(bar.getAttribute("aria-valuenow")).toBe("1204");
  expect(bar.getAttribute("aria-valuemax")).toBe("12455");
  expect(text()).toContain("Next 24 hours of shows ready in about 50 minutes");
  expect(text()).toContain("Everything ready in about 1 day");
  expect(text()).toContain(
    "This can take days for a large library and keeps your processor busy. Faster computers finish sooner, and your channels keep playing.",
  );
});

it("says it is working out the time until enough files have finished", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({ nextDayMsLeft: null, allMsLeft: null }),
  );
  expect(text()).toContain("Working out how long this will take…");
  expect(text()).not.toContain("ready in");
});

it("says why nothing is checked while FFmpeg cannot be started, and promises no time", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({ cannotUseFfmpeg: true }),
  );
  expect(screen.getByRole("status").textContent).toBe(
    "Nothing can be checked right now",
  );
  expect(text()).toContain("1,204 of 12,455 files checked");
  expect(text()).toContain(
    "kraziTV can't use FFmpeg, the program it checks files with. It may be missing or damaged. Files stay in line until it works.",
  );
  expect(text()).not.toContain("ready in");
});

it("blames the media scan it waits for, not an FFmpeg that may work by now", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({ state: "waiting_for_media_scan", cannotUseFfmpeg: true }),
  );
  expect(screen.getByRole("status").textContent).toBe(
    "Waiting for a media scan to finish",
  );
  expect(text()).not.toContain("FFmpeg");
});

it("still says it is paused while FFmpeg cannot be started", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({ state: "paused", cannotUseFfmpeg: true }),
  );
  expect(screen.getByRole("status").textContent).toBe("Paused");
  expect(text()).toContain("kraziTV can't use FFmpeg");
});

it("says nothing of FFmpeg once no file is left that needs it", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({
      state: "caught_up",
      counts: NOTHING_LEFT,
      cannotUseFfmpeg: true,
    }),
  );
  expect(text()).toContain("All caught up");
  expect(text()).not.toContain("FFmpeg");
});

it("says it waits for a media scan", async () => {
  await openBreakFinder(breakScanStatus({ state: "waiting_for_media_scan" }));
  expect(screen.getByRole("status").textContent).toBe(
    "Waiting for a media scan to finish",
  );
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

it("says how many files are left while paused", async () => {
  const { text } = await openBreakFinder(breakScanStatus({ state: "paused" }));
  expect(text()).toContain("Paused: 11,251 files left");
  expect(screen.getByRole("progressbar")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
});

it("says when the last file finished once all are checked, with nothing to pause", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({
      state: "caught_up",
      counts: { ...NOTHING_LEFT, checked: 12_455 },
      lastFinishedAt: new Date(2026, 11, 29, 15, 12).toISOString(),
      nextDayMsLeft: 0,
      allMsLeft: 0,
    }),
  );
  expect(text()).toContain(
    "All caught up: 12,455 files checked, last one today at 3:12 PM",
  );
  expect(pauseButton()).toBeNull();
  expect(text()).not.toContain("ready in");
});

it("says there is nothing to check yet, and how to change that, with nothing to pause", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({
      state: "nothing_to_check",
      counts: { ...NOTHING_LEFT, checked: 0 },
      totalCount: 0,
      lastFinishedAt: null,
      nextDayMsLeft: null,
      allMsLeft: null,
    }),
  );
  expect(screen.getByRole("status").textContent).toBe("Nothing to check yet.");
  expect(text()).toContain(
    "Add commercials to a channel and its shows are checked.",
  );
  expect(pauseButton()).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

/** Only clips are being measured, and no show or movie is left to check. */
const MEASURING = breakScanStatus({
  state: "measuring_loudness",
  counts: { ...NOTHING_LEFT, checked: 0 },
  totalCount: 0,
  lastFinishedAt: null,
  nextDayMsLeft: null,
  allMsLeft: null,
});
const MEASURING_TITLE = "Measuring how loud commercials and other clips are";

it("says it is measuring clips, with a pause and nothing about files checked", async () => {
  const { api, text } = await openBreakFinder(MEASURING);
  expect(screen.getByRole("status").textContent).toBe(MEASURING_TITLE);
  expect(text()).not.toContain("files checked");
  expect(text()).not.toContain("Working out");
  expect(screen.queryByRole("progressbar")).toBeNull();

  api.handle(
    "/break-scan/pause",
    () => {
      api.reply("/break-scan", { ...MEASURING, state: "paused" });
      return api.response(null, 204);
    },
    "POST",
  );
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await elapse(0);
  expect(screen.getByRole("status").textContent).toBe("Paused");
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
});

it("says it is measuring clips while the shows in line wait behind them", async () => {
  const { text } = await openBreakFinder(
    breakScanStatus({
      state: "measuring_loudness",
      counts: { checking: 0, upNext: 11_251, checked: 1_204, failed: 3 },
    }),
  );
  expect(text()).toContain(`${MEASURING_TITLE}: 1,204 of 12,455 files checked`);
  expect(screen.getByRole("progressbar")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

it("says FFmpeg cannot be used with only clips left, which can be paused", async () => {
  const { text } = await openBreakFinder({
    ...MEASURING,
    cannotUseFfmpeg: true,
  });
  expect(screen.getByRole("status").textContent).toBe(
    "Nothing can be checked right now",
  );
  expect(text()).toContain("kraziTV can't use FFmpeg");
  expect(text()).not.toContain("Measuring");
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

it("says that only clips wait for a media scan, which can be paused", async () => {
  await openBreakFinder({ ...MEASURING, state: "waiting_for_media_scan" });
  expect(screen.getByRole("status").textContent).toBe(
    "Waiting for a media scan to finish",
  );
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

const CHECKED_WHILE_PAUSED =
  "A file you ask to have checked by itself doesn't wait until you resume.";

it.each([
  {
    state: "caught_up",
    waiting: { forRetry: 3, forFile: 0 },
    title: "Nothing can be checked right now: 12 files checked",
    line: "3 files couldn't be checked the first time and will be tried again later.",
  },
  {
    state: "caught_up",
    waiting: { forRetry: 0, forFile: 8_000 },
    title: "Nothing can be checked right now: 12 files checked",
    line: "8,000 files can't be found or read right now. kraziTV checks them when they're back.",
  },
  {
    state: "paused",
    waiting: { forRetry: 0, forFile: 1 },
    title: "Paused: 12 files checked",
    line: "1 file can't be found or read right now. kraziTV checks it once it's back and you resume.",
  },
  {
    state: "paused",
    waiting: { forRetry: 0, forFile: 8_000 },
    title: "Paused: 12 files checked",
    line: "8,000 files can't be found or read right now. kraziTV checks them once they're back and you resume.",
  },
  {
    state: "paused",
    waiting: { forRetry: 3, forFile: 0 },
    title: "Paused: 12 files checked",
    line: "3 files couldn't be checked the first time and will be tried again after you resume.",
  },
] as const)(
  "shows neither progress nor a time left with only waiting files left ($state, $waiting)",
  async ({ state, waiting, title, line }) => {
    const { text } = await openBreakFinder(
      breakScanStatus({
        state,
        waiting,
        counts: NOTHING_LEFT,
        totalCount: 12,
        nextDayMsLeft: 0,
        allMsLeft: 0,
      }),
    );
    expect(text()).toContain(title);
    expect(text()).toContain(line);
    expect(text().includes(CHECKED_WHILE_PAUSED)).toBe(state === "paused");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(text()).not.toContain("ready in");
    // Its files are checked once they can be, unless the owner says not to.
    expect(pauseButton()).toBeTruthy();
  },
);

it("pauses and resumes, and shows each at once", async () => {
  const { api } = await openBreakFinder(breakScanStatus());
  for (const route of ["pause", "resume"] as const)
    api.handle(
      `/break-scan/${route}`,
      () => {
        api.reply(
          "/break-scan",
          breakScanStatus({ state: route === "pause" ? "paused" : "running" }),
        );
        return api.response(null, 204);
      },
      "POST",
    );

  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await elapse(0);
  expect(screen.getByRole("status").textContent).toBe("Paused");

  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await elapse(0);
  expect(screen.getByRole("status").textContent).toBe("Looking for breaks");
  expect(api.requestsTo("/break-scan/pause")).toHaveLength(1);
  expect(api.requestsTo("/break-scan/resume")).toHaveLength(1);
});

const CAUGHT_UP = breakScanStatus({
  state: "caught_up",
  counts: NOTHING_LEFT,
  totalCount: 12,
});

it("keeps focus in the window when Resume goes away once pressed", async () => {
  const { api } = await openBreakFinder({ ...CAUGHT_UP, state: "paused" });
  api.handle(
    "/break-scan/resume",
    () => {
      api.reply("/break-scan", CAUGHT_UP);
      return api.response(null, 204);
    },
    "POST",
  );
  const resume = screen.getByRole("button", { name: "Resume" });
  resume.focus();
  fireEvent.click(resume);
  await elapse(0);
  expect(pauseButton()).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByText("All caught up").parentElement,
  );
});

it("keeps focus in the window when Pause goes away with the last file", async () => {
  const { api } = await openBreakFinder(breakScanStatus());
  screen.getByRole("button", { name: "Pause" }).focus();
  api.reply("/break-scan", CAUGHT_UP);
  await elapse(1_000);
  expect(pauseButton()).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByText("All caught up").parentElement,
  );
});

it("leaves focus where it is when Pause goes away without having it", async () => {
  const { api } = await openBreakFinder(breakScanStatus());
  api.reply("/break-scan", CAUGHT_UP);
  await elapse(1_000);
  expect(pauseButton()).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it("does not take a pause back when the window closes before the server answers", async () => {
  const { api, view } = await openBreakFinder(breakScanStatus());
  api.hold("/break-scan/pause", "POST");
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  view.unmount();
  expect(api.requestsTo("/break-scan/pause")[0]?.signal?.aborted).toBe(false);
});

it("says why a pause failed and goes on showing the work", async () => {
  const { api, text } = await openBreakFinder(breakScanStatus());
  api.reply(
    "/break-scan/pause",
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await elapse(0);
  expect(screen.getByRole("alert").textContent).toBe(
    "kraziTV is busy saving another change. Try again in a moment.",
  );
  expect(text()).toContain("1,204 of 12,455 files checked");
});

it("keeps the last known progress when a read fails, and recovers with the next", async () => {
  const { api, text } = await openBreakFinder(breakScanStatus());
  api.reply(
    "/break-scan",
    { error: { code: "internal_error", message: "broken" } },
    "GET",
    500,
  );
  await elapse(1_000);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(text()).toContain("1,204 of 12,455 files checked");

  api.reply("/break-scan", breakScanStatus());
  await elapse(1_000);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows only the error, and no word for each retry, when the first read fails", async () => {
  const api = new BrowserApi();
  api.reply(
    "/break-scan",
    { error: { code: "internal_error", message: "broken" } },
    "GET",
    500,
  );
  await openOn(api);
  expect(screen.getByRole("alert")).toBeTruthy();
  api.hold("/break-scan");
  await elapse(1_000);
  expect(api.requestsTo("/break-scan")).toHaveLength(2);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

it("reads every second while visible, and never while minimized or closed", async () => {
  const { api, view } = await openBreakFinder(breakScanStatus());
  const reads = () => api.requestsTo("/break-scan").length;
  for (let second = 0; second < 3; second++) await elapse(1_000);
  expect(reads()).toBe(4);

  view.rerender(createElement(BreakFinderApp, { visible: false }));
  await elapse(10_000);
  expect(reads()).toBe(4);

  view.rerender(createElement(BreakFinderApp, { visible: true }));
  await elapse(0);
  expect(reads()).toBe(5);

  view.unmount();
  await elapse(10_000);
  expect(reads()).toBe(5);
});
