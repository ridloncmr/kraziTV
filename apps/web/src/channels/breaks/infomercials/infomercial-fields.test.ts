// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BreakSettings } from "../../../http/contracts/break-settings.js";
import type { ListedBucketMember } from "../../../http/contracts/channel-buckets.js";
import type { ProgrammingRule } from "../../../http/contracts/programming.js";
import {
  favoritesAssignment,
  ruleFixture,
} from "../../../testing/admin-fixtures.js";
import { serveBreakSettings } from "../../../testing/break-settings-api.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import {
  CHECK_THE_SETTINGS,
  RULES_UNREAD,
  SAME_WINDOW_TIMES,
} from "../breaks-words.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SETTINGS = "/channels/one/break-settings";
const BUCKETS = "/channels/one/buckets";
const RULES = "/channels/one/programming-rules";
const KNIVES = bucketCollection("knives", "Miracle knives");
const BUSY = { error: { code: "schedule_busy", message: "busy" } };

// Opens the Breaks tab with `members` in Infomercials, on a channel that saved `saved` and has `rules`.
async function openWindow(
  members: ListedBucketMember[],
  saved?: Partial<BreakSettings>,
  rules: ProgrammingRule[] = [],
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  const buckets = serveBuckets(api, { infomercial: members });
  const held = serveBreakSettings(api, saved);
  api.reply(RULES, rules);
  api.reply("/programming-timezone", {
    programmingTimezone: "America/Chicago",
  });
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "Breaks");
  const group = within(
    await screen.findByRole("group", { name: "Infomercials" }),
  );
  await group.findByLabelText("From");
  return { api, buckets, held, group };
}

type Group = Awaited<ReturnType<typeof openWindow>>["group"];

const time = (group: Group, label: "From" | "To") =>
  group.getByLabelText<HTMLInputElement>(label);

const type = (group: Group, label: "From" | "To", value: string) =>
  fireEvent.change(time(group, label), { target: { value } });

// Types a time and leaves both fields.
const setTime = (group: Group, label: "From" | "To", value: string) => {
  type(group, label, value);
  fireEvent.blur(time(group, label));
};

const shownTimes = (group: Group) => [
  time(group, "From").value,
  time(group, "To").value,
];

const hideTitles = (group: Group) =>
  group.getByRole<HTMLInputElement>("checkbox", {
    name: "Hide titles in the guide",
  });

// What each save sent, in order.
const saves = (api: BrowserApi) =>
  api
    .requestsTo(SETTINGS)
    .filter(({ method }) => method === "PATCH")
    .map(({ body }) => body);

it("shows 2 AM to 5 AM and titles in the guide for a channel that saved nothing", async () => {
  const { group } = await openWindow([]);
  expect(shownTimes(group)).toEqual(["02:00", "05:00"]);
  expect(hideTitles(group).checked).toBe(false);
  expect(
    group.getByText(
      "Infomercials will air every day from 2 AM to 5 AM once something that fits is in here.",
    ),
  ).toBeTruthy();
  expect(await group.findByText(/timezone, America\/Chicago,/)).toBeTruthy();
});

it("says when they air, and that the show on at the start finishes, once the bucket gives a window", async () => {
  const { group } = await openWindow([KNIVES], {
    infomercialStartMinute: 23 * 60 + 30,
  });
  expect(
    group.getByText(
      "Infomercials can air every day from 11:30 PM to 5 AM, in place of this channel's shows. The show on at 11:30 PM finishes first.",
    ),
  ).toBeTruthy();
});

it("reads as giving no window with only a program too long for it, and says so on its row", async () => {
  const { group } = await openWindow([
    bucketFile("telethon", "Telethon", { tooLongForWindowCount: 1 }),
  ]);
  expect(group.getByText(/^Infomercials will air every day/)).toBeTruthy();
  expect(group.getByText("Nothing here can air right now.")).toBeTruthy();
  const row = group.getByRole("row", { name: /Telethon/ });
  expect(row.textContent).toContain(
    "1 file is too long to fit between From and To",
  );
  expect(row.textContent).toContain("0 files");
});

it("counts only infomercials that fit, beside others that are too long", async () => {
  const { group } = await openWindow([
    bucketCollection("knives", "Miracle knives", { tooLongForWindowCount: 10 }),
    bucketFile("telethon", "Telethon", { tooLongForWindowCount: 1 }),
  ]);
  expect(
    group.getByText("About 2 different infomercials, 1:00 total."),
  ).toBeTruthy();
});

it("saves each field alone, as its minute of the day", async () => {
  const { api, group } = await openWindow([KNIVES]);
  setTime(group, "From", "01:30");
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  setTime(group, "To", "06:00");
  await waitFor(() => expect(saves(api)).toHaveLength(2));
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  fireEvent.click(hideTitles(group));
  await waitFor(() =>
    expect(saves(api)).toEqual([
      { infomercialStartMinute: 90 },
      { infomercialEndMinute: 360 },
      { hideInfomercialTitles: true },
    ]),
  );
  expect(shownTimes(group)).toEqual(["01:30", "06:00"]);
  expect(hideTitles(group).checked).toBe(true);
});

