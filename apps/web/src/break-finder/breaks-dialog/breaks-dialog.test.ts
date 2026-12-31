// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ItemBreaks } from "../../http/contracts/break-scan.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { itemWith } from "../../testing/admin-fixtures.js";
import { breakPoint, itemBreaks } from "../../testing/break-scan-fixtures.js";
import { serveBreaks } from "../../testing/break-server.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { FakeIntersectionObserver } from "../../testing/fake-intersection-observer.js";
import { elapse } from "../../testing/fake-time.js";
import { BreaksDialog } from "./breaks-dialog.js";

const MINUTE = 60_000;
const BREAKS = "/media-items/Pilot/breaks";
const EDITS = `${BREAKS}/edits`;
const CHECK = `${BREAKS}/check`;
const CLIP = "/media-items/Pilot/break-previews/clip";
/** The timeline is this wide, so one pixel is six seconds of a 40-minute file. */
const TRACK_PX = 400;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  URL.createObjectURL = vi.fn(() => "blob:clip");
  URL.revokeObjectURL = vi.fn();
  // jsdom has no layout, scrolling, or pointer capture.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.setPointerCapture = vi.fn();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: TRACK_PX,
  } as DOMRect);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Opens the dialog on a file with these breaks. */
async function openDialog(
  breaks: ItemBreaks,
  changes: Partial<MediaItem> = {},
) {
  const api = new BrowserApi();
  api.reply(BREAKS, breaks);
  vi.stubGlobal("fetch", api.fetch);
  const item = {
    ...itemWith("Pilot", {}),
    ...changes,
  };
  const onClose = vi.fn();
  const props = { item, visible: true, onClose };
  const view = render(createElement(BreaksDialog, props));
  await elapse(0);
  return {
    api,
    onClose,
    view,
    /** Has the server take every edit, and give and keep these breaks. */
    accept(after: ItemBreaks) {
      api.handle(
        EDITS,
        () => {
          api.reply(BREAKS, after);
          return api.response(after);
        },
        "POST",
      );
    },
    edits: () => api.requestsTo(EDITS).map(({ body }) => body),
    text: () => view.container.textContent,
  };
}

/** Presses a button and lets the server answer. */
async function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await elapse(0);
}

/** Types a time into the open question and presses OK. */
async function typeTime(text: string) {
  const field = screen.getByLabelText("Time in the file");
  // Emptied first, as typing over it does; the same text again is no change.
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.change(field, { target: { value: text } });
  await press("OK");
}

const marker = (name: string | RegExp) => screen.getByRole("slider", { name });
/** The times listed, in order. */
const listed = () =>
  screen
    .queryAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td")!.textContent);

const THREE = itemBreaks({
  breakPoints: [
    breakPoint(10 * MINUTE),
    breakPoint(20 * MINUTE + 500, { origin: "chapter", blackMs: 0 }),
    breakPoint(30 * MINUTE, { origin: "owner" }),
  ],
});

it("lists each break with its time, where it came from, and the frames either side once seen", async () => {
  await openDialog(THREE);
  const rows = screen.getAllByRole("row").slice(1);
  expect(
    rows.map((row) =>
      [...row.querySelectorAll("td")].slice(0, 2).map((td) => td.textContent),
    ),
  ).toEqual([
    ["10:00", "Found"],
    ["20:00.5", "Chapter"],
    ["30:00", "Yours"],
  ]);
  expect(rows[0].querySelector("img")).toBeNull();

  FakeIntersectionObserver.scrollTo(rows[0]);
  // Half its second of black, and a second more, on each side.
  expect(
    [...rows[0].querySelectorAll("img")].map(({ src }) =>
      new URL(src).searchParams.get("atMs"),
    ),
  ).toEqual(["598500", "601500"]);
  expect(rows[1].querySelector("img")).toBeNull();

  fireEvent.error(rows[0].querySelector("img")!);
  expect(rows[0].textContent).toContain("No picture to show here");
});

it("plays 5 seconds on each side of a break from memory, and follows it", async () => {
  const { api, view } = await openDialog(THREE);
  api.handle(CLIP, () => new Response("clip"));
  await press("Play this break: 10:00");
  expect(Object.fromEntries(api.requestsTo(CLIP)[0].query)).toEqual({
    acrossMs: "600000",
  });
  const video = view.container.querySelector("video")!;
  expect(video.src).toBe("blob:clip");
  const preview = view.container.querySelector(".break-preview .break-time")!;
  expect(preview.textContent).toBe("9:55");
  video.currentTime = 6;
  fireEvent.timeUpdate(video);
  expect(preview.textContent).toBe("10:01");

  // Looking elsewhere drops the clip.
  fireEvent.click(screen.getByRole("button", { name: "30:00" }));
  expect(view.container.querySelector("video")).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:clip");
});

it("drops a clip still being made when the owner looks elsewhere", async () => {
  const { api, view, text } = await openDialog(THREE);
  api.hold(CLIP);
  await press("Play this break: 10:00");
  expect(text()).toContain("Getting this part ready to play…");
  fireEvent.click(screen.getByRole("button", { name: "30:00" }));
  expect(api.requestsTo(CLIP)[0].signal?.aborted).toBe(true);
  api.release(CLIP, "late");
  await elapse(0);
  expect(view.container.querySelector("video")).toBeNull();
  expect(text()).not.toContain("Getting this part ready");
});

