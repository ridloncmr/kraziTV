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
import { favoritesAssignment } from "../../../testing/admin-fixtures.js";
import { serveBreakSettings } from "../../../testing/break-settings-api.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { CHECK_THE_SETTINGS, SAME_WINDOW_TIMES } from "../breaks-words.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SETTINGS = "/channels/one/break-settings";
const BUCKETS = "/channels/one/buckets";
const KNIVES = bucketCollection("knives", "Miracle knives");
const BUSY = { error: { code: "schedule_busy", message: "busy" } };

// Opens the Breaks tab with `members` in Infomercials, on a channel that saved `saved`.
async function openWindow(
  members: ListedBucketMember[],
  saved?: Partial<BreakSettings>,
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  const buckets = serveBuckets(api, { infomercial: members });
  const held = serveBreakSettings(api, saved);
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

const setTime = (group: Group, label: "From" | "To", value: string) =>
  fireEvent.change(time(group, label), { target: { value } });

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

it("saves nothing for a time that is not filled in, and puts it back when it is left", async () => {
  const { api, group } = await openWindow([KNIVES]);
  setTime(group, "From", "");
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