it("reads the bucket again after the window moves, since other programs fit it then", async () => {
  const { api, buckets, group } = await openWindow([KNIVES]);
  buckets.set("infomercial", [{ ...KNIVES, tooLongForWindowCount: 12 }]);
  setTime(group, "To", "02:15");
  expect(
    await group.findByText("12 files are too long to fit between From and To"),
  ).toBeTruthy();
  expect(
    group.getByText(/^Infomercials will air every day from 2 AM to 2:15 AM/),
  ).toBeTruthy();
  expect(api.readAfterLastWrite(BUCKETS)).toBe(true);
});

it("saves nothing while both times are the same, then every time that changed", async () => {
  const { api, group } = await openWindow([KNIVES]);
  setTime(group, "From", "05:00");
  expect(group.getByRole("alert").textContent).toBe(SAME_WINDOW_TIMES);
  expect(shownTimes(group)).toEqual(["05:00", "05:00"]);
  expect(saves(api)).toEqual([]);

  setTime(group, "To", "08:00");
  expect(group.queryByRole("alert")).toBeNull();
  await waitFor(() =>
    expect(saves(api)).toEqual([
      { infomercialStartMinute: 300, infomercialEndMinute: 480 },
    ]),
  );
});

it("saves a time once, when the fields are left, and not what it reads while it is typed", async () => {
  const { api, group } = await openWindow([KNIVES]);
  // As a browser reports 10:30 PM typed over 5:00 AM; 2:00 AM is From's own.
  for (const value of ["01:00", "02:00", "10:00", "10:30", "22:30"]) {
    type(group, "To", value);
    expect(time(group, "To").value).toBe(value);
    expect(group.queryByRole("alert")).toBeNull();
  }
  expect(saves(api)).toEqual([]);

  fireEvent.blur(time(group, "To"));
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(saves(api)).toEqual([{ infomercialEndMinute: 22 * 60 + 30 }]);
  expect(shownTimes(group)).toEqual(["02:00", "22:30"]);
});

it("saves a time on Enter, and not again when the fields are left", async () => {
  const { api, group } = await openWindow([KNIVES]);
  type(group, "From", "03:00");
  fireEvent.keyDown(time(group, "From"), { key: "Enter" });
  fireEvent.blur(time(group, "From"));
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(saves(api)).toEqual([{ infomercialStartMinute: 180 }]);
});

it("saves both ends together, and not the window between, when the focus goes from one to the other", async () => {
  const { api, group } = await openWindow([KNIVES]);
  type(group, "From", "06:00");
  fireEvent.blur(time(group, "From"), { relatedTarget: time(group, "To") });
  type(group, "To", "09:00");
  expect(saves(api)).toEqual([]);

  fireEvent.blur(time(group, "To"), { relatedTarget: hideTitles(group) });
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(saves(api)).toEqual([
    { infomercialStartMinute: 360, infomercialEndMinute: 540 },
  ]);
  expect(shownTimes(group)).toEqual(["06:00", "09:00"]);
});

it("refuses equal times only once both fields are left", async () => {
  const { api, group } = await openWindow([KNIVES]);
  type(group, "From", "05:00");
  fireEvent.blur(time(group, "From"), { relatedTarget: time(group, "To") });
  expect(group.queryByRole("alert")).toBeNull();

  fireEvent.blur(time(group, "To"));
  expect(group.getByRole("alert").textContent).toBe(SAME_WINDOW_TIMES);
  expect(saves(api)).toEqual([]);
});

it("puts back only the field left empty, and keeps the other's refused time", async () => {
  const { api, group } = await openWindow([KNIVES]);
  setTime(group, "From", "05:00");
  setTime(group, "To", "");
  expect(shownTimes(group)).toEqual(["05:00", "05:00"]);
  expect(group.getByRole("alert").textContent).toBe(SAME_WINDOW_TIMES);
  expect(saves(api)).toEqual([]);
});

it("saves nothing for a time that is not filled in, and puts it back when it is left", async () => {
  const { api, group } = await openWindow([KNIVES]);
  type(group, "From", "");
  expect(shownTimes(group)).toEqual(["", "05:00"]);
  expect(group.queryByRole("alert")).toBeNull();
  fireEvent.blur(time(group, "From"));
  expect(shownTimes(group)).toEqual(["02:00", "05:00"]);
  expect(saves(api)).toEqual([]);
});

it.each<[string, (group: Group) => void]>([
  ["a time", (group) => setTime(group, "To", "06:00")],
  ["hiding titles", (group) => void fireEvent.click(hideTitles(group))],
])(
  "says why saving %s failed, and puts back what is stored",
  async (_, edit) => {
    const { api, group } = await openWindow([KNIVES]);
    api.reply(SETTINGS, BUSY, "PATCH", 503);
    edit(group);
    expect((await group.findByRole("alert")).textContent).toMatch(
      /busy saving another change/,
    );
    expect(group.getByText(CHECK_THE_SETTINGS)).toBeTruthy();
    expect(shownTimes(group)).toEqual(["02:00", "05:00"]);
    expect(hideTitles(group).checked).toBe(false);
  },
);

