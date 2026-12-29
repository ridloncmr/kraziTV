// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { itemWith } from "../../testing/admin-fixtures.js";
import { breakPoint } from "../../testing/break-scan-fixtures.js";
import { serveBreaks } from "../../testing/break-server.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { FakeIntersectionObserver } from "../../testing/fake-intersection-observer.js";
import { elapse } from "../../testing/fake-time.js";
import { breakTime, parseBreakTime } from "./break-time.js";
import { BreaksDialog } from "./breaks-dialog.js";

const DURATION_MS = 40 * 60_000;
/** One pixel of the timeline is six seconds. */
const TRACK_PX = 400;
const PIXEL_MS = DURATION_MS / TRACK_PX;
/** The longest a read is on its way: longer than an edit, so one can arrive old. */
const READ_MS = 700;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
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

/**
 * Lets time pass, rendering after each thing that happens, as a browser does:
 * two answers in one render would let an old read undo the edit before it.
 */
async function pass(ms: number) {
  const end = Date.now() + ms;
  setTimeout(() => undefined, ms);
  while (Date.now() < end) await act(() => vi.advanceTimersToNextTimerAsync());
}

/** Lets a read under way, the second before the next, and that one pass. */
const readAgain = () => pass(2 * READ_MS + 1_000);

/** A break as the owner thinks of it, wherever it is by now. */
interface Meant {
  atMs: number;
  isGone: boolean;
}

/** Something the owner asked for: a break put at `toMs`, or else taken out. */
interface Wish {
  kind: "add" | "move" | "remove";
  one: Meant;
  toMs?: number;
}

/** Numbers below `limit` that are the same on every run (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return (limit: number): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * limit);
  };
}

/**
 * What the owner means, told from what they pressed and which edits the server
 * stored, without the dialog's own bookkeeping.
 */
function ownersMind(startMs: readonly number[], outcomes: readonly boolean[]) {
  const all: Meant[] = startMs.map((atMs) => ({ atMs, isGone: false }));
  const wishes: Wish[] = [];
  let answered = 0;
  let failedCount = 0;
  /** The errors that belong on screen, in order. */
  let errors: string[] = [];
  function fail(words: string) {
    failedCount += 1;
    errors.push(words);
  }
  /** Grants or refuses every wish whose turn has come. */
  function catchUp() {
    for (let wish = wishes[0]; wish; wish = wishes[0]) {
      const { kind, one, toMs = one.atMs } = wish;
      const [from, to] = [breakTime(one.atMs), breakTime(toMs)];
      if (kind === "move" && (toMs === one.atMs || one.isGone)) {
        // Nothing to ask the server.
        if (toMs !== one.atMs)
          fail(
            `The break at ${from} wasn't moved to ${to}. It is no longer in this file.`,
          );
      } else {
        if (answered === outcomes.length) return;
        if (outcomes[answered++]) {
          one.atMs = toMs;
          one.isGone = kind === "remove";
        } else {
          const what = {
            add: `The break at ${to} wasn't added.`,
            move: `The break at ${from} wasn't moved to ${to}.`,
            remove: `The break at ${from} wasn't removed.`,
          }[kind];
          fail(
            `${what} kraziTV is busy saving another change. Try again in a moment.`,
          );
        }
      }
      wishes.shift();
    }
  }
  return {
    /** Takes a wish; one made while nothing is under way starts afresh. */
    wish(next: Wish) {
      catchUp();
      if (wishes.length === 0) errors = [];
      if (next.kind === "add") all.push(next.one);
      wishes.push(next);
    },
    isWaiting() {
      catchUp();
      return wishes.length > 0;
    },
    /** The break shown at a place, which may be one the server has just stored. */
    shownAt(ms: number): Meant {
      catchUp();
      const one =
        all.find(({ atMs, isGone }) => !isGone && atMs === ms) ??
        wishes.find(({ toMs }) => toMs === ms)?.one;
      if (!one) throw new Error(`No break is meant to be at ${breakTime(ms)}`);
      return one;
    },
    /** The file is opened anew, which shows no error of before. */
    startAfresh() {
      errors = [];
    },
    places() {
      catchUp();
      return all
        .filter(({ isGone }) => !isGone)
        .map(({ atMs }) => atMs)
        .sort((a, b) => a - b);
    },
    errors() {
      catchUp();
      return errors;
    },
    failedCount() {
      catchUp();
      return failedCount;
    },
  };
}

