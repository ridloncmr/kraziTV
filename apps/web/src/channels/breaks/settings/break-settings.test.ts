// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BreakSettings } from "../../../http/contracts/break-settings.js";
import { favoritesAssignment } from "../../../testing/admin-fixtures.js";
import {
  breakSettings,
  serveBreakSettings,
} from "../../../testing/break-settings-api.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import { bucketFile, serveBuckets } from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { chooseOption, chosenOption } from "../../../testing/choose-option.js";
import { regainFocus } from "../../../testing/regain-focus.js";
import { CHECK_THE_SETTINGS, WILL_NOT_LINE_UP } from "../breaks-words.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SETTINGS = "/channels/one/break-settings";
const COLA = { commercial: [bucketFile("cola", "Cola spot")] };
const BUSY = { error: { code: "schedule_busy", message: "busy" } };

// Opens the Breaks tab over `filled` buckets, on a channel that saved `saved`.
async function openSettings(
  filled: Parameters<typeof serveBuckets>[1],
  saved?: Partial<BreakSettings>,
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  const buckets = serveBuckets(api, filled);
  const held = serveBreakSettings(api, saved);
  vi.stubGlobal("fetch", api.fetch);
  const { unmount } = await openChannelTab(api, "Breaks");
  await screen.findByRole("group", { name: "Infomercials" });
  return { api, buckets, held, unmount };
}

const setting = (name: string) =>
  screen.findByRole<HTMLSelectElement>("combobox", { name });

const group = () => screen.queryByRole("group", { name: "Break settings" });

// What each setting on screen reads, by its label.
const shown = () =>
  within(screen.getByRole("group", { name: "Break settings" }))
    .getAllByRole<HTMLSelectElement>("combobox")
    .map((select) => [
      select.labels[0]?.firstChild?.textContent,
      chosenOption(select),
    ]);

// What each save sent, in order.
const saves = (api: BrowserApi) =>
  api
    .requestsTo(SETTINGS)
    .filter(({ method }) => method === "PATCH")
    .map(({ body }) => body);

it("offers no settings while Commercials and Filler are empty, and asks for none", async () => {
  const { api } = await openSettings({});
  expect(group()).toBeNull();
  expect(api.requestsTo(SETTINGS)).toEqual([]);
});

it("shows every default once Commercials holds something", async () => {
  const { buckets } = await openSettings({});
  buckets.set("commercial", COLA.commercial);
  regainFocus();
  await setting("Line up with the clock");
  expect(shown()).toEqual([
    ["Line up with the clock", "Every couple of hours"],
    ["Commercials air", "During and between shows"],
    ["Ads in shows", "Set by the clock"],
    ["Ads in movies", "Light"],
    ["Movie breaks", "Throughout"],
    ["Longest break", "3 minutes"],
  ]);
});

it("shows the settings for a channel with only filler, but not where commercials air", async () => {
  await openSettings({ filler: [bucketFile("gag", "Gag reel")] });
  await setting("Line up with the clock");
  expect(shown().map(([label]) => label)).toEqual([
    "Line up with the clock",
    "Ads in shows",
    "Ads in movies",
    "Movie breaks",
    "Longest break",
  ]);
});

it.each(["promo", "bumper", "station_id"] as const)(
  "says a channel with only a %s will not line up, in place of the settings",
  async (bucket) => {
    await openSettings({ [bucket]: [bucketFile("clip", "Clip")] });
    expect(group()?.textContent).toContain(WILL_NOT_LINE_UP);
    expect(screen.queryByRole("combobox")).toBeNull();
  },
);

it.each(["commercial", "filler"] as const)(
  "does not say so once the channel has a %s too",
  async (bucket) => {
    await openSettings({
      promo: [bucketFile("promo", "Promo")],
      [bucket]: [bucketFile("clip", "Clip")],
    });
    await setting("Line up with the clock");
    expect(screen.queryByText(WILL_NOT_LINE_UP)).toBeNull();
  },
);

it("says nothing of the clock for a channel with only infomercials", async () => {
  await openSettings({ infomercial: [bucketFile("knives", "Knives")] });
  expect(group()).toBeNull();
});

it("lets the clock set the ads in shows until it is on Never, when the stored amount is back", async () => {
  const { api } = await openSettings(COLA, { adsInShows: "heavy" });
  const clock = await setting("Line up with the clock");
  const ads = await setting("Ads in shows");
  for (const choice of ["Every show", "Every couple of hours"]) {
    chooseOption(clock, choice);
    expect(chosenOption(clock)).toBe(choice);
    expect(chosenOption(ads)).toBe("Set by the clock");
    expect(ads.disabled).toBe(true);
  }

  chooseOption(clock, "Never");
  expect(chosenOption(ads)).toBe("Heavy");
  expect(ads.disabled).toBe(false);
  await waitFor(() =>
    expect(saves(api).at(-1)).toEqual({ clockAlignment: "never" }),
  );
});

