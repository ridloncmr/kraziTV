// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  openFromShortcut,
  openShortcut,
  renderDesktopShell,
} from "../testing/auth-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
import { elapse } from "../testing/fake-time.js";
import { mediaRoot, waitingRoot } from "../testing/scan-fixtures.js";
import { trayIcon } from "../testing/tray-queries.js";

afterEach(() => {
  cleanup();
  // Windows reopen where a test left them unless the memory is cleared.
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const PATH = "/settings/quick-look";
const ROOTS = "/media-roots";
const on = { enabled: true, looking: false };
const off = { enabled: false, looking: false };
const looking = { enabled: true, looking: true };
const serverError = { error: { code: "internal_error", message: "boom" } };
const STARTED =
  "kraziTV started looking for new files. Any it finds will show in Media Library.";

/** One of the window's buttons. */
function button(window: HTMLElement, name: string) {
  return within(window).getByRole<HTMLButtonElement>("button", { name });
}

/** The task's one tick box. */
function box(window: HTMLElement) {
  return within(window).getByRole<HTMLInputElement>("checkbox", {
    name: "Look for new files every day",
  });
}

/** Opens the task over the setting the server reports. */
async function openLookTask(report: typeof on) {
  const { api, window } = await openFromShortcut();
  api.reply(PATH, report);
  fireEvent.click(button(window, "Look for new files"));
  await waitFor(() => box(window));
  return { api, window };
}

/** What was saved, in order. */
function saves(api: BrowserApi) {
  return api
    .requestsTo(PATH)
    .filter((request) => request.method === "PUT")
    .map((request) => request.body);
}

/** Boots the shell under fake timers, with Account Settings on the task. */
async function openUnderFakeTime(report: typeof on) {
  vi.useFakeTimers();
  const api = new BrowserApi();
  api.reply("/health", { status: "ok" });
  api.reply(ROOTS, [mediaRoot()]);
  api.reply(PATH, report);
  renderDesktopShell(api);
  await elapse(0);
  const window = openShortcut("Account Settings");
  fireEvent.click(button(window, "Look for new files"));
  await elapse(0);
  /** How often `path` was read so far. */
  const reads = (path: string) =>
    api.requestsTo(path).filter((request) => request.method === "GET").length;
  return { api, window, reads };
}

/** Lets `count` polls pass one at a time, as React applies each before the next. */
async function poll(count: number) {
  for (let done = 0; done < count; done += 1) await elapse(3_000);
}

/** Ticks the box and saves, as the server starts a look. */
async function turnOn(api: BrowserApi, window: HTMLElement) {
  api.reply(PATH, looking, "PUT");
  api.reply(PATH, looking);
  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));
  await elapse(0);
}

it.each([
  ["ticked while the look is on", on, true],
  ["unticked while it is off", off, false],
  ["ticked and usable while a look runs", looking, true],
])("shows the box %s", async (_, report, checked) => {
  const { window } = await openLookTask(report);

  expect(box(window).checked).toBe(checked);
  expect(box(window).matches(":disabled")).toBe(false);
  expect(button(window, "Save").matches(":disabled")).toBe(false);
  within(window).getByText(/wakes sleeping drives/);
  expect(within(window).queryByText("Working… Please wait.")).toBeNull();
});

it("saves the look off, returns home, and re-reads the roots", async () => {
  const { api, window } = await openLookTask(on);
  api.reply(PATH, off, "PUT");

  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));

  await within(window).findByRole("button", { name: "Look for new files" });
  expect(saves(api)).toEqual([{ enabled: false }]);
  await waitFor(() => expect(api.readAfterLastWrite(ROOTS)).toBe(true));
  // Nothing started, so nothing is announced.
  expect(within(window).queryByText(STARTED)).toBeNull();
});

it("keeps the tick and says why when a save fails", async () => {
  const { api, window } = await openLookTask(on);
  api.reply(PATH, serverError, "PUT", 500);

  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));

  expect((await within(window).findByRole("alert")).textContent).toMatch(
    /^kraziTV hit a problem/,
  );
  expect(box(window).checked).toBe(false);
  expect(api.readAfterLastWrite(ROOTS)).toBe(false);
});

it("saves nothing on Cancel", async () => {
  const { api, window } = await openLookTask(on);

  fireEvent.click(box(window));
  fireEvent.click(button(window, "Cancel"));

  expect(button(window, "Look for new files")).toBeTruthy();
  expect(saves(api)).toEqual([]);
});