it("says when a part cannot be played", async () => {
  const { api } = await openDialog(THREE);
  api.reply(
    CLIP,
    { error: { code: "preview_failed", message: "no" } },
    "GET",
    500,
  );
  await press("Play this break: 10:00");
  expect(screen.getByRole("alert").textContent).toContain("couldn't be played");
});

it("adds a break where the preview is, also in the middle of a clip", async () => {
  const { api, view, accept, edits, text } = await openDialog(itemBreaks());
  fireEvent.change(screen.getByLabelText("Preview position"), {
    target: { value: String(5 * MINUTE) },
  });
  accept(
    itemBreaks({
      isEdited: true,
      breakPoints: [breakPoint(5 * MINUTE, { origin: "owner" })],
    }),
  );
  await press("Add break here");
  expect(listed()).toEqual(["5:00"]);
  expect(text()).toContain("Added a break at 5:00.");
  expect(text()).toContain("within a minute of it");

  api.handle(CLIP, () => new Response("clip"));
  await press("Play from here");
  expect(Object.fromEntries(api.requestsTo(CLIP)[0].query)).toEqual({
    fromMs: "300000",
    lengthMs: "30000",
  });
  // Past the last time the player reported.
  view.container.querySelector("video")!.currentTime = 7.25;
  await press("Add break here");
  expect(edits()).toEqual([
    { kind: "add", instantMs: 300_000 },
    { kind: "add", instantMs: 307_250 },
  ]);
});

it("adds a break at a typed time, and says what is wrong with one it cannot use", async () => {
  const { accept, edits } = await openDialog(itemBreaks());
  accept(itemBreaks({ isEdited: true }));
  await press("Add at time…");
  await typeTime("754");
  expect(screen.getByRole("alert").textContent).toBe(
    "Type a time such as 12:34 or 1:02:34.",
  );
  // The file's exact end has no picture, so no break either.
  await typeTime("40:00");
  expect(screen.getByRole("alert").textContent).toBe(
    "Type a time before the end of the file, which is at 40:00.",
  );
  expect(edits()).toEqual([]);
  await typeTime("12:34");
  expect(edits()).toEqual([{ kind: "add", instantMs: 754_000 }]);
  expect(screen.queryByLabelText("Time in the file")).toBeNull();
});

it("moves a break to a typed time, and leaves one whose time was not changed", async () => {
  const exact = breakPoint(10 * MINUTE + 12);
  const { accept, edits } = await openDialog(
    itemBreaks({ breakPoints: [exact] }),
  );
  accept(itemBreaks({ breakPoints: [breakPoint(11 * MINUTE)] }));
  await press("Change time…: 10:00");
  await press("OK");
  expect(edits()).toEqual([]);
  await press("Change time…: 10:00");
  await typeTime("11:00");
  expect(edits()).toEqual([
    { kind: "move", fromMs: 600_012, toMs: 11 * MINUTE },
  ]);
  expect(listed()).toEqual(["11:00"]);
});

it("removes a break, keeping the focus in the list", async () => {
  const { accept, edits, text } = await openDialog(THREE);
  accept(
    itemBreaks({ isEdited: true, breakPoints: THREE.breakPoints.slice(1) }),
  );
  screen.getByRole("button", { name: "Remove: 10:00" }).focus();
  await press("Remove: 10:00");
  expect(edits()).toEqual([{ kind: "remove", instantMs: 10 * MINUTE }]);
  expect(listed()).toEqual(["20:00.5", "30:00"]);
  expect(text()).toContain("Removed the break at 10:00.");
  expect(document.activeElement?.className).toContain("break-list");

  accept(itemBreaks({ isEdited: true }));
  screen.getByRole("button", { name: "Remove: 30:00" }).focus();
  await press("Remove: 30:00");
  expect(text()).toContain("No breaks are left in this file.");
  expect(document.activeElement?.className).toContain("break-list");
});

it("asks for a time from where a clip was, however far it plays on", async () => {
  const { api, view, accept, edits } = await openDialog(THREE);
  accept(THREE);
  api.handle(CLIP, () => new Response("clip"));
  await press("Play this break: 10:00");
  const video = view.container.querySelector("video")!;
  video.currentTime = 6;
  await press("Add at time…");
  video.currentTime = 9;
  fireEvent.timeUpdate(video);
  await press("OK");
  expect(edits()).toEqual([{ kind: "add", instantMs: 10 * MINUTE + 1_000 }]);
});

it("drags a break along the timeline and stores it once, where it is let go", async () => {
  const { accept, edits } = await openDialog(THREE);
  accept(
    itemBreaks({
      breakPoints: [breakPoint(12 * MINUTE, { origin: "owner" })],
    }),
  );
  const dragged = marker("Break at 10:00, Found");
  fireEvent.pointerDown(dragged, { clientX: 100, button: 0 });
  fireEvent.pointerMove(dragged, { clientX: 110 });
  fireEvent.pointerMove(dragged, { clientX: 120 });
  expect(dragged.getAttribute("aria-valuetext")).toBe("12:00");
  expect(edits()).toEqual([]);
  fireEvent.pointerUp(dragged);
  await elapse(0);
  expect(edits()).toEqual([
    { kind: "move", fromMs: 10 * MINUTE, toMs: 12 * MINUTE },
  ]);
  expect(marker("Break at 12:00, Yours")).toBeTruthy();
});

