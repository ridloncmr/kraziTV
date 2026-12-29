// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
