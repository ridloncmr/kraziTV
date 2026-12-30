// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  BreakScanStatus,
  ListedBreakFile,
} from "../../http/contracts/break-scan.js";
import {
  breakScanStatus,
  listedBreakFile,
} from "../../testing/break-scan-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { elapse } from "../../testing/fake-time.js";
import { BreakFinderApp } from "../break-finder-app.js";

const FILES = "/break-scan/files";
const REPLACED =
  "This file was replaced since the last media scan. Scan its folder in Media Library, and kraziTV checks it then.";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Opens Break Finder, on one tab, over a server whose every list holds `files`
 * and says there are `total` of them.
 */
async function openList(
  tab: RegExp,
  files: ListedBreakFile[],
  {
    status,
    total = files.length,
  }: { status?: BreakScanStatus; total?: number } = {},
) {
  const api = new BrowserApi();
  api.reply("/break-scan", status ?? breakScanStatus());
  api.reply(FILES, { items: files, total });
  vi.stubGlobal("fetch", api.fetch);
  const view = render(createElement(BreakFinderApp, { visible: true }));
  await elapse(0);
  await openTab(tab);
  /** What the latest read of a list asked for. */
  const lastQuery = () =>
    Object.fromEntries(api.requestsTo(FILES).at(-1)?.query ?? []);
  return { api, view, lastQuery, text: () => view.container.textContent };
}

/** Opens a tab and lets its list load. */
async function openTab(name: RegExp) {
  fireEvent.click(screen.getByRole("tab", { name }));
  await elapse(0);
}

/** The words in each cell of a file's row. */
function cells(title: string): (string | null)[] {
  const row = screen.getByText(title, {
    exact: false,
    selector: ".text-button",
  });
  return within(row.closest("tr")!)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

/** Has the server accept a file's check and then report `files` in the list. */
function accept(api: BrowserApi, path: string, files: ListedBreakFile[] = []) {
  api.handle(
    path,
    () => {
      api.reply(FILES, { items: files, total: files.length });
      // The server answers with no body at all.
      return api.response(undefined, 202);
    },
    "POST",
  );
}

/** Presses a row's button and lets the server answer. */
async function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await elapse(0);
}

it("counts every list on its tab, in thousands too", async () => {
  await openList(/Checking now/, []);
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "Checking now (6)",
    "Up next (11,245)",
    "Checked (1,204)",
    "Couldn't be checked (3)",
  ]);
});

it("lists the files being checked and how long each has been going", async () => {
  const { lastQuery } = await openList(/Checking now/, [
    listedBreakFile("Pilot", { runningMs: 74_000 }),
  ]);
  expect(lastQuery()).toEqual({
    list: "checking",
    q: "",
    limit: "50",
    offset: "0",
  });
  expect(cells("Pilot")).toEqual([expect.stringContaining("Pilot"), "1:14"]);
  expect(screen.queryByRole("button", { name: /Check.*Pilot/ })).toBeNull();
});

it("lists the files in line and when and where each next airs", async () => {
  const { lastQuery } = await openList(/Up next/, [
    listedBreakFile("Pilot", {
      nextAiring: {
        startsAt: new Date(2026, 11, 29, 20).toISOString(),
        channel: { id: "c", number: "12.1", name: "Northwoods" },
      },
    }),
    listedBreakFile("Finale"),
  ]);
  expect(lastQuery()).toMatchObject({ list: "up_next" });
  expect(cells("Pilot")[1]).toBe("12/29/2026, 8:00 PM on 12.1 · Northwoods");
  expect(cells("Finale")[1]).toBe("Not scheduled");
});