it("shows a clicked break without moving it, and puts back a drag that was cut off", async () => {
  const { view, edits } = await openDialog(THREE);
  const point = marker("Break at 10:00, Found");
  fireEvent.pointerDown(point, { clientX: 100, button: 0 });
  fireEvent.pointerMove(point, { clientX: 102 });
  fireEvent.pointerUp(point);
  expect(
    view.container.querySelector(".break-preview .break-time")!.textContent,
  ).toBe("10:00");
  fireEvent.pointerDown(point, { clientX: 100, button: 0 });
  fireEvent.pointerMove(point, { clientX: 150 });
  fireEvent.pointerCancel(point);
  await elapse(1_000);
  expect(point.getAttribute("aria-valuetext")).toBe("10:00");
  expect(edits()).toEqual([]);
});

it("moves a break with the arrow keys as one edit once they rest, and keeps its focus", async () => {
  const { accept, edits } = await openDialog(THREE);
  accept(
    itemBreaks({
      breakPoints: [breakPoint(10 * MINUTE + 9_000, { origin: "owner" })],
    }),
  );
  const point = marker("Break at 10:00, Found");
  point.focus();
  fireEvent.keyDown(point, { key: "ArrowRight" });
  await elapse(300);
  fireEvent.keyDown(point, { key: "PageUp" });
  fireEvent.keyDown(point, { key: "ArrowLeft" });
  fireEvent.keyDown(point, { key: "ArrowLeft" });
  await elapse(500);
  expect(edits()).toEqual([]);
  await elapse(100);
  expect(edits()).toEqual([
    { kind: "move", fromMs: 10 * MINUTE, toMs: 10 * MINUTE + 9_000 },
  ]);
  expect(document.activeElement).toBe(marker("Break at 10:09, Yours"));
});

it("stores a move by keys as the focus leaves, and an edit pressed right after it too", async () => {
  const { accept, edits } = await openDialog(THREE);
  accept(THREE);
  const point = marker("Break at 10:00, Found");
  point.focus();
  fireEvent.keyDown(point, { key: "ArrowRight" });
  act(() => screen.getByRole("button", { name: "Remove: 30:00" }).focus());
  await press("Remove: 30:00");
  await elapse(1_000);
  expect(edits()).toEqual([
    { kind: "move", fromMs: 10 * MINUTE, toMs: 10 * MINUTE + 1_000 },
    { kind: "remove", instantMs: 30 * MINUTE },
  ]);
});

