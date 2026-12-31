// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import { openShortcut } from "../testing/auth-fixtures.js";
import {
  adminFixtures,
  collectionWith,
  favoritesAssignment,
} from "../testing/admin-fixtures.js";
import { breakScanStatus } from "../testing/break-scan-fixtures.js";
import { bucketCollection, serveBuckets } from "../testing/bucket-api.js";
import { severalRecommendations } from "../testing/collection-api.js";
import { DAY_MS, elapse } from "../testing/fake-time.js";
import { regainFocus } from "../testing/regain-focus.js";
import {
  idleRoot,
  lookingUpRoot,
  mediaRoot,
  scanStatus,
  waitingRoot,
} from "../testing/scan-fixtures.js";
import { SETTLED_LIBRARY, settleTray } from "../testing/tray-boot.js";
import {
  storedReminder,
  trayBalloon,
  trayIcon,
} from "../testing/tray-queries.js";

// Gregg's two reminders about finding breaks (breaks and branding spec 0001).

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const LOOKING = "Looking for breaks in your shows";
const UNCHECKED = /checked for breaks$/;
const ROOTS = "/media-roots";
const STATUS = "/break-scan";

/** Work that kraziTV started by itself and is still at. */
const STARTED = breakScanStatus({ hasStartedUnasked: true });

/** No show or movie is being checked or in line. */
const ONLY_CLIPS = {
  counts: { checking: 0, upNext: 0, checked: 1_204, failed: 3 },
};

/** A pause with shows left to check. */
const paused = (count = 340, channelNumber: string | null = "12") =>
  breakScanStatus({
    state: "paused",
    hasStartedUnasked: true,
    uncheckedShows: { count, channelNumber },
  });

/** Starts the desktop with nothing for an earlier reminder to say, unless given. */
const start = (
  breakScan: BreakScanStatus,
  server: Partial<Parameters<typeof settleTray>[0]> = {},
) =>
  settleTray({ ...SETTLED_LIBRARY, recommendations: [], breakScan, ...server });

/** Clicks one of the open balloon's buttons, and lets what follows settle. */
async function answer(title: string | RegExp, name: string) {
  fireEvent.click(within(trayBalloon(title)!).getByRole("button", { name }));
  await elapse(0);
}

it("tells of the first work kraziTV starts by itself once, and never again", async () => {
  await start(STARTED);
  const balloon = trayBalloon(LOOKING)!;
  within(balloon).getByText(
    "Your media is already scanned. Now kraziTV is finding places for commercials inside each show. It runs in the background, can take days for a large library, and keeps your processor busy.",
  );
  within(balloon).getByText(
    "Yes, you already scanned. That was the filing. This is the reading.",
  );

  await answer(LOOKING, "Open Break Finder");
  expect(screen.getByRole("region", { name: "Break Finder" })).toBeTruthy();
  expect(trayIcon(LOOKING)).toBeNull();

  cleanup();
  vi.setSystemTime(Date.now() + 30 * DAY_MS);
  await start(STARTED);
  expect(trayBalloon(LOOKING)).toBeNull();
  expect(trayIcon(LOOKING)).toBeNull();
});

it.each([
  ["only what the owner asked for runs", breakScanStatus()],
  ["FFmpeg can't be started", { ...STARTED, cannotUseFfmpeg: true }],
  ["the work is done", { ...STARTED, state: "caught_up" as const }],
  // Shows were checked earlier, and only clips are left since.
  [
    "only clips are measured",
    { ...STARTED, ...ONLY_CLIPS, state: "measuring_loudness" as const },
  ],
  [
    "only clips wait for a media scan",
    { ...STARTED, ...ONLY_CLIPS, state: "waiting_for_media_scan" as const },
  ],
  [
    "nothing is to be checked",
    { ...STARTED, state: "nothing_to_check" as const },
  ],
])("says nothing while %s, and can still tell later", async (_, status) => {
  const api = await start(status);
  expect(trayBalloon(LOOKING)).toBeNull();
  expect(trayIcon(LOOKING)).toBeNull();

  api.reply(STATUS, STARTED);
  await elapse(15 * 60_000);
  await elapse(0);
  expect(trayBalloon(LOOKING)).toBeTruthy();
});

