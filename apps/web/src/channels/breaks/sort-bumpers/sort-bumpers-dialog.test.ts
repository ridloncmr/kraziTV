// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Bumper } from "../../../http/contracts/channel-buckets.js";
import { applyStylesheet } from "../../../testing/apply-stylesheet.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import { bucketCollection, serveBuckets } from "../../../testing/bucket-api.js";
import {
  bumper,
  DIRECTIONS,
  serveBumpers,
} from "../../../testing/bumper-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { chooseOption, chosenOption } from "../../../testing/choose-option.js";
import { clickWhenEnabled } from "../../../testing/click-when-enabled.js";
import {
  CHECK_THE_LIST,
  NO_BUMPERS,
  TICKED_FILES_LEFT,
} from "../breaks-words.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CLIPS = "/channels/one/buckets/bumper/clips";

// Opens the Breaks tab over a Bumpers bucket holding one collection of `bumpers`.
async function openBreaks(bumpers: readonly Bumper[]) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", []);
  const buckets = serveBuckets(api, {
    bumper: [
      bucketCollection("bumps", "Bumps", {
        itemCount: 12,
        clipCount: bumpers.length,
      }),
    ],
  });
  const library = serveBumpers(api, bumpers);
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "Breaks");
  // The empty lineup moves the sheet to Lineup once it reads, before or after
  // the click above, so go there and wait for it before leaving.
  fireEvent.click(screen.getByRole("tab", { name: "Lineup" }));
  await screen.findByText(/No shows yet/);
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));
  const open = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Sort bumpers…",
  });
  return { api, buckets, library, open };
}

// Opens the dialog and waits for its first page.
async function openSort(bumpers: readonly Bumper[]) {
  const { open, ...rest } = await openBreaks(bumpers);
  fireEvent.click(open);
  const dialog = await screen.findByRole("dialog", { name: "Sort bumpers" });
  await within(dialog).findByRole("table");
  return { ...rest, dialog };
}

const direction = (title: string) =>
  screen.getByRole<HTMLSelectElement>("combobox", {
    name: `When ${title} airs`,
  });
const box = (title: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: `Select ${title}` });
const setTo = (name: string) =>
  within(screen.getByRole("group", { name: /^Set |^Tick / })).getByRole(
    "button",
    { name },
  );
const saves = (api: BrowserApi) =>
  api.requestsTo(DIRECTIONS).map(({ body }) => body);

// Waits until the list was read after the last save and can be used again.
async function readAgain(api: BrowserApi, title: string) {
  await waitFor(() => {
    expect(api.readAfterLastWrite(CLIPS)).toBe(true);
    expect(box(title).disabled).toBe(false);
  });
}

it("is off while no bumper can air, even with a collection in the bucket", async () => {
  expect((await openBreaks([])).open.disabled).toBe(true);
});

it("opens each file on its stored direction, Either when it has none, with its length", async () => {
  await openSort([bumper("Out", "out"), bumper("In", "in"), bumper("New")]);
  expect(
    ["Out", "In", "New"].map((title) => chosenOption(direction(title))),
  ).toEqual(["Going to a break", "Coming back", "Either"]);
  expect(screen.getAllByText("0:30")).toHaveLength(3);
  expect(screen.getByText(/applies on every channel/)).toBeTruthy();
});

it("sizes the direction field to its words, so its column cannot cut them", async () => {
  applyStylesheet("controls/controls.css");
  await openSort([bumper("A", "out")]);
  expect(getComputedStyle(direction("A")).width).toBe("auto");
});

it("reads the buckets again on closing, so a bucket emptied meanwhile says why and turns the button off", async () => {
  const { api, buckets, library, dialog } = await openSort([bumper("A")]);
  library.delete("A");
  buckets.set("bumper", []);
  chooseOption(direction("A"), "Coming back");
  await within(dialog).findByText(NO_BUMPERS);

  const close = within(dialog).getByRole("button", { name: "Close" });
  await clickWhenEnabled(close);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Sort bumpers…" })
        .disabled,
    ).toBe(true),
  );
  expect(api.readAfterLastWrite("/channels/one/buckets")).toBe(true);
  expect(screen.queryByRole("table", { name: "Bumpers" })).toBeNull();
});

it("saves one file's change alone, leaves the ticks, and gives the focus back", async () => {
  const { api, library } = await openSort([bumper("A"), bumper("B", "in")]);
  fireEvent.click(box("A"));

  direction("B").focus();
  chooseOption(direction("B"), "Either");
  expect(chosenOption(direction("B"))).toBe("Either");
  await readAgain(api, "B");

  expect(saves(api)).toEqual([{ mediaItemIds: ["B"], bumperDirection: null }]);
  expect(library.get("B")?.bumperDirection).toBeNull();
  expect(box("A").checked).toBe(true);
  expect(document.activeElement).toBe(direction("B"));
});