it("puts a break back and says why when its move is refused", async () => {
  const { api } = await openDialog(THREE);
  api.reply(
    EDITS,
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  const point = marker("Break at 10:00, Found");
  fireEvent.keyDown(point, { key: "ArrowRight" });
  fireEvent.keyDown(point, { key: "Enter" });
  await elapse(0);
  expect(screen.getByRole("alert").textContent).toContain("kraziTV is busy");
  expect(point.getAttribute("aria-valuetext")).toBe("10:00");
});

const BUSY = { error: { code: "schedule_busy", message: "busy" } };
const alerts = () =>
  screen.queryAllByRole("alert").map(({ textContent }) => textContent);
/** What the server keeps of the three breaks once one of them is gone. */
const without = (instantMs: number) =>
  itemBreaks({
    breakPoints: THREE.breakPoints.filter(
      (point) => point.instantMs !== instantMs,
    ),
  });

it.each([
  [
    "a click",
    (point: HTMLElement) => {
      fireEvent.pointerDown(point, { clientX: 200, button: 0 });
      fireEvent.pointerUp(point);
    },
    [],
  ],
  [
    "an arrow key",
    (point: HTMLElement) => fireEvent.keyDown(point, { key: "ArrowRight" }),
    [{ kind: "move", fromMs: 20 * MINUTE + 500, toMs: 20 * MINUTE + 1_500 }],
  ],
])(
  "ends a drag whose break a check took away, so %s on another stores nothing of it",
  async (_name, next, expected) => {
    const { api, accept, edits } = await openDialog(THREE);
    accept(without(10 * MINUTE));
    const dragged = marker("Break at 10:00, Found");
    fireEvent.pointerDown(dragged, { clientX: 100, button: 0 });
    fireEvent.pointerMove(dragged, { clientX: 150 });
    api.reply(BREAKS, without(10 * MINUTE));
    await elapse(1_000);
    expect(screen.queryByRole("slider", { name: /10:00/ })).toBeNull();
    const other = marker("Break at 20:00.5, Chapter");
    // The button is up by now, so this is no drag either.
    fireEvent.pointerMove(other, { clientX: 250 });
    next(other);
    await elapse(1_000);
    expect(edits()).toEqual(expected);
  },
);

it.each([200, 900])(
  "stores a move by keys and a drag of another break begun before they rest, let go after %i ms",
  async (heldForMs) => {
    const { accept, edits } = await openDialog(THREE);
    accept(THREE);
    const first = marker("Break at 10:00, Found");
    const second = marker("Break at 30:00, Yours");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    // As a browser does: the press comes before the focus moves.
    fireEvent.pointerDown(second, { clientX: 300, button: 0 });
    act(() => second.focus());
    fireEvent.pointerMove(second, { clientX: 320 });
    await elapse(heldForMs);
    fireEvent.pointerUp(second);
    await elapse(1_000);
    expect(edits()).toEqual([
      { kind: "move", fromMs: 10 * MINUTE, toMs: 10 * MINUTE + 1_000 },
      { kind: "move", fromMs: 30 * MINUTE, toMs: 32 * MINUTE },
    ]);
  },
);

it("leaves the focus on a break being dragged when another's move is stored", async () => {
  const { accept } = await openDialog(THREE);
  accept(
    itemBreaks({
      breakPoints: [
        breakPoint(10 * MINUTE + 1_000, { origin: "owner" }),
        ...THREE.breakPoints.slice(1),
      ],
    }),
  );
  const first = marker("Break at 10:00, Found");
  const second = marker("Break at 30:00, Yours");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  fireEvent.pointerDown(second, { clientX: 300, button: 0 });
  act(() => second.focus());
  await elapse(0);
  expect(marker("Break at 10:01, Yours")).toBeTruthy();
  expect(document.activeElement).toBe(second);
});

it("drags a break on from where the keys left it, as one move", async () => {
  const { accept, edits } = await openDialog(THREE);
  accept(THREE);
  const point = marker("Break at 10:00, Found");
  fireEvent.keyDown(point, { key: "PageUp" });
  fireEvent.pointerDown(point, { clientX: 100, button: 0 });
  fireEvent.pointerMove(point, { clientX: 110 });
  await elapse(1_000);
  expect(edits()).toEqual([]);
  fireEvent.pointerUp(point);
  await elapse(1_000);
  expect(edits()).toEqual([
    { kind: "move", fromMs: 10 * MINUTE, toMs: 11 * MINUTE + 10_000 },
  ]);
});

it("stores a move by keys when Escape closes the dialog before they rest, but not a drag", async () => {
  const { accept, edits, onClose, view } = await openDialog(THREE);
  accept(THREE);
  onClose.mockImplementation(() => view.unmount());
  const point = marker("Break at 10:00, Found");
  fireEvent.keyDown(point, { key: "ArrowRight" });
  fireEvent.keyDown(point, { key: "Escape" });
  await elapse(1_000);
  const move = { kind: "move", fromMs: 600_000, toMs: 601_000 };
  expect(edits()).toEqual([move]);

  const again = await openDialog(THREE);
  const dragged = marker("Break at 10:00, Found");
  fireEvent.pointerDown(dragged, { clientX: 100, button: 0 });
  fireEvent.pointerMove(dragged, { clientX: 150 });
  again.view.unmount();
  await elapse(1_000);
  expect(again.edits()).toEqual([]);
});

it("keeps a failed edit on screen, by name, through those queued behind it", async () => {
  const { api, accept, edits, text } = await openDialog(THREE);
  api.hold(EDITS, "POST");
  await press("Remove: 10:00");
  await press("Remove: 30:00");
  const held = edits().length;
  api.release(EDITS, BUSY, "POST", 503);
  accept(without(30 * MINUTE));
  await elapse(0);
  expect([held, edits().length]).toEqual([1, 2]);
  expect(text()).toContain("Removed the break at 30:00.");
  const failed =
    "The break at 10:00 wasn't removed. kraziTV is busy saving another change. Try again in a moment.";
  expect(alerts()).toEqual([failed]);

  // Asked for once all of that was over, so it starts afresh.
  await press("Remove: 10:00");
  expect(alerts()).toEqual([]);
});

it("drops an old check error once an edit is stored, and an old edit error once a check is asked for", async () => {
  const { api, accept, text } = await openDialog(THREE);
  api.reply(CHECK, BUSY, "POST", 503);
  await press("Check again");
  expect(alerts()).toEqual([
    "kraziTV is busy saving another change. Try again in a moment.",
  ]);
  accept(without(10 * MINUTE));
  await press("Remove: 10:00");
  expect(text()).toContain("Removed the break at 10:00.");
  expect(alerts()).toEqual([]);

  api.reply(EDITS, BUSY, "POST", 503);
  await press("Remove: 30:00");
  expect(alerts()).toHaveLength(1);
  acceptCheck(api, { ...THREE, request: "checking" });
  await press("Check again");
  expect(alerts()).toEqual([]);
});

it("does not give the focus to a break found later where a refused move would have gone", async () => {
  const { api } = await openDialog(THREE);
  api.reply(EDITS, BUSY, "POST", 503);
  const point = marker("Break at 10:00, Found");
  point.focus();
  fireEvent.keyDown(point, { key: "ArrowRight" });
  fireEvent.keyDown(point, { key: "Enter" });
  await elapse(0);
  act(() => point.blur());
  api.reply(
    BREAKS,
    itemBreaks({ breakPoints: [breakPoint(10 * MINUTE + 1_000)] }),
  );
  await elapse(1_000);
  expect(marker("Break at 10:01, Found")).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
});

it("stops loading the pictures of a file that is left", async () => {
  const { view, onClose } = await openDialog(THREE);
  FakeIntersectionObserver.scrollTo(screen.getAllByRole("row")[1]);
  const pictures = [...view.container.querySelectorAll("img")];
  expect(pictures).toHaveLength(3);
  expect(pictures.every((picture) => picture.hasAttribute("src"))).toBe(true);
  const item = { ...itemWith("Next", {}) };
  view.rerender(createElement(BreaksDialog, { item, visible: true, onClose }));
  expect(pictures.some((picture) => picture.hasAttribute("src"))).toBe(false);
});

it("stops loading a picture shown after one that failed, too", async () => {
  const { view } = await openDialog(THREE);
  const picture = () =>
    view.container.querySelector<HTMLImageElement>(".break-preview img")!;
  fireEvent.error(picture());
  expect(picture()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "30:00" }));
  await elapse(1_000);
  const second = picture();
  expect(second.hasAttribute("src")).toBe(true);
  view.unmount();
  expect(second.hasAttribute("src")).toBe(false);
});