it.each([
  [
    340,
    "12",
    "340 shows haven't been checked for breaks",
    "You paused this, not your media scan. Until it finishes, channel 12 may play commercials only between shows.",
  ],
  [
    1,
    "69.1",
    "1 show hasn't been checked for breaks",
    "You paused this, not your media scan. Until it finishes, channel 69.1 may play commercials only between shows.",
  ],
  [
    12_455,
    null,
    "12,455 shows haven't been checked for breaks",
    "You paused this, not your media scan. Until it finishes, some channels may play commercials only between shows.",
  ],
])(
  "words a pause with %s shows left on channel %s",
  async (count, channelNumber, title, sentence) => {
    await start(paused(count, channelNumber));

    const balloon = trayBalloon(title)!;
    within(balloon).getByText(sentence);
    within(balloon).getByText(
      "I stopped when you said stop. The pile did not.",
    );
    within(balloon).getByRole("button", { name: "Resume" });
    within(balloon).getByRole("button", { name: "Remind me later" });
    within(balloon).getByRole("button", { name: "Don't remind me" });
  },
);

it.each([
  [
    "it runs",
    { ...paused(), state: "running" as const, hasStartedUnasked: false },
  ],
  [
    "it waits for a media scan",
    {
      ...paused(),
      state: "waiting_for_media_scan" as const,
      hasStartedUnasked: false,
    },
  ],
  ["no show is left", paused(0)],
])("says nothing of unchecked shows while %s", async (_, status) => {
  await start(status);
  expect(trayIcon(UNCHECKED)).toBeNull();
  expect(trayBalloon(UNCHECKED)).toBeNull();
});

it("keeps the news open once the work has ended, until the owner closes it", async () => {
  const api = await start(STARTED);
  expect(trayBalloon(LOOKING)).toBeTruthy();

  api.reply(STATUS, { ...STARTED, state: "caught_up" });
  await elapse(15 * 60_000);
  await elapse(0);
  expect(trayBalloon(LOOKING)).toBeTruthy();

  await answer(LOOKING, "Close");
  expect(trayBalloon(LOOKING)).toBeNull();
  expect(trayIcon(LOOKING)).toBeNull();
});

it("resumes from the balloon, and the icon goes", async () => {
  const api = await start(paused());
  api.handle(
    "/break-scan/resume",
    () => {
      api.reply(STATUS, breakScanStatus());
      return api.response(null, 204);
    },
    "POST",
  );

  await answer(UNCHECKED, "Resume");
  await elapse(0);

  expect(api.requestsTo("/break-scan/resume")).toHaveLength(1);
  expect(trayIcon(UNCHECKED)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the icon when Resume is refused, so the owner can try again", async () => {
  const api = await start(paused());
  api.reply(
    "/break-scan/resume",
    { error: { code: "shutting_down", message: "Busy" } },
    "POST",
    409,
  );

  await answer(UNCHECKED, "Resume");

  expect(trayBalloon(UNCHECKED)).toBeNull();
  expect(trayIcon(UNCHECKED)).toBeTruthy();
});

/** Opens Break Finder, and returns how to press its Pause and Resume. */
async function openFinder(api: Awaited<ReturnType<typeof start>>) {
  api.reply("/break-scan/files", { items: [], total: 0 });
  const finder = openShortcut("Break Finder");
  await elapse(0);
  /** Presses the window's button, which the server saves and then reports. */
  return async (name: "Pause" | "Resume", status: BreakScanStatus) => {
    api.handle(
      `/break-scan/${name.toLowerCase()}`,
      () => {
        api.reply(STATUS, status);
        return api.response(null, 204);
      },
      "POST",
    );
    fireEvent.click(within(finder).getByRole("button", { name }));
    await elapse(0);
    await elapse(0);
  };
}

it("follows a pause and a resume in Break Finder at once", async () => {
  const running = breakScanStatus();
  const press = await openFinder(await start(running));

  await press("Pause", paused());
  expect(trayBalloon(UNCHECKED)).toBeTruthy();

  await press("Resume", running);
  expect(trayBalloon(UNCHECKED)).toBeNull();
  expect(trayIcon(UNCHECKED)).toBeNull();
});

it("closes the open news when the owner pauses, and tells of the pause", async () => {
  const press = await openFinder(await start(STARTED));
  expect(trayBalloon(LOOKING)).toBeTruthy();

  await press("Pause", paused());
  expect(trayBalloon(LOOKING)).toBeNull();
  expect(trayBalloon(UNCHECKED)).toBeTruthy();
});

it("does not bring the news back when the owner resumes after pausing it away", async () => {
  const press = await openFinder(await start(STARTED));
  await press("Pause", paused());

  await press("Resume", STARTED);
  expect(trayBalloon(UNCHECKED)).toBeNull();
  expect(trayIcon(UNCHECKED)).toBeNull();
  expect(trayBalloon(LOOKING)).toBeNull();
  expect(trayIcon(LOOKING)).toBeNull();
});

const LATEST = [
  ["the first", LOOKING, STARTED],
  ["the pause", UNCHECKED, paused()],
] as const;

const EARLIER = [
  { earlier: "TMDB isn't set up", server: { configured: false } },
  {
    earlier: "1 file hasn't been looked up on TMDB",
    server: { roots: [idleRoot("a", 1)] },
  },
  {
    earlier: "kraziTV found 1 show",
    server: { recommendations: severalRecommendations("series", 1) },
  },
  {
    earlier: "12 new files found",
    server: { roots: [waitingRoot("a", 12)] },
  },
];

it.each(
  LATEST.flatMap(([which, title, status]) =>
    EARLIER.map((earlier) => ({ which, title, status, ...earlier })),
  ),
)(
  "has $which come after $earlier, then open by itself",
  async ({ title, status, earlier, server }) => {
    await start(status, server);
    expect(trayBalloon(earlier)).toBeTruthy();
    expect(trayIcon(title)).toBeNull();

    await answer(earlier, "Remind me later");
    expect(trayBalloon(title)).toBeTruthy();
  },
);

it.each(LATEST)(
  "never opens %s ahead of an earlier reminder still being read",
  async (_, title, status) => {
    const api = await start(status, {
      roots: [lookingUpRoot("a", 1, 7)],
      recommendations: severalRecommendations("series", 2),
    });
    expect(trayBalloon(title)).toBeNull();

    api.reply(ROOTS, [idleRoot("a")]);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon("kraziTV found 2 shows")).toBeTruthy();

    await answer("kraziTV found 2 shows", "Don't remind me");
    expect(trayBalloon(title)).toBeTruthy();
  },
);