it("moves a file up with Check next, and reads the list and progress again", async () => {
  const pilot = listedBreakFile("Pilot");
  const finale = listedBreakFile("Finale");
  const { api, text } = await openList(/Up next/, [pilot, finale]);
  accept(api, "/media-items/Finale/breaks/check-next", [finale, pilot]);
  await press("Check next: Finale");
  expect(text()).toContain("“Finale” moved up in line.");
  expect(
    screen
      .getAllByRole("button", { name: /Check next/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Check next: Finale", "Check next: Pilot"]);
  expect(api.readAfterLastWrite("/break-scan")).toBe(true);
});

it("still offers Check now on a file in line while paused, which a move does not start", async () => {
  const { api, text } = await openList(/Up next/, [listedBreakFile("Pilot")], {
    status: breakScanStatus({ state: "paused" }),
  });
  expect(text()).toContain(
    "While paused, only files you ask for one at a time are checked, such as with Check now.",
  );
  accept(api, "/media-items/Pilot/breaks/check-next", [
    listedBreakFile("Pilot", { isRequested: true }),
  ]);
  await press("Check next: Pilot");
  accept(api, "/media-items/Pilot/breaks/check");
  await press("Check now: Pilot");
  expect(text()).toContain(
    "“Pilot” will be checked as soon as kraziTV can, while the rest stay paused.",
  );
});

it("reads a button's answer out from a region that was there before it", async () => {
  const { api, view } = await openList(/Up next/, [
    listedBreakFile("Pilot"),
    listedBreakFile("Finale"),
  ]);
  const region = view.container.querySelector(".break-answer [aria-live]")!;
  expect(region.textContent).toBe("");
  accept(api, "/media-items/Finale/breaks/check-next", [
    listedBreakFile("Finale"),
    listedBreakFile("Pilot"),
  ]);
  await press("Check next: Finale");
  expect(region.textContent).toBe("“Finale” moved up in line.");
  api.reply(
    "/media-items/Pilot/breaks/check-next",
    { error: { code: "break_check_not_waiting", message: "refused" } },
    "POST",
    409,
  );
  await press("Check next: Pilot");
  expect(region.textContent).toContain("“Pilot” is no longer in line.");
  expect(region.isConnected).toBe(true);
});

it("says calmly that a file moved on when the list was out of date", async () => {
  const { api, text } = await openList(/Up next/, [listedBreakFile("Pilot")]);
  api.handle(
    "/media-items/Pilot/breaks/check-next",
    () => {
      api.reply(FILES, { items: [], total: 0 });
      return api.response(
        { error: { code: "break_check_not_waiting", message: "refused" } },
        409,
      );
    },
    "POST",
  );
  await press("Check next: Pilot");
  expect(text()).toContain(
    "“Pilot” is no longer in line. It may be being checked already, or done.",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  // Without waiting for the next poll.
  expect(text()).toContain("No files are in line to be checked.");
});

it("says calmly that a file was given another type since it was listed", async () => {
  const { api, text } = await openList(/^Checked/, [listedBreakFile("Pilot")]);
  api.reply(
    "/media-items/Pilot/breaks/check",
    { error: { code: "media_item_not_show", message: "refused" } },
    "POST",
    409,
  );
  await press("Check again: Pilot");
  expect(text()).toContain(
    "“Pilot” is no longer a show or movie, so it isn't checked for breaks.",
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows any other failure of a button as an error", async () => {
  const { api } = await openList(/Up next/, [listedBreakFile("Pilot")]);
  api.reply(
    "/media-items/Pilot/breaks/check-next",
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  await press("Check next: Pilot");
  expect(screen.getByRole("alert").textContent).toBe(
    "kraziTV is busy saving another change. Try again in a moment.",
  );
});

it("says once that kraziTV cannot be read, keeping the rows", async () => {
  const { api } = await openList(/^Checked/, [listedBreakFile("Pilot")]);
  const broken = { error: { code: "internal_error", message: "broken" } };
  api.reply("/break-scan", broken, "GET", 500);
  api.reply(FILES, broken, "GET", 500);
  await elapse(1_000);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(cells("Pilot")[1]).toBe("2");
});

it("lists the checked files with their breaks and when each was checked", async () => {
  const { text } = await openList(/^Checked/, [
    listedBreakFile("Pilot"),
    listedBreakFile("Silent", { breakCount: 0 }),
    listedBreakFile("Whole", {
      breakCount: 0,
      noBreaks: true,
      isEdited: true,
    }),
    listedBreakFile("Cleared", { breakCount: 0, isEdited: true }),
    listedBreakFile("Recut", { isEdited: true, isFileChanged: true }),
    listedBreakFile("Shaky", {
      failureKind: "other",
      failureReason: "FFmpeg exited with code 1",
    }),
    listedBreakFile("Away", { isRequested: true }),
  ]);
  const at = "12/29/2026, 3:12 PM";
  expect(cells("Pilot").slice(1, 3)).toEqual(["2", at]);
  expect(cells("Silent")[1]).toBe("None found");
  expect(cells("Whole")[1]).toBe("None, as you chose");
  expect(cells("Cleared")[1]).toBe("None");
  expect(cells("Recut")[0]).toContain("File changed; check your breaks");
  expect(cells("Shaky")[2]).toBe(`Last try failed ${at}`);
  expect(cells("Away")[0]).toContain(
    "You asked for a check. It starts once the file can be found and read.",
  );
  expect(text()).not.toContain("FFmpeg");
});

it("checks a file again, and keeps the focus its row took with it", async () => {
  const { api, text } = await openList(/^Checked/, [listedBreakFile("Pilot")]);
  accept(api, "/media-items/Pilot/breaks/check");
  screen.getByRole("button", { name: "Check again: Pilot" }).focus();
  await press("Check again: Pilot");
  expect(text()).toContain("“Pilot” will be checked as soon as kraziTV can.");
  expect(screen.queryByRole("table")).toBeNull();
  expect(document.activeElement?.className).toBe("break-files");
});

it("offers Check now where the file as it is was never checked", async () => {
  const { api, lastQuery } = await openList(/^Checked/, [
    listedBreakFile("Marked", {
      usesChapterMarks: true,
      isChecked: false,
      finishedAt: null,
    }),
    // Checked before, and its file has changed since.
    listedBreakFile("Recut", { isChecked: false, isEdited: true }),
  ]);
  fireEvent.change(screen.getByLabelText("Show"), {
    target: { value: "uses_chapter_marks" },
  });
  await elapse(0);
  expect(lastQuery()).toMatchObject({
    list: "checked",
    filter: "uses_chapter_marks",
  });
  expect(cells("Marked")[2]).toBe("Not checked");
  expect(cells("Recut")[2]).toBe("Not checked");
  expect(screen.getByRole("button", { name: "Check now: Recut" })).toBeTruthy();
  accept(api, "/media-items/Marked/breaks/check");
  await press("Check now: Marked");
  expect(api.requestsTo("/media-items/Marked/breaks/check")).toHaveLength(1);
});

it.each([
  ["Has breaks", "has_breaks"],
  ["None found", "none_found"],
  ["Uses chapter marks", "uses_chapter_marks"],
  ["Edited by you", "edited"],
])("asks for %s from the first page", async (label, filter) => {
  const { lastQuery } = await openList(/^Checked/, [listedBreakFile("Pilot")], {
    total: 13_000,
  });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await elapse(0);
  expect(lastQuery()).toMatchObject({ offset: "50" });
  const option = screen.getByRole<HTMLOptionElement>("option", { name: label });
  fireEvent.change(screen.getByLabelText("Show"), {
    target: { value: option.value },
  });
  await elapse(0);
  expect(lastQuery()).toMatchObject({ filter, offset: "0" });
});

it("lists why a file could not be checked, in the owner's words, and tries it again", async () => {
  const failed = (
    title: string,
    failureKind: ListedBreakFile["failureKind"],
    failureReason: string,
  ) => listedBreakFile(title, { failureKind, failureReason, isChecked: false });
  const { api, text } = await openList(/Couldn't be checked/, [
    failed("Broken", "other", "FFmpeg exited with code 183"),
    failed("Locked", "unreadable", "The file could not be read"),
    failed("Endless", "took_too_long", "Looking for breaks took too long"),
    failed("Swapped", "file_changed", "The file changed"),
  ]);
  expect(cells("Broken")[1]).toBe(
    "kraziTV couldn't get through this file. It may be damaged.",
  );
  expect(cells("Locked")[1]).toBe(
    "kraziTV isn't allowed to open this file, or its drive failed to read it.",
  );
  expect(cells("Endless")[1]).toBe("Checking this file took too long.");
  // Another try cannot help it, so none is offered.
  expect(cells("Swapped").slice(1)).toEqual([REPLACED, ""]);
  expect(text()).not.toContain("FFmpeg");

  accept(api, "/media-items/Broken/breaks/check");
  await press("Try again: Broken");
  expect(api.requestsTo("/media-items/Broken/breaks/check")).toHaveLength(1);
});

it("says how many files are in no list, so one just seen to fail has not vanished", async () => {
  const { text } = await openList(/Couldn't be checked/, [], {
    status: breakScanStatus({ waiting: { forRetry: 1, forFile: 8_000 } }),
  });
  expect(text()).toContain(
    "1 file failed once and will be tried again. It is listed here only if that fails too.",
  );
  await openTab(/Up next/);
  expect(text()).toContain(
    "8,001 files can't be checked yet, so they aren't in line.",
  );
});

it("searches once the owner pauses, and keeps the search while another tab is open", async () => {
  const { api, text, lastQuery } = await openList(
    /Up next/,
    [listedBreakFile("Pilot")],
    { total: 1 },
  );
  fireEvent.change(screen.getByLabelText("Find a file"), {
    target: { value: " pil " },
  });
  await elapse(100);
  expect(api.requestsTo(FILES).some(({ query }) => query.get("q"))).toBe(false);
  await elapse(150);
  expect(lastQuery()).toMatchObject({ list: "up_next", q: "pil" });
  expect(screen.getByRole("tabpanel").textContent).toContain("1 file");

  api.reply(FILES, { items: [], total: 0 });
  await openTab(/^Checked/);
  expect(lastQuery()).toMatchObject({ list: "checked", q: "" });
  expect(text()).toContain("No files have been checked yet.");
  await openTab(/Up next/);
  expect(lastQuery()).toMatchObject({ list: "up_next", q: "pil" });
  expect(text()).toContain("No files here match this search.");
});

it("says nothing of the whole list from a cleared search or filter until it is read", async () => {
  const { api, text } = await openList(/^Checked/, []);
  const NONE_CHECKED = "No files have been checked yet.";
  const search = (value: string) =>
    fireEvent.change(screen.getByLabelText("Find a file"), {
      target: { value },
    });
  const filter = (value: string) =>
    fireEvent.change(screen.getByLabelText("Show"), { target: { value } });
  expect(text()).toContain(NONE_CHECKED);

  search("pil");
  await elapse(250);
  expect(text()).toContain("No files here match this search.");
  api.hold(FILES);
  search("");
  // Before the pause that settles the search, and then while the list is read.
  expect(text()).not.toContain(NONE_CHECKED);
  await elapse(250);
  expect(text()).not.toContain(NONE_CHECKED);
  api.release(FILES, { items: [], total: 0 });
  await elapse(0);
  expect(text()).toContain(NONE_CHECKED);

  api.reply(FILES, { items: [], total: 0 });
  filter("edited");
  await elapse(0);
  expect(text()).toContain("You haven't changed any file's breaks.");
  api.hold(FILES);
  filter("");
  await elapse(0);
  expect(text()).not.toContain(NONE_CHECKED);
});

it("keeps rows, focus and page through a refresh, and shows no file twice", async () => {
  const [a, b, c] = ["A1", "B2", "C3"].map((title) => listedBreakFile(title));
  const { api, lastQuery } = await openList(/^Checked/, [a, b], {
    total: 20_000,
  });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await elapse(0);
  const button = screen.getByRole("button", { name: "Check again: A1" });
  button.focus();
  // A file finished meanwhile, which pushed every other down by one.
  api.reply(FILES, { items: [c, a], total: 20_001 });
  await elapse(1_000);
  expect(lastQuery()).toMatchObject({ offset: "50" });
  expect(
    screen
      .getAllByRole("button", { name: /Check again/ })
      .map((row) => row.getAttribute("aria-label")),
  ).toEqual(["Check again: C3", "Check again: A1"]);
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("navigation").textContent).toContain(
    "51–100 of 20,001",
  );
});

it("goes back to the last page when the list shrinks below the shown one", async () => {
  const { api, lastQuery } = await openList(
    /Up next/,
    [listedBreakFile("Pilot")],
    { total: 101 },
  );
  for (let page = 0; page < 2; page++) {
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await elapse(0);
  }
  expect(lastQuery()).toMatchObject({ offset: "100" });
  api.reply(FILES, { items: [], total: 60 });
  await elapse(1_000);
  await elapse(0);
  expect(lastQuery()).toMatchObject({ offset: "50" });
});

it("reads its list every second while visible, and never while minimized", async () => {
  const { api, view } = await openList(/Checking now/, []);
  const before = api.requestsTo(FILES).length;
  await elapse(1_000);
  await elapse(1_000);
  expect(api.requestsTo(FILES)).toHaveLength(before + 2);
  view.rerender(createElement(BreakFinderApp, { visible: false }));
  await elapse(10_000);
  expect(api.requestsTo(FILES)).toHaveLength(before + 2);
});