/** How long the live server takes over an edit. */
const LATE_MS = 300;

/** Opens the dialog over a server that keeps the breaks and is slow to change them. */
async function openLive() {
  const opened = await openDialog(THREE);
  /** Whether the next edit is refused. */
  const next = { isRefused: false };
  const server = serveBreaks(opened.api, BREAKS, THREE.breakPoints, {
    editMs: () => LATE_MS,
    refuses() {
      const { isRefused } = next;
      next.isRefused = false;
      return isRefused;
    },
  });
  return { ...opened, server, next };
}

/** Moves the break at 10:00 a second on, and leaves it, as a press elsewhere does. */
function nudge() {
  const point = marker(/10:00/);
  act(() => point.focus());
  fireEvent.keyDown(point, { key: "ArrowRight" });
  act(() => point.blur());
}

it("removes a break whose move is still being stored from where it went", async () => {
  const { server, text } = await openLive();
  nudge();
  await press("Remove: 10:00");
  await elapse(5_000);
  expect(server.kept()).toEqual([20 * MINUTE + 500, 30 * MINUTE]);
  expect(listed()).toEqual(["20:00.5", "30:00"]);
  expect(text()).toContain("Removed the break at 10:01.");
});

it("removes a break from where it was when its move was refused", async () => {
  const { next, edits } = await openLive();
  next.isRefused = true;
  nudge();
  await press("Remove: 10:00");
  await elapse(5_000);
  expect(edits().at(-1)).toEqual({ kind: "remove", instantMs: 10 * MINUTE });
  expect(listed()).toEqual(["20:00.5", "30:00"]);
  expect(alerts()).toHaveLength(1);
});

it.each([0, 5_000])(
  "changes the time of a break under way from where it went, asked %i ms before",
  async (openMs) => {
    const { server } = await openLive();
    nudge();
    await press("Change time…: 10:00");
    await elapse(openMs);
    if (openMs > 0)
      expect(
        screen.getByLabelText<HTMLInputElement>("Time in the file").value,
      ).toBe("10:01");
    await typeTime("15:00");
    await elapse(5_000);
    expect(server.kept()).toEqual([
      15 * MINUTE,
      20 * MINUTE + 500,
      30 * MINUTE,
    ]);
  },
);

it("does not move a break that went while its new time was asked for, and says so", async () => {
  const { server, edits } = await openLive();
  await press("Change time…: 10:00");
  server.keep([
    breakPoint(10 * MINUTE + 20_000),
    ...THREE.breakPoints.slice(1),
  ]);
  await elapse(1_000);
  await typeTime("15:00");
  await elapse(1_000);
  expect(edits()).toEqual([]);
  expect(alerts()).toEqual([
    "The break at 10:00 wasn't moved to 15:00. It is no longer in this file.",
  ]);
});

it.each(["Close", "Escape"])(
  "closes by %s only once a move is stored, so the file opens again as it is",
  async (how) => {
    const { onClose, server } = await openLive();
    const point = marker(/10:00/);
    act(() => point.focus());
    fireEvent.keyDown(point, { key: "ArrowRight" });
    if (how === "Close") {
      act(() => point.blur());
      await press("Close");
    } else fireEvent.keyDown(point, { key: "Escape" });
    await elapse(LATE_MS - 50);
    expect(onClose).not.toHaveBeenCalled();
    await elapse(50);
    expect(server.kept()).toContain(10 * MINUTE + 1_000);
    expect(onClose).toHaveBeenCalledOnce();
  },
);