it.each([
  ["the first", LOOKING, breakScanStatus(), STARTED],
  ["the pause", UNCHECKED, paused(0), paused(12)],
])(
  "opens %s as soon as the media scan that led to it ends",
  async (_, title, before, after) => {
    const scan = scanStatus({ id: "job-a", rootId: "a" });
    const api = await start(before, {
      roots: [mediaRoot({ ...idleRoot("a"), scan })],
    });

    api.reply(STATUS, after);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon(title)).toBeNull();

    api.reply(ROOTS, [idleRoot("a")]);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon(title)).toBeTruthy();
  },
);

it("leaves the icon to running lookups until the first can be told", async () => {
  await start(STARTED, { roots: [lookingUpRoot("a", 1, 7)] });
  expect(trayIcon("Looking up files on TMDB: 1 of 7")).toBeTruthy();
  expect(storedReminder("krazitv.lookingForBreaksReminder")).toBeNull();
});

it.each(LATEST)(
  "keeps %s open when Scan new files, answered before it, starts a scan",
  async (_, title, status) => {
    const root = waitingRoot("a", 12);
    const api = await start(status, { roots: [root] });
    const scan = scanStatus({ rootId: "a", kind: "new_files" });
    api.handle(
      "/media-roots/a/scan",
      () => {
        api.reply(ROOTS, [mediaRoot({ ...root, scan })]);
        return api.response(scan, 202);
      },
      "POST",
    );

    await answer("12 new files found", "Scan new files");
    await elapse(0);
    expect(trayBalloon(title)).toBeTruthy();

    api.reply(ROOTS, [idleRoot("a")]);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon(title)).toBeTruthy();
  },
);

