// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyStylesheet } from "../testing/apply-stylesheet.js";
import { styleRules } from "../testing/style-rules.js";
import {
  storedReminder,
  storeReminder,
  trayBalloon,
} from "../testing/tray-queries.js";
import type { TrayReminder } from "./contracts.js";
import { TrayReminders } from "./tray-reminders.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** A reminder whose condition holds, with its own storage key and words. */
function reminder(
  name: string,
  overrides: Partial<TrayReminder> = {},
): TrayReminder {
  return {
    storageKey: `krazitv.${name}Reminder`,
    words: {
      title: `${name} title`,
      sentence: `${name} sentence.`,
      quip: `${name} quip.`,
      action: `Do ${name}`,
    },
    shows: true,
    holds: true,
    act: () => {},
    ...overrides,
  };
}

/** A reminder that has stopped showing, as one whose condition ended. */
const ended = (name: string) => reminder(name, { shows: false, holds: false });

/** The tray's one icon, by whatever title it carries. */
const icon = () => screen.queryByRole("button", { name: /title$/ });

it("opens only the first holding reminder, and the icon names that one", async () => {
  render(
    createElement(TrayReminders, {
      reminders: [ended("hidden"), reminder("first"), reminder("second")],
    }),
  );

  expect(
    await screen.findByRole("dialog", { name: "first title" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(icon()!.getAttribute("aria-label")).toBe("first title");
});

it("hands the icon to the next reminder when the first ends, which then opens by itself once", async () => {
  const { rerender } = render(
    createElement(TrayReminders, {
      reminders: [reminder("first"), reminder("second")],
    }),
  );
  await screen.findByRole("dialog", { name: "first title" });

  rerender(
    createElement(TrayReminders, {
      reminders: [ended("first"), reminder("second")],
    }),
  );
  expect(
    await screen.findByRole("dialog", { name: "second title" }),
  ).toBeTruthy();
  expect(icon()!.getAttribute("aria-label")).toBe("second title");

  // The first returns, but never closes the balloon being read.
  rerender(
    createElement(TrayReminders, {
      reminders: [reminder("first"), reminder("second")],
    }),
  );
  expect(trayBalloon("second title")).toBeTruthy();
  expect(icon()!.getAttribute("aria-label")).toBe("second title");

  // Once that is answered it takes the icon back, but has had its turn.
  fireEvent.click(screen.getByRole("button", { name: "Remind me later" }));
  expect(trayBalloon()).toBeNull();
  expect(icon()!.getAttribute("aria-label")).toBe("first title");

  // The first ends again: the second leads once more, but has had its turn too.
  rerender(
    createElement(TrayReminders, {
      reminders: [ended("first"), reminder("second")],
    }),
  );
  expect(trayBalloon()).toBeNull();
  expect(icon()!.getAttribute("aria-label")).toBe("second title");
});

it("never opens a reminder by itself while it only shows, but its icon opens it with focus", () => {
  render(
    createElement(TrayReminders, {
      reminders: [reminder("first", { holds: false })],
    }),
  );
  expect(trayBalloon()).toBeNull();

  fireEvent.click(icon()!);

  const opened = screen.getByRole("dialog", { name: "first title" });
  expect(document.activeElement).toBe(
    within(opened).getByRole("button", { name: "Do first" }),
  );
});

it("runs the main action and snoozes only that reminder", () => {
  const act = vi.fn();
  render(
    createElement(TrayReminders, {
      reminders: [reminder("first", { act }), reminder("second")],
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Do first" }));

  expect(act).toHaveBeenCalledOnce();
  expect(trayBalloon("first title")).toBeNull();
  expect(storedReminder("krazitv.firstReminder")).toMatchObject({
    remindAfter: expect.any(Number),
  });
  expect(storedReminder("krazitv.secondReminder")).toBeNull();
});

it.each([
  ["Remind me later", { remindAfter: expect.any(Number) }],
  ["Close", { remindAfter: expect.any(Number) }],
  ["Escape", { remindAfter: expect.any(Number) }],
  ["Don't remind me", { never: true }],
])(
  "stores %s under the answered reminder alone, so the next then opens by itself",
  async (answer, choice) => {
    render(
      createElement(TrayReminders, {
        reminders: [reminder("first"), reminder("second")],
      }),
    );
    const opened = await screen.findByRole("dialog", { name: "first title" });

    if (answer === "Escape") fireEvent.keyDown(opened, { key: "Escape" });
    else fireEvent.click(within(opened).getByRole("button", { name: answer }));

    expect(storedReminder("krazitv.firstReminder")).toEqual(choice);
    expect(storedReminder("krazitv.secondReminder")).toBeNull();
    // The first still shows, but is answered, so the second leads.
    const next = await screen.findByRole("dialog", { name: "second title" });
    expect(screen.getAllByRole("dialog")).toEqual([next]);
    expect(next.contains(document.activeElement)).toBe(false);
    expect(icon()!.getAttribute("aria-label")).toBe("second title");
  },
);

it("keeps a balloon the owner opened when another reminder comes due, until they close it", async () => {
  storeReminder("krazitv.firstReminder", { never: true });
  const { rerender } = render(
    createElement(TrayReminders, {
      reminders: [reminder("first"), ended("second")],
    }),
  );
  expect(trayBalloon()).toBeNull();
  fireEvent.click(icon()!);

  rerender(
    createElement(TrayReminders, {
      reminders: [reminder("first"), reminder("second")],
    }),
  );
  expect(trayBalloon("first title")).toBeTruthy();
  expect(icon()!.getAttribute("aria-label")).toBe("first title");

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(
    await screen.findByRole("dialog", { name: "second title" }),
  ).toBeTruthy();
});

it("tells a reminder of the once kind one time, whatever becomes of its balloon", async () => {
  const once = reminder("once", { once: true });
  const { rerender, unmount } = render(
    createElement(TrayReminders, { reminders: [once] }),
  );
  const opened = await screen.findByRole("dialog", { name: "once title" });
  expect(storedReminder(once.storageKey)).toEqual({ never: true });
  // Both would promise something about a balloon that never returns.
  expect(
    within(opened)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["✕", "Do once"]);

  // It stays while it is read, also once it no longer holds.
  rerender(
    createElement(TrayReminders, { reminders: [{ ...once, holds: false }] }),
  );
  fireEvent.click(within(opened).getByRole("button", { name: "Close" }));
  expect(storedReminder(once.storageKey)).toEqual({ never: true });
  expect(icon()).toBeNull();

  unmount();
  render(createElement(TrayReminders, { reminders: [once] }));
  expect(icon()).toBeNull();
  expect(trayBalloon()).toBeNull();
});

it("leaves the icon to the status until a reminder of the once kind may open", async () => {
  const waiting = reminder("once", { once: true, holds: false });
  const { rerender } = render(
    createElement(TrayReminders, { reminders: [waiting], status: running(1) }),
  );
  expect(icon()!.getAttribute("aria-label")).toBe("1 done title");

  rerender(
    createElement(TrayReminders, {
      reminders: [{ ...waiting, holds: true }],
      status: running(1),
    }),
  );
  expect(
    await screen.findByRole("dialog", { name: "once title" }),
  ).toBeTruthy();
});

/** A status the tray shows while work runs, counting `done`. */
const running = (done: number) => ({
  title: `${done} done title`,
  sentence: "Running sentence.",
  quip: "Running quip.",
});

it("lets a showing reminder lead over the status, which takes the icon only after, never opening by itself", async () => {
  const { rerender } = render(
    createElement(TrayReminders, {
      reminders: [reminder("first")],
      status: running(1),
    }),
  );
  await screen.findByRole("dialog", { name: "first title" });

  rerender(
    createElement(TrayReminders, {
      reminders: [ended("first")],
      status: running(1),
    }),
  );

  expect(icon()!.getAttribute("aria-label")).toBe("1 done title");
  expect(trayBalloon()).toBeNull();
});

it("keeps the status balloon open while its count moves, and closes it when the work ends", () => {
  const { rerender } = render(
    createElement(TrayReminders, { reminders: [], status: running(1) }),
  );
  fireEvent.click(icon()!);
  expect(screen.getByRole("dialog", { name: "1 done title" })).toBeTruthy();

  rerender(createElement(TrayReminders, { reminders: [], status: running(2) }));
  expect(screen.getByRole("dialog", { name: "2 done title" })).toBeTruthy();

  rerender(createElement(TrayReminders, { reminders: [], status: undefined }));
  expect(trayBalloon()).toBeNull();
  expect(icon()).toBeNull();
});

it("keeps the balloon's rise out of reduced motion in the stylesheet that draws it", () => {
  applyStylesheet("tray-reminders/tray-reminders.css");
  render(createElement(TrayReminders, { reminders: [reminder("first")] }));
  const opened = screen.getByRole("dialog", { name: "first title" });
  const rules = styleRules().filter(({ rule }) =>
    opened.matches(rule.selectorText),
  );

  // It rises and fades in by default, and only fades under reduced motion.
  expect(
    rules.some(
      ({ rule, media }) =>
        media === null && rule.style.transition.includes("transform"),
    ),
  ).toBe(true);
  const reduced = rules.filter(
    ({ media }) => media === "(prefers-reduced-motion: reduce)",
  );
  expect(reduced.map(({ rule }) => rule.style.transitionProperty)).toEqual([
    "opacity",
  ]);
});

describe("beside a window's dialog", () => {
  /** The box each element reports, since jsdom lays nothing out. */
  let boxes: Map<string, DOMRect>;
  beforeEach(() => {
    applyStylesheet("tray-reminders/tray-reminders.css");
    boxes = new Map([["tray-balloon", new DOMRect(700, 500, 300, 200)]]);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        return boxes.get(this.classList[0]) ?? new DOMRect();
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll(".app-window").forEach((one) => one.remove());
  });

  /** Opens a dialog, under the balloon or clear of it, in a window. */
  function openDialog({ covered = true, front = true } = {}) {
    boxes.set(
      "window-dialog",
      covered
        ? new DOMRect(500, 300, 420, 300)
        : new DOMRect(280, 300, 420, 300),
    );
    const frame = document.createElement("section");
    frame.className = `app-window ${front ? "active" : "inactive"}`;
    const dialog = document.createElement("div");
    dialog.className = "window-dialog";
    frame.append(dialog);
    document.body.append(frame);
    return { frame, dialog, close: () => dialog.remove() };
  }
  const first = () => render(tray(reminder("first")));
  const tray = (...reminders: TrayReminder[]) =>
    createElement(TrayReminders, { reminders });
  const inSight = () => waitFor(() => expect(trayBalloon()).toBeTruthy());
  const aside = () => waitFor(() => expect(trayBalloon()).toBeNull());

  it("steps aside while a dialog would be under it, and comes back unanswered without the focus", async () => {
    first();
    fireEvent.click(icon()!);
    const { close } = openDialog();
    await aside();
    expect(icon()!.getAttribute("aria-expanded")).toBe("false");
    (document.activeElement as HTMLElement).blur();

    close();
    await inSight();
    expect(document.activeElement).toBe(document.body);
    expect(storedReminder("krazitv.firstReminder")).toBeNull();
  });

  it.each([
    ["a dialog clear of it", { covered: false }],
    ["a dialog of a window behind", { front: false }],
  ])("stays for %s", (_, where) => {
    openDialog(where);
    first();
    expect(trayBalloon()).toBeTruthy();
  });

  it("follows the dialog's window forward, and a resize that clears it", async () => {
    first();
    const { frame } = openDialog({ front: false });
    frame.className = "app-window active";
    await aside();

    boxes.set("tray-balloon", new DOMRect(1000, 700, 300, 200));
    fireEvent(window, new Event("resize"));
    await inSight();
  });

  it.each([
    [
      "a poster loads in it",
      (poster: Element) => poster.dispatchEvent(new Event("load")),
    ],
    ["its zoom ends", (poster: Element) => fireEvent.transitionEnd(poster)],
  ])("steps aside for a dialog that reaches it once %s", async (_, happen) => {
    const { dialog } = openDialog({ covered: false });
    const poster = dialog.appendChild(document.createElement("img"));
    first();
    // Rendering changed the page, which measures once more before the growth.
    await act(async () => {});
    expect(trayBalloon()).toBeTruthy();

    // Only the layout changes, so nothing but the event can tell of it.
    boxes.set("window-dialog", new DOMRect(280, 300, 440, 300));
    happen(poster);
    await aside();
  });

  it("opens over the dialog when the owner asks, and still steps aside for the next one", async () => {
    openDialog();
    first();
    expect(trayBalloon()).toBeNull();

    fireEvent.click(icon()!);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Do first" }),
    );
    openDialog();
    await aside();
  });

  it("keeps the automatic open of a reminder that ends before it was seen", async () => {
    const { close } = openDialog();
    const { rerender } = first();
    rerender(tray(ended("first")));
    close();
    rerender(tray(reminder("first")));
    await inSight();
  });

  it("records a reminder of the once kind only when it is seen, even if it no longer holds", async () => {
    const once = reminder("once", { once: true });
    const { close } = openDialog();
    const { rerender } = render(tray(once));
    expect(trayBalloon()).toBeNull();
    expect(storedReminder(once.storageKey)).toBeNull();

    rerender(tray({ ...once, holds: false }));
    close();
    await inSight();
    // Recorded just after the balloon is on the page, not with it.
    await waitFor(() =>
      expect(storedReminder(once.storageKey)).toEqual({ never: true }),
    );
  });
});