it.each(["Next file", "Close"])(
  "stays on a file and says so when an edit fails after %s was pressed",
  async (button) => {
    const { next, view, onClose } = await openLive();
    const step = vi.fn();
    view.rerender(
      createElement(BreaksDialog, {
        item: itemWith("Pilot", {}),
        visible: true,
        steps: { step, hasNext: true, hasPrevious: false },
        onClose,
      }),
    );
    next.isRefused = true;
    await press("Remove: 10:00");
    await press(button);
    await elapse(5_000);
    expect([step, onClose].some((left) => left.mock.calls.length > 0)).toBe(
      false,
    );
    expect(alerts()).toEqual([
      expect.stringContaining("The break at 10:00 wasn't removed."),
    ]);
    // It has been said, so it holds the owner up no longer.
    await press(button);
    expect(button === "Close" ? onClose : step).toHaveBeenCalledOnce();
  },
);

it("moves a break back when its old time is typed while its move is being stored", async () => {
  const { server, text } = await openLive();
  nudge();
  await press("Change time…: 10:00");
  await typeTime("10:00");
  await elapse(5_000);
  expect(server.kept()).toEqual([10 * MINUTE, 20 * MINUTE + 500, 30 * MINUTE]);
  expect(text()).toContain("Moved the break from 10:01 to 10:00.");
});

it("leaves a break where its move takes it when its time was asked for but not typed", async () => {
  const { server, edits } = await openLive();
  nudge();
  await press("Change time…: 10:00");
  await press("OK");
  await elapse(5_000);
  expect(edits()).toHaveLength(1);
  expect(server.kept()).toContain(10 * MINUTE + 1_000);
});

const CLOSING =
  "Closing as soon as your changes are saved. Press again to leave now. If a change then can't be saved, it is lost and nothing tells you.";

