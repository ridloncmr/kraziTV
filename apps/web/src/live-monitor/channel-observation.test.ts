// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UNREACHABLE_SENTENCE } from "../http/api-client.js";
import {
  displayClockTime,
  displayTimeRange,
} from "../controls/formatting/display-time.js";
import {
  adminFixtures,
  betweenShowsNow,
  cartoonBroadcast,
  midBreakNow,
} from "../testing/admin-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
import { rememberTv } from "../channel-tuning/tv-memory.js";
import { ChannelObservation } from "./channel-observation.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const at = (time: string) => `2026-10-05T${time}:00.000Z`;

// Northwoods TV during planned off-air time before a movie reserved at 20:00.
function monitorApi() {
  const api = new BrowserApi();
  api.reply("/channels", adminFixtures.channels);
  api.reply("/channels/one/now", {
    evaluatedAt: at("19:50"),
    currentItem: {
      type: "off_air",
      startsAt: at("19:45"),
      endsAt: at("20:00"),
      resumeTime: "8:00 PM",
      offsetMs: 300_000,
    },
    program: null,
    nextProgram: {
      type: "program",
      title: "Reserved Movie",
      startsAt: at("20:00"),
      endsAt: at("21:30"),
    },
    broadcast: null,
  });
  api.reply("/channels/one/schedule", {
    scheduleRevision: 4,
    entries: [
      {
        id: "entry-1",
        title: "Episode Two",
        startsAt: at("19:22"),
        endsAt: at("19:45"),
      },
      {
        id: "entry-2",
        title: "Reserved Movie",
        startsAt: at("20:00"),
        endsAt: at("21:30"),
      },
    ],
    offAirIntervals: [
      { startsAt: at("19:45"), endsAt: at("20:00"), resumeTime: "8:00 PM" },
    ],
  });
  vi.stubGlobal("fetch", api.fetch);
  return api;
}

// Opens the monitor and chooses Northwoods TV.
async function openMonitor() {
  render(
    createElement(ChannelObservation, { visible: true, openProgram: () => {} }),
  );
  fireEvent.change(await screen.findByLabelText("Channel"), {
    target: { value: "one" },
  });
}

it("reports Off air with the resume time the server worded while the channel is off air", async () => {
  monitorApi();

  await openMonitor();

  expect(
    await screen.findByText("Off air — programming resumes at 8:00 PM"),
  ).toBeTruthy();
  expect(screen.getByText("Reserved Movie", { selector: "dd" })).toBeTruthy();
});

// Reads each line of On now and Broadcast by its label.
const lines = () =>
  Object.fromEntries(
    [...document.querySelectorAll("dt")].map((label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ]),
  );
const ALPHA_AIRTIME = displayTimeRange(
  "2026-10-05T14:50:00.000Z",
  "2026-10-05T15:10:00.000Z",
);

it("reports a show on the air with how far into it the channel is", async () => {
  monitorApi().reply("/channels/one/now", {
    ...adminFixtures.now,
    broadcast: cartoonBroadcast,
  });

  await openMonitor();

  await screen.findByText("Alpha");
  expect(lines()).toMatchObject({
    "On air": "Alpha",
    Position: "10:00",
    Airtime: ALPHA_AIRTIME,
    "Next program": "Zulu",
  });
  expect(lines()).not.toHaveProperty("Clip");
});

it.each([
  [
    "a break inside a show",
    midBreakNow,
    `Alpha — In a break, back at ${displayClockTime("2026-10-05T15:04:00.000Z")}`,
  ],
  ["a break between shows", betweenShowsNow, "In a break after Alpha"],
])(
  "keeps the show through %s, and names the clip beside its plan",
  async (_case, now, onAir) => {
    monitorApi().reply("/channels/one/now", {
      ...now,
      broadcast: cartoonBroadcast,
    });

    await openMonitor();

    await screen.findByText(onAir);
    expect(lines()).toMatchObject({
      "On air": onAir,
      Airtime: ALPHA_AIRTIME,
      "Next program": "Zulu",
      Clip: "Commercial: soda-spot-1987",
      Sending: expect.stringContaining("640x480") as string,
    });
    // How far into the clip the channel is would read as the show's position.
    expect(lines()).not.toHaveProperty("Position");
  },
);

it("names a clip with no file by its kind alone", async () => {
  monitorApi().reply("/channels/one/now", {
    ...midBreakNow,
    currentItem: {
      ...midBreakNow.currentItem,
      clipKind: "station_id",
      mediaItemId: null,
      title: "Clip",
    },
    broadcast: cartoonBroadcast,
  });

  await openMonitor();

  expect(await screen.findByText("Station ID")).toBeTruthy();
  expect(lines().Clip).toBe("Station ID");
});