it("cannot save before the setting is read, and says why it could not be", async () => {
  const { api, window } = await openFromShortcut();
  api.reply(PATH, serverError, "GET", 500);
  fireEvent.click(button(window, "Look for new files"));

  expect((await within(window).findByRole("alert")).textContent).toMatch(
    /^kraziTV hit a problem/,
  );
  expect(button(window, "Save").disabled).toBe(true);
  expect(within(window).queryByRole("checkbox")).toBeNull();
});

it("follows a look turned on until it ends, then reads the roots once more", async () => {
  const { api, window, reads } = await openUnderFakeTime(off);
  await turnOn(api, window);
  within(window).getByText(STARTED);

  // A dead drive can hold a look for minutes; a failed read does not end it.
  await poll(20);
  api.reply(PATH, serverError, "GET", 500);
  await poll(3);
  api.reply(PATH, looking);
  const [setting, roots] = [reads(PATH), reads(ROOTS)];
  await poll(3);
  expect(reads(PATH)).toBeGreaterThanOrEqual(setting + 3);
  expect(reads(ROOTS)).toBeGreaterThanOrEqual(roots + 3);

  api.reply(PATH, on);
  await poll(1);
  const lastRead = (path: string) =>
    api.requests.findLastIndex((request) => request.path === path);
  expect(lastRead(ROOTS)).toBeGreaterThan(lastRead(PATH));
  const stopped = [reads(PATH), reads(ROOTS)];
  await poll(5);
  expect([reads(PATH), reads(ROOTS)]).toEqual(stopped);
});

it("shows each count in a Media Library already in front as soon as Gregg has it, while a dead drive holds the look", async () => {
  const { api, window } = await openUnderFakeTime(off);
  await turnOn(api, window);
  fireEvent.click(button(window, "Close Account Settings"));
  const library = openShortcut("Media Library");
  await elapse(0);
  expect(within(library).queryByText(/new files?$/)).toBeNull();

  // The healthy root has answered; the look still waits for the other.
  const dead = mediaRoot({ id: "dead", path: "/media/dead" });
  api.reply(ROOTS, [waitingRoot("TV Shows", 12), dead]);
  await poll(1);
  expect(trayIcon("12 new files found")).toBeTruthy();
  within(library).getByText("12 new files");

  // Counts that stay as they are reload no window.
  const reviews = api.requestsTo("/metadata/match-reviews").length;
  await poll(5);
  expect(api.requestsTo("/metadata/match-reviews")).toHaveLength(reviews);
});

it("follows a second look after an earlier one ended", async () => {
  const { api, window, reads } = await openUnderFakeTime(off);
  await turnOn(api, window);
  api.reply(PATH, off);
  await poll(1);
  fireEvent.click(button(window, "Look for new files"));
  await elapse(0);

  await turnOn(api, window);
  const setting = reads(PATH);
  await poll(2);

  expect(reads(PATH)).toBeGreaterThanOrEqual(setting + 2);
});

it("stops following a look that is turned off", async () => {
  const { api, window, reads } = await openUnderFakeTime(off);
  await turnOn(api, window);
  fireEvent.click(button(window, "Look for new files"));
  await elapse(0);
  api.reply(PATH, off, "PUT");
  api.reply(PATH, off);

  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));
  await elapse(0);
  expect(api.readAfterLastWrite(ROOTS)).toBe(true);
  const stopped = [reads(PATH), reads(ROOTS)];
  await poll(5);

  expect([reads(PATH), reads(ROOTS)]).toEqual(stopped);
});

it("still tells the shell when Account Settings closes before the save answers", async () => {
  const { api, window, reads } = await openUnderFakeTime(off);
  api.hold(PATH, "PUT");
  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));
  fireEvent.click(button(window, "Close Account Settings"));
  const before = reads(ROOTS);

  api.reply(PATH, looking);
  api.release(PATH, looking, "PUT");
  await elapse(0);
  await poll(2);

  expect(reads(ROOTS)).toBeGreaterThanOrEqual(before + 3);
});

it("leaves Set up TMDB open when it was opened before the save answered", async () => {
  const { api, window } = await openUnderFakeTime(off);
  api.reply("/metadata/tmdb-key", { configured: false });
  api.hold(PATH, "PUT");
  fireEvent.click(box(window));
  fireEvent.click(button(window, "Save"));
  const library = openShortcut("Media Library");
  await elapse(0);
  fireEvent.click(
    within(library).getByRole("button", { name: "Set up TMDB…" }),
  );
  const token = within(window).getByLabelText("API Read Access Token");

  api.release(PATH, looking, "PUT");
  await elapse(0);

  expect(token.isConnected).toBe(true);
});