it("names only the part of the window that hours leave out, and follows the window", async () => {
  const hours = { startMinute: 120, endMinute: 240 };
  const { group } = await openWindow([{ ...KNIVES, hours }]);
  expect(
    group.getByText("Nothing here can air from 4 AM to 5 AM."),
  ).toBeTruthy();
  setTime(group, "To", "04:00");
  await waitFor(() => expect(group.queryByText(/^Nothing here/)).toBeNull());
});

it("promises no infomercials when the hours leave out the whole window", async () => {
  const hours = { startMinute: 8 * 60, endMinute: 12 * 60 };
  const { group } = await openWindow([{ ...KNIVES, hours }]);
  expect(
    group.getByText("Nothing here can air from 2 AM to 5 AM."),
  ).toBeTruthy();
  expect(
    group.getByText(/^This channel's shows go on as usual from 2 AM to 5 AM\./),
  ).toBeTruthy();
  expect(group.queryByText(/^Infomercials (can|will) air/)).toBeNull();
});

// Two rules that lose hours to the usual window, and one without a show to lose any.
const HORROR = ruleFixture("horror", "Horror", ["favorites"], {
  window: { startMinute: 0, endMinute: 4 * 60 },
});
const HOLIDAYS = ruleFixture("holidays", "Holidays", ["favorites"]);
const EMPTY = ruleFixture("empty", "Someday", []);

const replaced = (group: Group) =>
  group.queryAllByText(/^This replaces your/).map((each) => each.textContent);

it("names each rule it replaces and the hours it loses, in saved order, but not one without shows", async () => {
  const { group } = await openWindow([KNIVES], {}, [HORROR, EMPTY, HOLIDAYS]);
  await waitFor(() =>
    expect(replaced(group)).toEqual([
      "This replaces your Horror rule from 2 AM to 4 AM.",
      "This replaces your Holidays rule from 2 AM to 5 AM.",
    ]),
  );
});

it("names the hours of the saved window, and not of a time still being typed", async () => {
  const { group } = await openWindow([KNIVES], {}, [HORROR]);
  await waitFor(() => expect(replaced(group)).toHaveLength(1));
  type(group, "To", "03:00");
  expect(replaced(group)).toEqual([
    "This replaces your Horror rule from 2 AM to 4 AM.",
  ]);
  fireEvent.blur(time(group, "To"));
  await waitFor(() =>
    expect(replaced(group)).toEqual([
      "This replaces your Horror rule from 2 AM to 3 AM.",
    ]),
  );
});

const isDimmed = (group: Group) =>
  group
    .getAllByText(/^This replaces your/)
    .map((each) => each.classList.contains("out-of-date"));

it("follows a rule deleted on the Rules tab, dimmed until the rules are read again", async () => {
  const { api, group } = await openWindow([KNIVES], {}, [HORROR, HOLIDAYS]);
  await waitFor(() => expect(isDimmed(group)).toEqual([false, false]));
  fireEvent.click(screen.getByRole("tab", { name: "Rules" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for Horror" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
  api.handle(
    `${RULES}/horror`,
    () => {
      api.hold(RULES);
      return api.response(null, 204);
    },
    "DELETE",
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }),
  );
  await waitFor(() => expect(isDimmed(group)).toEqual([true, true]));
  await waitFor(() => expect(api.readAfterLastWrite(RULES)).toBe(true));
  api.release(RULES, [HOLIDAYS]);
  await waitFor(() =>
    expect(replaced(group)).toEqual([
      "This replaces your Holidays rule from 2 AM to 5 AM.",
    ]),
  );
  await waitFor(() => expect(isDimmed(group)).toEqual([false]));
});

it("dims what it names when the rules could not be read again", async () => {
  const { api, group } = await openWindow([KNIVES], {}, [HORROR]);
  await waitFor(() => expect(isDimmed(group)).toEqual([false]));
  api.reply(RULES, BUSY, "GET", 503);
  fireEvent.focus(window);
  await group.findByText(RULES_UNREAD);
  expect(isDimmed(group)).toEqual([true]);
});

it("names no rule while the bucket gives no window", async () => {
  const { api, group } = await openWindow([], {}, [HOLIDAYS]);
  await waitFor(() => expect(api.requestsTo(RULES)).not.toEqual([]));
  await group.findByText(/^Infomercials will air every day/);
  expect(replaced(group)).toEqual([]);
});

it("says so when the rules could not be read, but only once there is a window", async () => {
  const { api, buckets, group } = await openWindow([]);
  api.reply(RULES, BUSY, "GET", 503);
  fireEvent.focus(window);
  await waitFor(() => expect(api.requestsTo(RULES).length).toBeGreaterThan(1));
  expect(group.queryByText(RULES_UNREAD)).toBeNull();
  buckets.set("infomercial", [KNIVES]);
  fireEvent.blur(window);
  fireEvent.focus(window);
  expect(await group.findByText(RULES_UNREAD)).toBeTruthy();
});