it("says what each amount means in an episode and in a movie", async () => {
  await openSettings(COLA, { clockAlignment: "never" });
  const describedBy = (select: HTMLElement) =>
    document.getElementById(select.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  expect(describedBy(await setting("Ads in shows"))).toBe(
    "Light: about 1.5 minutes in a 22-minute episode. Normal: about 4 minutes. Heavy: about 6 minutes.",
  );
  expect(describedBy(await setting("Ads in movies"))).toBe(
    "Light: about 6 minutes in an 85-minute movie. Normal: about 14 minutes. Heavy: about 23 minutes.",
  );
});

it("saves only the setting that changed, and shows what another browser changed meanwhile", async () => {
  const { api, held } = await openSettings(COLA);
  const longest = await setting("Longest break");
  held.movieBreaks = "before_and_after_only";
  chooseOption(longest, "5 minutes");
  expect(chosenOption(longest)).toBe("5 minutes");
  await waitFor(() =>
    expect(shown().slice(-2)).toEqual([
      ["Movie breaks", "Before and after only"],
      ["Longest break", "5 minutes"],
    ]),
  );
  expect(saves(api)).toEqual([{ longestBreakMinutes: 5 }]);
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(chosenOption(longest)).toBe("5 minutes");
});

it("shows why a save failed, puts the choice back, and forgets the error at the next choice", async () => {
  const { api, held } = await openSettings(COLA);
  api.reply(SETTINGS, BUSY, "PATCH", 503);
  const movies = await setting("Ads in movies");
  chooseOption(movies, "Heavy");
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /busy saving another change/,
  );
  expect(screen.getByText(CHECK_THE_SETTINGS)).toBeTruthy();
  // Under the field it is about, since the end of the group may be out of sight.
  const failure = screen.getByRole("alert");
  const below = Node.DOCUMENT_POSITION_FOLLOWING;
  expect(movies.compareDocumentPosition(failure) & below).toBeTruthy();
  expect(
    failure.compareDocumentPosition(await setting("Movie breaks")) & below,
  ).toBeTruthy();
  await waitFor(() => expect(chosenOption(movies)).toBe("Light"));
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));

  serveBreakSettings(api, held);
  chooseOption(movies, "Normal");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(chosenOption(movies)).toBe("Normal");
});

it("sends one save at a time, so an older answer never puts an older choice back", async () => {
  const { api } = await openSettings(COLA);
  const longest = await setting("Longest break");
  api.hold(SETTINGS, "PATCH");
  chooseOption(longest, "4 minutes");
  chooseOption(longest, "5 minutes");
  chooseOption(longest, "6 minutes");
  expect(saves(api)).toEqual([{ longestBreakMinutes: 4 }]);
  expect(longest.disabled).toBe(false);

  api.release(SETTINGS, breakSettings({ longestBreakMinutes: 4 }), "PATCH");
  await waitFor(() => expect(saves(api)).toHaveLength(2));
  expect(chosenOption(longest)).toBe("6 minutes");
  api.reply(SETTINGS, breakSettings({ longestBreakMinutes: 6 }));
  api.release(SETTINGS, breakSettings({ longestBreakMinutes: 6 }), "PATCH");
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(saves(api)[1]).toEqual({ longestBreakMinutes: 6 });
  expect(chosenOption(longest)).toBe("6 minutes");
});

it("tries a failed save again with the choice made behind it", async () => {
  const { api, held } = await openSettings(COLA);
  const longest = await setting("Longest break");
  api.hold(SETTINGS, "PATCH");
  chooseOption(longest, "4 minutes");
  chooseOption(await setting("Movie breaks"), "Before and after only");
  const release = () => api.release(SETTINGS, BUSY, "PATCH", 503);
  release();
  await waitFor(() => expect(saves(api)).toHaveLength(2));
  api.release(
    SETTINGS,
    breakSettings(Object.assign(held, saves(api)[1] as Partial<BreakSettings>)),
    "PATCH",
  );
  await waitFor(() => expect(api.readAfterLastWrite(SETTINGS)).toBe(true));
  expect(held).toMatchObject({
    longestBreakMinutes: 4,
    movieBreaks: "before_and_after_only",
  });
  expect(chosenOption(longest)).toBe("4 minutes");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("finishes a save whose window closed, and the choice waiting behind it", async () => {
  const { api, unmount } = await openSettings(COLA);
  const longest = await setting("Longest break");
  api.hold(SETTINGS, "PATCH");
  chooseOption(longest, "4 minutes");
  chooseOption(longest, "5 minutes");
  unmount();
  const [first] = api
    .requestsTo(SETTINGS)
    .filter(({ method }) => method === "PATCH");
  expect(first?.signal?.aborted).toBe(false);
  api.release(SETTINGS, breakSettings({ longestBreakMinutes: 4 }), "PATCH");
  await waitFor(() =>
    expect(saves(api)).toEqual([
      { longestBreakMinutes: 4 },
      { longestBreakMinutes: 5 },
    ]),
  );
});
