// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { displayClockTime } from "../../../controls/formatting/display-time.js";
import {
  channelUnschedulable,
  favoritesAssignment,
} from "../../../testing/admin-fixtures.js";
import { breakSettings } from "../../../testing/break-settings-api.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { chooseOption } from "../../../testing/choose-option.js";
import {
  minutesAfter,
  previewProgram,
  programmingPreview,
  serveProgrammingPreview,
} from "../../../testing/programming-preview-api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PREVIEW = "/channels/one/programming-preview";
const SETTINGS = "/channels/one/break-settings";
const EIGHT = "2026-10-14T20:00:00.000Z";
const at = (minutes: number) => minutesAfter(EIGHT, minutes);
const clock = (minutes: number) => displayClockTime(at(minutes));

const ADS = {
  commercial: [
    bucketCollection("retro", "90s ads", { itemCount: 60, clipCount: 60 }),
  ],
};
// An episode with two breaks inside it and one after, lined up with the clock.
const PILOT = previewProgram("Pilot", EIGHT, 22, [
  [7, 2.5],
  [15, 2.5],
  [null, 3],
]);
const REPEATS = /would air/;

// Opens the Breaks tab over `filled`, with `turns` as the channel's preview.
async function openBreaks(
  filled: Parameters<typeof serveBuckets>[1],
  setup: (api: BrowserApi) => void,
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  const held = serveBuckets(api, filled);
  setup(api);
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "Breaks");
  await screen.findByRole("group", { name: "Infomercials" });
  return { api, held };
}

const section = () => screen.queryByRole("group", { name: "Next few hours" });
const list = () => screen.findByRole("list", { name: "Next few hours" });

// Each line of the list with the lines under it.
const lines = (shown: HTMLElement) =>
  [...shown.children].map((row) => [
    [...row.childNodes]
      .filter((node) => node.nodeName !== "UL")
      .map((node) => node.textContent)
      .join("")
      .trim(),
    ...[...row.querySelectorAll("li")].map((line) => line.textContent),
  ]);

it("lists each show with its breaks, and marks a start on the half hour", async () => {
  await openBreaks(ADS, (api) =>
    serveProgrammingPreview(
      api,
      [PILOT, previewProgram("Second", at(30), 22)],
      [previewProgram("Late", at(52), 20, [[null, 2]])],
    ),
  );

  expect(lines(await list())).toEqual([
    [
      `${clock(0)} · Pilot On the half hour`,
      `Break at ${clock(7)}, 2:30 long`,
      // Half a minute past, after the first break's two and a half minutes.
      `Break at ${clock(17)}, 2:30 long`,
      `After the show at ${clock(27)}, 3:00 long`,
    ],
    [`${clock(30)} · Second On the half hour`, "No breaks"],
    [`${clock(52)} · Late`, `After the show at ${clock(72)}, 2:00 long`],
  ]);
});

it("reads a start on the half hour as that half hour, and any other to the minute My Channels gives it", async () => {
  const onTime = (title: string, minutes: number) => ({
    ...previewProgram(title, at(minutes), 22),
    startsOnHalfHour: true,
  });
  await openBreaks(ADS, (api) =>
    serveProgrammingPreview(api, [
      // As far from the half hour as one on time can start, on either side.
      onTime("Early", -0.5),
      onTime("Late", 30.5),
      previewProgram("Between", at(71.7), 22),
    ]),
  );

  const titles = lines(await list()).map(([first]) => first);
  expect(titles).toContain(`${clock(0)} · Early On the half hour`);
  expect(titles).toContain(`${clock(30)} · Late On the half hour`);
  expect(titles).toContain(`${clock(71)} · Between`);
});

it("lists only the next few hours, and says where a Special leaves time out", async () => {
  await openBreaks(ADS, (api) =>
    serveProgrammingPreview(
      api,
      [PILOT],
      [
        previewProgram("After it", at(150), 100),
        previewProgram("Out of reach", at(250), 22),
      ],
    ),
  );

  expect(lines(await list()).map(([first]) => first)).toEqual([
    `${clock(0)} · Pilot On the half hour`,
    `${clock(30)} · A Special, or off the air. No breaks.`,
    `${clock(150)} · After it On the half hour`,
  ]);
});

it("says so when a Special comes first, or runs on past the few hours", async () => {
  await openBreaks(ADS, (api) =>
    api.reply(PREVIEW, {
      ...programmingPreview([PILOT], [previewProgram("Tomorrow", at(300), 22)]),
      startsAt: at(-120),
    }),
  );

  expect(lines(await list()).map(([first]) => first)).toEqual([
    `${clock(-120)} · A Special, or off the air. No breaks.`,
    `${clock(0)} · Pilot On the half hour`,
    `${clock(30)} · A Special, or off the air. No breaks.`,
  ]);
});