it("says that Close waits, takes nothing else meanwhile, and closes at once when pressed again", async () => {
  const { server, view, onClose, text } = await openLive();
  await press("Remove: 10:00");
  await press("Remove: 30:00");
  expect(text()).not.toContain(CLOSING);
  await press("Close");
  expect(text()).toContain(CLOSING);
  expect(view.container.querySelector(".breaks-dialog[inert]")).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  onClose.mockImplementation(() => view.unmount());
  await press("Close");
  expect(onClose).toHaveBeenCalledOnce();
  await elapse(5_000);
  // Asked for, so stored all the same.
  expect(server.kept()).toEqual([20 * MINUTE + 500]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("takes Escape held down as one press, and keeps the focus for the next", async () => {
  const { onClose, text } = await openLive();
  const point = marker(/10:00/);
  act(() => point.focus());
  fireEvent.keyDown(point, { key: "ArrowRight" });
  fireEvent.keyDown(point, { key: "Escape" });
  await elapse(0);
  const dialog = screen.getByRole("dialog");
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(dialog, { key: "Escape", repeat: true });
  expect(onClose).not.toHaveBeenCalled();
  expect(text()).toContain(CLOSING);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("goes to the next file at once on a second press, and only once", async () => {
  const { view, onClose, text } = await openLive();
  const step = vi.fn();
  view.rerender(
    createElement(BreaksDialog, {
      item: itemWith("Pilot", {}),
      visible: true,
      steps: { step, hasNext: true, hasPrevious: false },
      onClose,
    }),
  );
  await press("Remove: 10:00");
  await press("Close");
  await press("Next file");
  expect(step.mock.calls).toEqual([[1]]);
  await elapse(5_000);
  expect(step).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  await press("Remove: 20:00.5");
  await press("Next file");
  expect(text()).toContain("Going on as soon as your changes are saved.");
  await elapse(5_000);
  expect(step).toHaveBeenCalledTimes(2);
  expect(text()).not.toContain("Going on");
});

it("is not kept open by a failure that was on screen before Close was pressed", async () => {
  const { next, onClose } = await openLive();
  next.isRefused = true;
  await press("Remove: 10:00");
  await press("Remove: 20:00.5");
  await elapse(LATE_MS);
  expect(alerts()).toHaveLength(1);
  await press("Close");
  expect(onClose).not.toHaveBeenCalled();
  await elapse(LATE_MS);
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps a failure on screen when another edit is asked for while one is under way", async () => {
  const { server, next } = await openLive();
  next.isRefused = true;
  await press("Remove: 10:00");
  await press("Remove: 20:00.5");
  await elapse(LATE_MS);
  expect(alerts()).toHaveLength(1);
  await press("Remove: 30:00");
  await elapse(5_000);
  expect(alerts()).toEqual([
    expect.stringContaining("The break at 10:00 wasn't removed."),
  ]);
  expect(server.kept()).toEqual([10 * MINUTE]);
});

it("begins no move of a break whose removal is being stored", async () => {
  const { server, edits } = await openLive();
  await press("Remove: 10:00");
  nudge();
  await elapse(5_000);
  expect(edits()).toHaveLength(1);
  expect(server.kept()).toEqual([20 * MINUTE + 500, 30 * MINUTE]);
  expect(alerts()).toEqual([]);
});

it("goes by the file's length now, not the one it was listed with", async () => {
  const { accept, edits } = await openDialog(
    itemBreaks({
      durationMs: 60 * MINUTE,
      breakPoints: [breakPoint(45 * MINUTE)],
    }),
    { durationMs: 40 * MINUTE },
  );
  accept(THREE);
  const point = marker(/45:00/);
  expect(point.getAttribute("aria-valuemax")).toBe(String(60 * MINUTE));
  fireEvent.keyDown(point, { key: "ArrowLeft" });
  await elapse(1_000);
  expect(edits()).toEqual([
    { kind: "move", fromMs: 45 * MINUTE, toMs: 45 * MINUTE - 1_000 },
  ]);
});

it("keeps the focus in the dialog when the pressed button is switched off", async () => {
  const { api } = await openDialog(THREE);
  acceptCheck(api, { ...THREE, request: "checking" });
  screen.getByRole("button", { name: "Check again" }).focus();
  await press("Check again");
  expect(document.activeElement).toBe(screen.getByRole("dialog"));
});

it("hides possible breaks until asked, and uses one with a click", async () => {
  const possible = breakPoint(15 * MINUTE, { trust: "possible" });
  const { accept, edits, text } = await openDialog(
    itemBreaks({ breakPoints: [possible] }),
  );
  expect(listed()).toEqual([]);
  expect(text()).toContain("No breaks are in use.");
  fireEvent.click(screen.getByLabelText("Show possible breaks (1)"));
  expect(listed()).toEqual(["15:00"]);
  accept(
    itemBreaks({
      breakPoints: [{ ...possible, origin: "owner", trust: "trusted" }],
    }),
  );
  await press("Use this break: 15:00");
  expect(edits()).toEqual([{ kind: "add", instantMs: 15 * MINUTE }]);
  expect(screen.queryByLabelText(/Show possible/)).toBeNull();
  expect(screen.getByRole("button", { name: "Remove: 15:00" })).toBeTruthy();
});

it("keeps a file whole, and lets it have breaks again", async () => {
  const { accept, edits, text } = await openDialog(THREE);
  accept(itemBreaks({ noBreaks: true, isEdited: true }));
  fireEvent.click(screen.getByLabelText("No breaks in this file"));
  await elapse(0);
  expect(text()).toContain("This file plays whole, as you chose.");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add break here" })
      .disabled,
  ).toBe(true);
  accept(THREE);
  fireEvent.click(screen.getByLabelText("No breaks in this file"));
  await elapse(0);
  expect(edits()).toEqual([
    { kind: "keep_whole", keepWhole: true },
    { kind: "keep_whole", keepWhole: false },
  ]);
  expect(listed()).toHaveLength(3);
});

it("undoes the owner's changes only once they confirm", async () => {
  const { accept, edits } = await openDialog({ ...THREE, isEdited: true });
  accept(itemBreaks());
  await press("Undo my changes…");
  await press("Keep my changes");
  expect(edits()).toEqual([]);
  await press("Undo my changes…");
  await press("Undo my changes");
  expect(edits()).toEqual([{ kind: "undo_all" }]);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Undo my changes…" })
      .disabled,
  ).toBe(true);
});

const UNCHECKED = itemBreaks({ isChecked: false, finishedAt: null });

/** Has the server take a request for a check, which it then waits to start. */
function acceptCheck(api: BrowserApi, waiting: ItemBreaks) {
  api.handle(
    CHECK,
    () => {
      api.reply(BREAKS, waiting);
      return api.response(undefined, 202);
    },
    "POST",
  );
}

it("checks an unchecked file and shows what was found", async () => {
  const { api, text } = await openDialog(UNCHECKED);
  expect(text()).toContain("kraziTV hasn't checked this file yet.");
  acceptCheck(api, { ...UNCHECKED, request: "waiting" });
  await press("Check now");
  expect(text()).toContain("Looking for breaks");
  api.reply(BREAKS, { ...UNCHECKED, request: "checking" });
  await elapse(1_000);
  expect(text()).toContain("Looking for breaks");
  api.reply(BREAKS, itemBreaks({ breakPoints: [breakPoint(10 * MINUTE)] }));
  await elapse(1_000);
  expect(text()).not.toContain("Looking for breaks");
  expect(text()).toContain("Checked 12/29/2026, 3:12 PM.");
  expect(listed()).toEqual(["10:00"]);
  expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
});

it("keeps the breaks while checking again, and says so when that fails", async () => {
  const { api, text } = await openDialog(THREE);
  acceptCheck(api, { ...THREE, request: "checking" });
  await press("Check again");
  expect(listed()).toHaveLength(3);
  api.reply(BREAKS, {
    ...THREE,
    failureKind: "took_too_long",
    failureReason: "Looking for breaks took too long",
  });
  await elapse(1_000);
  expect(listed()).toHaveLength(3);
  expect(text()).toContain(
    "Last try failed 12/29/2026, 3:12 PM. Checking this file took too long. The breaks below are the ones it had before.",
  );
});

it("points to no breaks below a failed check when only possible ones are kept", async () => {
  const { text } = await openDialog(
    itemBreaks({
      breakPoints: [breakPoint(10 * MINUTE, { trust: "possible" })],
      failureKind: "took_too_long",
      failureReason: "Looking for breaks took too long",
    }),
  );
  expect(text()).toContain("Last try failed");
  expect(text()).toContain("No breaks are in use.");
  expect(text()).not.toContain("The breaks below");
});

it("still offers a check of a file only moved up in line, which a pause holds up", async () => {
  const { api, text } = await openDialog({ ...UNCHECKED, request: "waiting" });
  expect(text()).toContain("This file is in line to be checked.");
  expect(text()).not.toContain("Looking for breaks");
  acceptCheck(api, { ...UNCHECKED, request: "waiting" });
  await press("Check now");
  expect(api.requestsTo(CHECK)).toHaveLength(1);
  expect(text()).toContain("Looking for breaks");
});

it("says why a file asked for is not checked while FFmpeg cannot be started, and can be asked again", async () => {
  const { api, text } = await openDialog(UNCHECKED);
  const heldUp = {
    ...UNCHECKED,
    request: "waiting" as const,
    cannotUseFfmpeg: true,
  };
  acceptCheck(api, heldUp);
  await press("Check now");
  expect(text()).toContain("Nothing can be checked right now");
  expect(text()).toContain(
    "kraziTV can't use FFmpeg, the program it checks files with. It may be missing or damaged. Files stay in line until it works.",
  );
  expect(text()).not.toContain("Looking for breaks");
  expect(text()).not.toContain("It starts as soon as");

  acceptCheck(api, { ...UNCHECKED, request: "checking" });
  await press("Check now");
  expect(api.requestsTo(CHECK)).toHaveLength(2);
  expect(text()).toContain("Looking for breaks");
  expect(text()).not.toContain("FFmpeg");
});

it("says that a file asked for waits for its drive, until the drive is back, and can be asked again", async () => {
  const { api, text } = await openDialog(UNCHECKED);
  const gone = {
    ...UNCHECKED,
    request: "waiting" as const,
    isOutOfReach: true,
    // FFmpeg is not tried on a file that is not there.
    cannotUseFfmpeg: true,
  };
  acceptCheck(api, gone);
  await press("Check now");
  expect(text()).toContain("This file can't be found or read right now");
  expect(text()).toContain(
    "It waits until it's back. If its drive is unplugged, plug it back in.",
  );
  expect(text()).not.toContain("Looking for breaks");
  expect(text()).not.toContain("It starts as soon as");
  expect(text()).not.toContain("FFmpeg");

  await press("Check now");
  expect(api.requestsTo(CHECK)).toHaveLength(2);
  expect(text()).toContain("This file can't be found or read right now");

  // kraziTV found it again by itself.
  api.reply(BREAKS, { ...UNCHECKED, request: "checking" });
  await elapse(1_000);
  expect(text()).toContain("Looking for breaks");
  expect(text()).not.toContain("can't be found or read");
});

it("sends the owner to a media scan for a waiting file the last one did not find, until one does", async () => {
  const { api, text } = await openDialog(UNCHECKED);
  acceptCheck(api, {
    ...UNCHECKED,
    request: "waiting",
    isOutOfReach: true,
  });
  await press("Check now");
  expect(text()).toContain("It waits until it's back.");

  // A media scan ended without finding it.
  api.reply(BREAKS, { ...UNCHECKED, request: "waiting", isAvailable: false });
  await elapse(1_000);
  expect(text()).toContain(
    "The last media scan couldn't find or read this file",
  );
  expect(text()).toContain(
    "Once it's there and can be read, choose Scan on its media root in Media Library. It can be checked after that.",
  );
  expect(text()).not.toContain("It waits until it's back");
  expect(text()).not.toContain("It starts as soon as");
  // The server would refuse it.
  expect(screen.queryByRole("button", { name: /^Check/ })).toBeNull();

  // Another one did.
  api.reply(BREAKS, { ...UNCHECKED, request: "checking" });
  await elapse(1_000);
  expect(text()).toContain("Looking for breaks");
  expect(text()).not.toContain("The last media scan");
});

it("offers no check of a file replaced since the last media scan", async () => {
  const { text } = await openDialog({
    ...THREE,
    isFileChanged: true,
    failureKind: "file_changed",
  });
  expect(text()).toContain("File changed; check your breaks");
  expect(text()).toContain("Scan its folder in Media Library");
  expect(screen.queryByRole("button", { name: /^Check/ })).toBeNull();
});

it("shows an edit over a read that began before it", async () => {
  const { api, accept } = await openDialog(THREE);
  api.hold(BREAKS);
  await elapse(1_000);
  accept(itemBreaks({ isEdited: true }));
  const stale = api.requestsTo(BREAKS).at(-1)!;
  await press("Remove: 10:00");
  expect(stale.signal?.aborted).toBe(true);
  expect(listed()).toEqual([]);
});

it("says what a file without a known length needs", async () => {
  const { text } = await openDialog({
    ...UNCHECKED,
    durationMs: null,
  });
  expect(text()).toContain("couldn't read how long this file is");
  expect(screen.queryByRole("button", { name: "Add break here" })).toBeNull();
});

it("stops reading while its window is hidden", async () => {
  const { api, view, onClose } = await openDialog(THREE);
  const item = { ...itemWith("Pilot", {}) };
  view.rerender(createElement(BreaksDialog, { item, visible: false, onClose }));
  const before = api.requestsTo(BREAKS).length;
  await elapse(10_000);
  expect(api.requestsTo(BREAKS)).toHaveLength(before);
});