it("sets every ticked file at once, then clears the ticks", async () => {
  const { api, dialog } = await openSort(["A", "B", "C"].map((t) => bumper(t)));
  expect(setTo("Coming back").matches(":disabled")).toBe(true);
  fireEvent.click(box("A"));
  fireEvent.click(box("C"));

  expect(within(dialog).getByText("Set 2 files to:")).toBeTruthy();
  fireEvent.click(setTo("Coming back"));
  await within(dialog).findByText("2 files set to Coming back.");
  await readAgain(api, "A");

  expect(saves(api)).toEqual([
    { mediaItemIds: ["A", "C"], bumperDirection: "in" },
  ]);
  expect(["A", "B", "C"].map((t) => chosenOption(direction(t)))).toEqual([
    "Coming back",
    "Either",
    "Coming back",
  ]);
  expect(box("A").checked || box("C").checked).toBe(false);
  expect(dialog.contains(document.activeElement)).toBe(true);
});

it("stays open with its error, its ticks and the stored directions when a save fails", async () => {
  const { api, dialog } = await openSort([bumper("A", "out"), bumper("B")]);
  api.reply(
    DIRECTIONS,
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  fireEvent.click(box("A"));
  fireEvent.click(setTo("Coming back"));

  expect((await within(dialog).findByRole("alert")).textContent).toMatch(
    /busy saving another change/,
  );
  await readAgain(api, "A");
  expect(within(dialog).getByText(CHECK_THE_LIST)).toBeTruthy();
  expect(within(dialog).getByRole("alert")).toBeTruthy();
  expect(box("A").checked).toBe(true);
  expect(chosenOption(direction("A"))).toBe("Going to a break");
});

it("keeps the ticks of files still there when one was deleted meanwhile, and sends only those next", async () => {
  const { api, library, dialog } = await openSort(
    ["A", "B", "C"].map((t) => bumper(t)),
  );
  fireEvent.click(box("A"));
  fireEvent.click(box("B"));
  library.delete("A");
  fireEvent.click(setTo("Going to a break"));

  expect((await within(dialog).findByRole("alert")).textContent).toBe(
    "Some of these files are no longer in your library, so nothing was saved.",
  );
  await within(dialog).findByText(TICKED_FILES_LEFT);
  expect(screen.queryByRole("checkbox", { name: "Select A" })).toBeNull();
  expect(box("B").checked).toBe(true);

  await clickWhenEnabled(setTo("Going to a break"));
  await within(dialog).findByText("1 file set to Going to a break.");
  expect(saves(api).at(-1)).toEqual({
    mediaItemIds: ["B"],
    bumperDirection: "out",
  });
  expect(within(dialog).queryByText(TICKED_FILES_LEFT)).toBeNull();
});

it("shows what was stored when the answer to a save never comes", async () => {
  const { api } = await openSort([bumper("A")]);
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const answer = await api.fetch(...sent);
    if (sent[1]?.method === "POST") throw new TypeError("Failed to fetch");
    return answer;
  });
  chooseOption(direction("A"), "Coming back");

  await screen.findByRole("alert");
  await waitFor(() => expect(chosenOption(direction("A"))).toBe("Coming back"));
});

it("ticks one page at a time, and turning the page clears them", async () => {
  const titles = Array.from({ length: 51 }, (_, index) => `F${index + 1}`);
  const { api, dialog } = await openSort(titles.map((t) => bumper(t)));
  expect(within(dialog).getByText(/one page at a time/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select this page" }));
  expect(within(dialog).getByText("Set 50 files to:")).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
  await screen.findByRole("checkbox", { name: "Select F51" });
  expect(setTo("Either").matches(":disabled")).toBe(true);
  expect(within(dialog).queryByText(TICKED_FILES_LEFT)).toBeNull();
  fireEvent.click(box("F51"));
  fireEvent.click(setTo("Coming back"));
  await readAgain(api, "F51");
  expect(saves(api)).toEqual([
    { mediaItemIds: ["F51"], bumperDirection: "in" },
  ]);
});

it("cannot turn the page during a save, so a failed one keeps its ticks", async () => {
  const titles = Array.from({ length: 51 }, (_, index) => `F${index + 1}`);
  const { api, dialog } = await openSort(titles.map((t) => bumper(t)));
  const next = within(dialog).getByRole("button", { name: "Next" });
  fireEvent.click(box("F1"));
  api.hold(DIRECTIONS, "POST");
  fireEvent.click(setTo("Coming back"));
  expect(next.matches(":disabled")).toBe(true);
  fireEvent.click(next);

  api.release(
    DIRECTIONS,
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  await within(dialog).findByRole("alert");
  await readAgain(api, "F1");
  expect(box("F1").checked).toBe(true);
  expect(next.matches(":disabled")).toBe(false);
});

it("steps back to the last page when the list shrinks below the one in view", async () => {
  const titles = Array.from({ length: 51 }, (_, index) => `F${index + 1}`);
  const { library, dialog } = await openSort(titles.map((t) => bumper(t)));
  fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
  await screen.findByRole("checkbox", { name: "Select F51" });
  library.delete("F1");

  // Saving F51 reads the list again, where it is now the 50th.
  chooseOption(direction("F51"), "Coming back");
  await screen.findByRole("checkbox", { name: "Select F2" });
  expect(chosenOption(direction("F51"))).toBe("Coming back");
});