it("says in plain words why nothing is on air, never the server's reason code", async () => {
  const api = monitorApi();
  api.reply("/channels/one/now", {
    evaluatedAt: at("19:50"),
    currentItem: null,
    program: null,
    nextProgram: null,
    reason: "schedule_gap",
    broadcast: null,
  });

  await openMonitor();

  expect(
    await screen.findByText(
      "Nothing is scheduled right now. Check that the channel's shows have media that can air (not missing, too short, or for breaks only), and its Lineup and Rules tabs.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/schedule.gap/)).toBeNull();
});

it("follows the broadcast as someone starts watching", async () => {
  const api = monitorApi();
  await openMonitor();
  expect(
    await screen.findByText(
      "Nothing is being sent; kraziTV encodes only while someone watches.",
    ),
  ).toBeTruthy();

  api.reply("/channels/one/now", {
    ...adminFixtures.now,
    broadcast: cartoonBroadcast,
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

  expect(
    await screen.findByText(
      "640x480, 15 fps, H.264 on the processor, Normal quality, Medium effort",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/Nothing is being sent/)).toBeNull();
});

it("opens My Channels from the empty state when there are no channels", async () => {
  const api = new BrowserApi();
  api.reply("/channels", []);
  vi.stubGlobal("fetch", api.fetch);
  const openProgram = vi.fn();
  render(createElement(ChannelObservation, { visible: true, openProgram }));

  fireEvent.click(
    await screen.findByRole("button", { name: "Open My Channels" }),
  );

  expect(openProgram).toHaveBeenCalledWith("channels");
  expect(screen.getByText(/No channels yet/).className).toBe("empty-state");
});

it("shows no channel list until the list arrives", async () => {
  const api = monitorApi();
  api.hold("/channels");
  render(
    createElement(ChannelObservation, { visible: true, openProgram: () => {} }),
  );

  expect(await screen.findByText("Working… Please wait.")).toBeTruthy();
  expect(screen.queryByLabelText("Channel")).toBeNull();
  expect(screen.queryByText(/Choose a channel/)).toBeNull();

  api.release("/channels", adminFixtures.channels);
  expect(await screen.findByLabelText("Channel")).toBeTruthy();
});

it("shows the problem and Refresh, with no channel list, when the channel list cannot be read", async () => {
  const api = monitorApi();
  api.handle("/channels", () => {
    throw new TypeError("Failed to fetch");
  });
  render(
    createElement(ChannelObservation, { visible: true, openProgram: () => {} }),
  );

  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    UNREACHABLE_SENTENCE,
  );
  expect(screen.queryByLabelText("Channel")).toBeNull();
  expect(screen.queryByText(/Choose a channel/)).toBeNull();

  api.reply("/channels", adminFixtures.channels);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

  expect(await screen.findByLabelText("Channel")).toBeTruthy();
  expect(
    await screen.findByText("Off air — programming resumes at 8:00 PM"),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("opens on the first enabled channel, then on the channel chosen when it last closed", async () => {
  const api = monitorApi();
  api.reply("/channels", [
    { id: "resting", number: "68", name: "Resting TV", enabled: false },
    ...adminFixtures.channels,
  ]);
  api.reply("/channels/two/now", adminFixtures.now);
  const open = () =>
    render(
      createElement(ChannelObservation, {
        visible: true,
        openProgram: () => {},
      }),
    );

  const first = open();
  expect(
    await screen.findByText("Off air — programming resumes at 8:00 PM"),
  ).toBeTruthy();
  expect(screen.queryByText("Choose a channel")).toBeNull();
  fireEvent.change(screen.getByLabelText("Channel"), {
    target: { value: "two" },
  });
  first.unmount();
  open();

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLSelectElement>("Channel").value).toBe(
      "two",
    ),
  );
  expect(await screen.findByText("Alpha")).toBeTruthy();
});

it("reopens on a remembered channel even when it is disabled, since the monitor shows a disabled channel's state", async () => {
  const api = monitorApi();
  api.reply("/channels", [
    { id: "resting", number: "68", name: "Resting TV", enabled: false },
    ...adminFixtures.channels,
  ]);
  api.reply("/channels/resting/now", adminFixtures.now);
  rememberTv({ monitorChannelId: "resting" });

  render(
    createElement(ChannelObservation, { visible: true, openProgram: () => {} }),
  );

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLSelectElement>("Channel").value).toBe(
      "resting",
    ),
  );
});