it.each([4, 9])(
  "keeps what is stored, shown and meant the same through random edits, or says what was not done (seed %i)",
  async (seed) => {
    const random = randomFrom(seed);
    const startMs = [5, 15, 25].map((minute) => minute * 60_000);
    const api = new BrowserApi();
    vi.stubGlobal("fetch", api.fetch);
    const server = serveBreaks(
      api,
      "/media-items/Pilot/breaks",
      startMs.map((ms) => breakPoint(ms)),
      {
        editMs: () => random(300),
        editAnswerMs: () => random(3) * 150,
        readMs: () => random(READ_MS),
        refuses: () => random(5) === 0,
      },
    );
    const mind = ownersMind(startMs, server.outcomes);
    let taken = new Set<number>();
    const onClose = vi.fn();
    let view: ReturnType<typeof render>;
    /** Opens the file anew and waits until its breaks are read. */
    async function open() {
      onClose.mockClear();
      mind.startAfresh();
      const item = itemWith("Pilot", {});
      view = render(
        createElement(BreaksDialog, { item, visible: true, onClose }),
      );
      await readAgain();
    }

    // Found by selector, since looking by role is most of a long test's time.
    const all = (selector: string) => [
      ...view.container.querySelectorAll<HTMLElement>(selector),
    ];
    const pick = <T>(from: readonly T[]) => from[random(from.length)];
    const instantOf = (point: HTMLElement) => Number(point.dataset.instant);
    const click = (name: string) =>
      fireEvent.click(
        all("button").find(
          (button) =>
            (button.getAttribute("aria-label") ?? button.textContent) === name,
        )!,
      );
    const isWorking = () => view.container.textContent.includes("Working…");
    /** Notes a place no other break is, was, or is going to in this round. */
    function claim(ms: number): boolean {
      if (ms < 0 || ms >= DURATION_MS || taken.has(ms)) return false;
      taken.add(ms);
      return true;
    }
    /** Such a place to type. */
    function freePlace(): number {
      for (;;) {
        const ms = random(DURATION_MS / 1_000) * 1_000;
        if (claim(ms)) return ms;
      }
    }
    async function typeTime(ms: number) {
      const field = all("form input")[0];
      fireEvent.change(field, { target: { value: "" } });
      fireEvent.change(field, { target: { value: breakTime(ms) } });
      click("OK");
      await elapse(0);
    }
    const listedMs = () =>
      all("tbody tr").map((row) =>
        parseBreakTime(row.querySelector("td")!.textContent)!,
      );
    const errors = () => all("[role=alert]").map((alert) => alert.textContent);
    /** Presses arrow keys on a break, without leaving it. */
    function pressKeys(point: HTMLElement): Wish | undefined {
      const steps = 1 + random(3);
      const fromMs = instantOf(point);
      const toMs = fromMs + steps * 1_000;
      if (!claim(toMs)) return undefined;
      act(() => point.focus());
      for (let step = 0; step < steps; step++)
        fireEvent.keyDown(point, { key: "ArrowRight" });
      return { kind: "move", one: mind.shownAt(fromMs), toMs };
    }
    /** Takes hold of a break and drags it, without letting go. */
    function drag(point: HTMLElement): Wish | undefined {
      const pixels = 1 + random(40);
      const fromMs = instantOf(point);
      const toMs = fromMs + (pixels + 3) * PIXEL_MS;
      if (!claim(toMs)) return undefined;
      const one = mind.shownAt(fromMs);
      fireEvent.pointerDown(point, { clientX: 100, button: 0 });
      act(() => point.focus());
      fireEvent.pointerMove(point, { clientX: 103 + pixels });
      return { kind: "move", one, toMs };
    }
    /** Has a check take a break away, and the dialog read that. */
    async function loseToCheck(one: Meant) {
      server.drop(one.atMs);
      one.isGone = true;
      await readAgain();
    }

    /** Waits until the server has answered everything asked of it. */
    async function settle() {
      for (let tries = 0; mind.isWaiting() && tries < 60; tries++)
        await pass(500);
      expect(mind.isWaiting()).toBe(false);
    }

    const actions = [
      async function add() {
        const toMs = freePlace();
        click("Add at time…");
        mind.wish({ kind: "add", one: { atMs: toMs, isGone: true }, toMs });
        await typeTime(toMs);
      },
      async function remove() {
        const ms = pick(listedMs());
        if (ms === undefined) return;
        mind.wish({ kind: "remove", one: mind.shownAt(ms) });
        click(`Remove: ${breakTime(ms)}`);
        await elapse(0);
      },
      async function retime() {
        const ms = pick(listedMs());
        if (ms === undefined) return;
        const one = mind.shownAt(ms);
        const isIdle = !mind.isWaiting();
        click(`Change time…: ${breakTime(ms)}`);
        if (isIdle && random(4) === 0) await loseToCheck(one);
        else await pass(random(3) * 200);
        const toMs = random(4) === 0 ? ms : freePlace();
        mind.wish({ kind: "move", one, toMs });
        await typeTime(toMs);
      },
      async function keys() {
        const point = pick(all(".break-marker"));
        if (!point) return;
        const isTaken = !isWorking();
        const wish = pressKeys(point);
        if (isTaken && wish) mind.wish(wish);
        act(() => point.blur());
        await elapse(0);
      },
      async function keysThenDrag() {
        const [first, second] = all(".break-marker");
        if (!second || isWorking()) return;
        const moved = pressKeys(first);
        if (!moved) return;
        // Taking hold of the second sends the first.
        const dragged = drag(second);
        mind.wish(moved);
        if (!dragged) act(() => first.blur());
        await pass(random(3) * 450);
        if (!dragged) return;
        mind.wish(dragged);
        fireEvent.pointerUp(second);
        await elapse(0);
      },
      async function dragLostToCheck() {
        const points = all(".break-marker");
        if (points.length < 2 || isWorking()) return;
        const dragged = drag(points[0]);
        if (!dragged) return;
        await loseToCheck(dragged.one);
        // The button was let go over nothing; then another break is clicked.
        const other = all(".break-marker")[0];
        fireEvent.pointerMove(other, { clientX: 200 });
        fireEvent.pointerDown(other, { clientX: 200, button: 0 });
        fireEvent.pointerUp(other);
        await elapse(0);
      },
    ];

    /** Any action, unless the breaks would run out or, slowing the test, pile up. */
    function nextAction() {
      const { length } = server.kept();
      if (length < 2) return actions[0];
      return length > 4 ? actions[1] : pick(actions);
    }

    await open();
    for (let round = 0; round < 5; round++) {
      // The preview's first place too, which reads as 20:00 but is a hair before.
      taken = new Set([...server.kept(), DURATION_MS / 2]);
      const steps = 6 + random(8);
      for (let step = 0; step < steps; step++) {
        // Some things can only be done, or go wrong, while nothing is under way.
        if (random(3) === 0) await settle();
        await nextAction()();
        await pass(random(3) * 100);
        // Checked at every step, since the next thing asked for may clear them.
        expect(errors()).toEqual(mind.errors());
      }
      const leaves = random(3);
      const pictures = all("img[src]");
      const failedBefore = mind.failedCount();
      if (leaves > 0) {
        const isWaiting = mind.isWaiting();
        click("Close");
        expect(onClose).toHaveBeenCalledTimes(isWaiting ? 0 : 1);
        // The second press, which waits no longer.
        if (isWaiting && leaves === 2) {
          click("Close");
          expect(onClose).toHaveBeenCalledOnce();
          view!.unmount();
        }
      }
      await settle();
      await readAgain();

      expect(server.kept()).toEqual(mind.places());
      if (leaves === 0 || onClose.mock.calls.length === 0) {
        // Still open: because nobody left, or because something failed since.
        if (leaves > 0)
          expect(mind.failedCount()).toBeGreaterThan(failedBefore);
        expect(listedMs()).toEqual(mind.places());
        expect(all(".break-marker").map(instantOf)).toEqual(mind.places());
        expect(errors()).toEqual(mind.errors());
        continue;
      }
      if (leaves === 1) expect(mind.failedCount()).toBe(failedBefore);
      view!.unmount();
      expect(pictures.some((picture) => picture.hasAttribute("src"))).toBe(
        false,
      );
      await open();
      expect(listedMs()).toEqual(mind.places());
    }
  },
);