it.each(LATEST)(
  "holds back %s while Look them up is starting and running, then opens it",
  async (_, title, status) => {
    const lookups = "/metadata/lookup-retries";
    const api = await start(status, { roots: [idleRoot("a", 7)] });
    api.hold(lookups, "POST");
    await answer("7 files haven't been looked up on TMDB", "Look them up");
    regainFocus();
    await elapse(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    api.reply(ROOTS, [lookingUpRoot("a", 0, 7)]);
    api.release(lookups, { lookupCount: 7, busyRootCount: 0 }, "POST", 202);
    await elapse(0);
    await elapse(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    api.reply(ROOTS, [idleRoot("a")]);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon(title)).toBeTruthy();
  },
);

/** Shows of a channel with commercials that kraziTV has yet to start on. */
const yetToStart = (
  state:
    "running" | "measuring_loudness" | "waiting_for_media_scan" = "running",
) =>
  breakScanStatus({
    state,
    uncheckedShows: { count: 3, channelNumber: "69" },
  });

/** Opens the first channel's Breaks tab over buckets that hold only `ads`. */
async function openCommercials(
  api: Awaited<ReturnType<typeof start>>,
  ads: Parameters<typeof serveBuckets>[2] = [],
) {
  const [channel] = adminFixtures.channels;
  api.reply("/channels", [channel]);
  api.reply(`/channels/${channel.id}`, channel);
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  api.reply("/media-collections", [
    collectionWith("retro", "90s ads", { clipTypes: ["commercial"] }),
  ]);
  serveBuckets(api, { commercial: [...ads] }, [
    bucketCollection("retro", "90s ads"),
  ]);
  const channels = openShortcut("My Channels");
  await elapse(0);
  fireEvent.doubleClick(
    within(channels).getByRole("button", { name: channel.name }),
  );
  await elapse(0);
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));
  await elapse(0);
  return within(screen.getByRole("group", { name: "Commercials" }));
}

it("tells of the work a channel's first commercials start, though it starts later than they are saved", async () => {
  const api = await start(
    breakScanStatus({ state: "nothing_to_check", totalCount: 0 }),
  );
  const commercials = await openCommercials(api);
  fireEvent.click(commercials.getByRole("button", { name: "Add…" }));
  await elapse(0);
  fireEvent.click(screen.getByRole("checkbox", { name: /90s ads/ }));

  // As the real service answers while files the owner asked for go first.
  api.reply(STATUS, yetToStart());
  fireEvent.click(screen.getByRole("button", { name: "Add (1)" }));
  await elapse(0);
  await elapse(0);
  commercials.getByText(/kraziTV will look for places to put these/);
  expect(trayBalloon(LOOKING)).toBeNull();

  api.reply(STATUS, STARTED);
  await elapse(3_000);
  await elapse(0);
  expect(trayBalloon(LOOKING)).toBeTruthy();
});

it("follows a change to the commercials while paused", async () => {
  const api = await start(paused(3, "69"));
  expect(trayBalloon(UNCHECKED)).toBeTruthy();
  const commercials = await openCommercials(api, [
    bucketCollection("retro", "90s ads"),
  ]);

  api.reply(STATUS, paused(0, null));
  fireEvent.click(
    commercials.getByRole("button", {
      name: "Actions for 90s ads in Commercials",
    }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
  await elapse(0);
  await elapse(0);
  expect(trayBalloon(UNCHECKED)).toBeNull();
  expect(trayIcon(UNCHECKED)).toBeNull();
});

it.each(["running", "measuring_loudness", "waiting_for_media_scan"] as const)(
  "reads on while work is still to start and %s, and rests once it has",
  async (state) => {
    const api = await start(yetToStart(state));
    const reads = () => api.requestsTo(STATUS).length;
    const before = reads();
    // Each read is timed from the answer to the last.
    for (let read = 1; read <= 3; read += 1) {
      await elapse(3_000);
      await elapse(0);
      expect(reads()).toBe(before + read);
    }

    api.reply(STATUS, STARTED);
    await elapse(3_000);
    await elapse(0);
    expect(trayBalloon(LOOKING)).toBeTruthy();
    const after = reads();
    await elapse(60_000);
    expect(reads()).toBe(after);
  },
);

it.each([
  ["only what the owner asked for runs", breakScanStatus()],
  ["the work is paused", { ...paused(), hasStartedUnasked: false }],
  [
    "every show left waits for a retry",
    { ...yetToStart(), state: "caught_up" as const },
  ],
  [
    "clips are measured and every show left waits for a retry",
    { ...yetToStart("measuring_loudness"), ...ONLY_CLIPS },
  ],
])("does not read on while %s", async (_, status) => {
  const api = await start(status);
  const before = api.requestsTo(STATUS).length;
  await elapse(60_000);
  expect(api.requestsTo(STATUS)).toHaveLength(before);
});