it("gives no estimate from a list of ads that could not be read again", async () => {
  const { api } = await openBreaks(
    { commercial: [...ADS.commercial, bucketFile("cola", "Cola")] },
    (api) => serveProgrammingPreview(api, [PILOT]),
  );
  await screen.findByText(REPEATS);
  api.reply(
    "/channels/one/buckets",
    { error: { code: "broken", message: "No" } },
    "GET",
    500,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Cola in Commercials" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));

  await screen.findByText("No");
  await waitFor(async () =>
    expect((await list()).getAttribute("aria-busy")).toBe("false"),
  );
  expect(screen.queryByText(REPEATS)).toBeNull();
});

it.each([
  ["nothing", {}],
  ["only infomercials", { infomercial: [bucketFile("knives", "Knives")] }],
  [
    "only files that can't air",
    { promo: [bucketFile("gone", "Gone", { clipCount: 0 })] },
  ],
])(
  "promises no breaks and asks for no preview on a channel with %s in its buckets",
  async (_, filled) => {
    const { api } = await openBreaks(filled, (api) =>
      serveProgrammingPreview(api, [PILOT]),
    );
    expect(section()).toBeNull();
    expect(screen.queryByText(REPEATS)).toBeNull();
    expect(api.requestsTo(PREVIEW)).toEqual([]);
  },
);

it("says how often each ad would air, beside how many there are", async () => {
  // 5 minutes of ads in the hour, over 30 minutes of them.
  await openBreaks(ADS, (api) =>
    serveProgrammingPreview(api, [previewProgram("A", EIGHT, 55, [[null, 5]])]),
  );
  expect((await screen.findByText(REPEATS)).textContent).toBe(
    "About 60 different ads, 30:00 total. Each would air about 4 times a day.",
  );
});

it("gives no estimate while Commercials is empty", async () => {
  await openBreaks({ filler: [bucketFile("gag", "Gag reel")] }, (api) =>
    serveProgrammingPreview(api, [PILOT]),
  );
  await list();
  expect(screen.queryByText(REPEATS)).toBeNull();
});

it("reads the preview again once a setting is saved, and takes back the estimate until then", async () => {
  const { api } = await openBreaks(ADS, (api) =>
    serveProgrammingPreview(api, [PILOT]),
  );
  await screen.findByText(REPEATS);
  api.hold(SETTINGS, "PATCH");
  chooseOption(
    await screen.findByRole("combobox", { name: "Longest break" }),
    "5 minutes",
  );

  const shown = await list();
  await waitFor(() => expect(shown.getAttribute("aria-busy")).toBe("true"));
  expect(screen.queryByText(REPEATS)).toBeNull();
  expect(api.requestsTo(PREVIEW)).toHaveLength(1);

  serveProgrammingPreview(api, [previewProgram("Pilot", EIGHT, 22)]);
  api.release(SETTINGS, breakSettings({ longestBreakMinutes: 5 }), "PATCH");
  await screen.findByText("No breaks");
  expect(api.requestsTo(PREVIEW)).toHaveLength(2);
  expect((await list()).getAttribute("aria-busy")).toBe("false");
});

it("never shows what a read begun before a save answers after it", async () => {
  const { api } = await openBreaks(ADS, (api) => api.hold(PREVIEW));
  await waitFor(() => expect(api.requestsTo(PREVIEW)).toHaveLength(1));
  serveProgrammingPreview(api, [previewProgram("Finale", EIGHT, 22)]);
  chooseOption(
    await screen.findByRole("combobox", { name: "Longest break" }),
    "5 minutes",
  );
  await screen.findByText(/Finale/);

  await act(async () => {
    api.release(PREVIEW, programmingPreview([PILOT]));
    await Promise.resolve();
  });

  expect(api.requestsTo(PREVIEW)).toHaveLength(2);
  expect(screen.getByText(/Finale/)).toBeTruthy();
  expect(screen.queryByText(/Pilot/)).toBeNull();
});

it("reads the preview again after a bucket changes, and shows none once every bucket is empty", async () => {
  const { api } = await openBreaks(
    { commercial: [bucketFile("cola", "Cola"), bucketFile("soap", "Soap")] },
    (api) => serveProgrammingPreview(api, [PILOT]),
  );
  await list();
  const remove = async (name: string) => {
    fireEvent.click(
      await screen.findByRole("button", {
        name: `Actions for ${name} in Commercials`,
      }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText(name)).toBeNull());
  };

  await remove("Cola");
  await waitFor(() => expect(api.readAfterLastWrite(PREVIEW)).toBe(true));
  await remove("Soap");
  expect(section()).toBeNull();
});

it("says what a channel with buckets but no shows needs, as advice and not as a failure", async () => {
  await openBreaks(ADS, (api) =>
    api.reply(
      PREVIEW,
      channelUnschedulable("no_programming_assignment"),
      "GET",
      409,
    ),
  );
  await within(
    await screen.findByRole("group", { name: "Next few hours" }),
  ).findByText("This channel has no shows yet. Add shows on the Lineup tab.");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("drops the old list when the preview cannot be read again", async () => {
  const { api } = await openBreaks(ADS, (api) =>
    serveProgrammingPreview(api, [PILOT]),
  );
  await list();
  api.reply(PREVIEW, { error: { code: "broken", message: "No" } }, "GET", 500);
  chooseOption(
    await screen.findByRole("combobox", { name: "Longest break" }),
    "5 minutes",
  );
  await screen.findByRole("alert");
  expect(screen.queryByRole("list", { name: "Next few hours" })).toBeNull();
  expect(screen.queryByText(REPEATS)).toBeNull();
});
