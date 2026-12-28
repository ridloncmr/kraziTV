// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaRoot } from "../http/contracts/media.js";
import { openShortcut, renderDesktopShell } from "../testing/auth-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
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
import { settleTray } from "../testing/tray-boot.js";
import {
  storedReminder,
  storeReminder,
  trayBalloon,
  trayIcon,
} from "../testing/tray-queries.js";

// Gregg's reminder that the daily look found files (spec 0013 of the MVP).

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const STORAGE_KEY = "krazitv.newFilesReminder";
const ROOTS = "/media-roots";
const RECOMMENDATIONS = "/media-collections/recommendations";
const FOUND = /files? found$/;
const QUARTER_HOUR_MS = 15 * 60 * 1_000;

/** Starts the desktop on `roots`, with nothing for an earlier reminder to say. */
const start = (roots: readonly MediaRoot[]) =>
  settleTray({ configured: true, roots, recommendations: [] });

/** Boots like `start` and returns the API, so a test can change what it says. */
async function startWithApi(roots: readonly MediaRoot[]) {
  vi.useFakeTimers();
  const api = new BrowserApi();
  api.reply("/health", { status: "ok" });
  api.reply("/metadata/tmdb-key", { configured: true });
  api.reply(RECOMMENDATIONS, []);
  api.reply(ROOTS, roots);
  renderDesktopShell(api);
  await elapse(0);
  return api;
}

/** A root whose completed scan cleared what waited on it. */
const scannedRoot = (name: string) => ({
  ...waitingRoot(name, 0),
  scan: scanStatus({ rootId: name, kind: "new_files", phase: "completed" }),
});

it.each([
  [
    [waitingRoot("TV Shows", 12)],
    "12 new files found",
    "They were added to TV Shows since your last scan. kraziTV will read only these.",
  ],
  [
    [waitingRoot("TV Shows", 1)],
    "1 new file found",
    "It was added to TV Shows since your last scan. kraziTV will read only this one.",
  ],
  [
    [waitingRoot("TV Shows", 700), waitingRoot("Movies", 534)],
    "1,234 new files found",
    "They were added to TV Shows and Movies since your last scan. kraziTV will read only these.",
  ],
  [
    [waitingRoot("TV Shows", 1), waitingRoot("Movies", 1), waitingRoot("K", 1)],
    "3 new files found",
    "They were added to 3 folders since your last scan. kraziTV will read only these.",
  ],
  [
    [waitingRoot("TV Shows", 10, 2), waitingRoot("Movies", 0)],
    "12 new or changed files found",
    "They were added to or changed in TV Shows since your last scan. kraziTV will read only these.",
  ],
  [
    [waitingRoot("TV Shows", 0, 1)],
    "1 new or changed file found",
    "It was added to or changed in TV Shows since your last scan. kraziTV will read only this one.",
  ],
  [
    [waitingRoot("a/TV", 1), waitingRoot("b/TV", 1)],
    "2 new files found",
    "They were added to 2 folders since your last scan. kraziTV will read only these.",
  ],
  [
    [{ ...waitingRoot("drive", 2), path: "D:\\" }],
    "2 new files found",
    "They were added to D:\\ since your last scan. kraziTV will read only these.",
  ],
])("words what waits and where: %#", async (roots, title, sentence) => {
  await start(roots);

  const balloon = trayBalloon(title)!;
  within(balloon).getByText(sentence);
  within(balloon).getByText("More paperwork. It was only a matter of time.");
  within(balloon).getByRole("button", { name: "Scan new files" });
  // Its answers are the usual ones; waiting for a number is Collections ready's.
  expect(within(balloon).queryByRole("spinbutton")).toBeNull();
});

it.each([
  ["nothing waits", [waitingRoot("a", 0)]],
  ["no look has answered", [mediaRoot()]],
  ["the root is disabled", [{ ...waitingRoot("a", 12), enabled: false }]],
  [
    "a scan runs on another root",
    [
      waitingRoot("a", 12),
      mediaRoot({ id: "b", scan: scanStatus({ phase: "probing" }) }),
    ],
  ],
  [
    "a lookup runs on another root",
    [waitingRoot("a", 12), lookingUpRoot("b", 1, 2)],
  ],
])("stays away while %s", async (_, roots) => {
  await start(roots);

  expect(trayIcon(FOUND)).toBeNull();
  expect(trayBalloon(FOUND)).toBeNull();
});

it("waits for the reminders before it, so one of them never spends its automatic open", async () => {
  vi.useFakeTimers();
  const api = new BrowserApi();
  api.reply("/health", { status: "ok" });
  api.hold("/metadata/tmdb-key");
  api.hold(RECOMMENDATIONS);
  api.reply(ROOTS, [waitingRoot("a", 12)]);
  renderDesktopShell(api);
  await elapse(0);
  expect(trayBalloon(FOUND)).toBeNull();
  api.release("/metadata/tmdb-key", { configured: true });
  await elapse(0);
  expect(trayBalloon(FOUND)).toBeNull();

  api.release(RECOMMENDATIONS, severalRecommendations("series", 2));
  await elapse(0);
  expect(trayBalloon("kraziTV found 2 shows")).toBeTruthy();

  // Once those are decided, it still has its own.
  api.reply(RECOMMENDATIONS, []);
  regainFocus();
  await elapse(0);
  expect(trayBalloon("12 new files found")).toBeTruthy();
});

it("still opens when an earlier reminder's read fails", async () => {
  await settleTray({ configured: true, roots: [waitingRoot("a", 12)] });

  expect(trayBalloon("12 new files found")).toBeTruthy();
});

/** Clicks one of the open balloon's answers, and lets what follows settle. */
async function answer(title: string, name: string) {
  fireEvent.click(within(trayBalloon(title)!).getByRole("button", { name }));
  await elapse(0);
}

const ANSWERS = ["Remind me later", "Don't remind me"];

/** What an earlier reminder says while files wait, by the server it needs. */
const EARLIER = [
  { title: "TMDB isn't set up", configured: false, recommendations: [] },
  {
    title: "kraziTV found 1 show",
    configured: true,
    recommendations: severalRecommendations("series", 1),
  },
];

it.each(
  EARLIER.flatMap((earlier) => ANSWERS.map((name) => ({ ...earlier, name }))),
)(
  "comes after $title until it is answered $name, then opens, now or at the next start",
  async ({ title, name, ...server }) => {
    const waiting = { ...server, roots: [waitingRoot("a", 12)] };
    await settleTray(waiting);
    expect(trayBalloon(title)).toBeTruthy();
    expect(trayIcon(FOUND)).toBeNull();

    await answer(title, name);
    expect(trayBalloon("12 new files found")).toBeTruthy();
    expect(trayIcon(title)).toBeNull();

    // Unanswered, it still leads after a reload.
    cleanup();
    await settleTray(waiting);
    expect(trayBalloon("12 new files found")).toBeTruthy();

    // With both answered, the icon goes back to the first in the list.
    await answer("12 new files found", name);
    expect(trayIcon(title)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it.each([
  ["starts", { lookupCount: 7, busyRootCount: 0 }, 202],
  ["is refused", { error: { code: "shutting_down", message: "Busy" } }, 409],
])(
  "holds its automatic open while Look them up is out, then opens after the lookup %s",
  async (_, reply, status) => {
    const root = {
      ...waitingRoot("a", 12),
      matchCounts: idleRoot("a", 7).matchCounts,
    };
    const lookups = "/metadata/lookup-retries";
    const api = await startWithApi([root]);
    api.hold(lookups, "POST");
    await answer("7 files haven't been looked up on TMDB", "Look them up");
    expect(screen.queryByRole("dialog")).toBeNull();

    // A read made before the answer knows nothing of the jobs to come.
    regainFocus();
    await elapse(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    api.hold(ROOTS);
    api.release(lookups, reply, "POST", status);
    await elapse(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    if (status === 202) {
      const running = {
        ...lookingUpRoot("a", 0, 7),
        newFiles: root.newFiles,
      };
      api.release(ROOTS, [running]);
      api.reply(ROOTS, [root]);
      await elapse(0);
      expect(trayIcon("Looking up files on TMDB: 0 of 7")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      await elapse(3_000);
    } else api.release(ROOTS, [root]);
    await elapse(0);
    expect(trayBalloon("12 new files found")).toBeTruthy();
  },
);

it.each([
  ["as many", 12, 0, false],
  ["more", 15, 0, true],
  ["more, but within the 7 days", 15, Number.MAX_SAFE_INTEGER, false],
])(
  "answered at 12, with %s waiting, opens by itself only for files not found then",
  async (_, count, remindAfter, opens) => {
    storeReminder(STORAGE_KEY, { remindAfter, answeredCount: { a: 12 } });
    await start([waitingRoot("a", count)]);

    // The icon shows either way, so the owner can still open it.
    expect(trayIcon(FOUND)).toBeTruthy();
    expect(trayBalloon(FOUND) !== null).toBe(opens);
  },
);

it("counts files found after a scan cleared the earlier ones as new", async () => {
  const api = await startWithApi([waitingRoot("a", 12)]);
  fireEvent.click(
    within(trayBalloon(FOUND)!).getByRole("button", {
      name: "Remind me later",
    }),
  );
  const stored = storedReminder(STORAGE_KEY) as { remindAfter: number };
  expect(stored).toEqual({
    remindAfter: Date.now() + 7 * DAY_MS,
    answeredCount: { a: 12 },
  });

  api.reply(ROOTS, [scannedRoot("a")]);
  regainFocus();
  await elapse(0);
  expect(storedReminder(STORAGE_KEY)).toEqual({
    ...stored,
    answeredCount: { a: 0 },
  });

  cleanup();
  vi.setSystemTime(Date.now() + 7 * DAY_MS);
  api.reply(ROOTS, [waitingRoot("a", 3)]);
  renderDesktopShell(api);
  await elapse(0);
  expect(trayBalloon("3 new files found")).toBeTruthy();
});

it("keeps the answered count while a restarted server has not looked yet", async () => {
  const answered = { remindAfter: 0, answeredCount: { a: 12 } };
  storeReminder(STORAGE_KEY, answered);
  const api = await startWithApi([
    { ...waitingRoot("a", 0), newFiles: null, scan: null },
  ]);
  expect(storedReminder(STORAGE_KEY)).toEqual(answered);

  api.reply(ROOTS, [waitingRoot("a", 12)]);
  await elapse(QUARTER_HOUR_MS);
  await elapse(0);
  expect(trayIcon("12 new files found")).toBeTruthy();
  expect(trayBalloon(FOUND)).toBeNull();
});

/** Reads `roots` as the shell does when the page is shown again. */
async function shellReads(api: BrowserApi, roots: readonly MediaRoot[]) {
  api.reply(ROOTS, roots);
  regainFocus();
  await elapse(0);
}

/** Starts the desktop again once the 7 days after an answer are over. */
async function startAfterSnooze(api: BrowserApi) {
  cleanup();
  vi.setSystemTime(Date.now() + 7 * DAY_MS);
  renderDesktopShell(api);
  await elapse(0);
}

/** A root nobody has answered for since the look was turned off. */
const unanswered = (root: MediaRoot) => ({ ...root, newFiles: null });

it("brings back no answered file when the look is turned off and on, root by root", async () => {
  // Scanned once since the server started, which says nothing of what waits now.
  const scan = scanStatus({ rootId: "a", kind: "scan", phase: "completed" });
  const a = { ...waitingRoot("a", 12), scan };
  const b = waitingRoot("b", 7);
  const api = await startWithApi([a, b]);
  await answer("19 new files found", "Remind me later");

  await shellReads(api, [unanswered(a), unanswered(b)]);
  // The look answers for one root before the next.
  await shellReads(api, [a, unanswered(b)]);
  await shellReads(api, [a, b]);
  await startAfterSnooze(api);
  expect(trayIcon("19 new files found")).toBeTruthy();
  expect(trayBalloon(FOUND)).toBeNull();

  // One more on either root is still news.
  await shellReads(api, [a, waitingRoot("b", 8)]);
  await startAfterSnooze(api);
  expect(trayBalloon("20 new files found")).toBeTruthy();
});

it("keeps what was answered for a root whose drive is silent when another is answered", async () => {
  const b = waitingRoot("b", 7);
  const api = await startWithApi([waitingRoot("a", 12), b]);
  await answer("19 new files found", "Remind me later");
  api.reply(ROOTS, [waitingRoot("a", 13), unanswered(b)]);
  await startAfterSnooze(api);
  await answer("13 new files found", "Remind me later");

  api.reply(ROOTS, [waitingRoot("a", 13), b]);
  await startAfterSnooze(api);
  expect(trayIcon("20 new files found")).toBeTruthy();
  expect(trayBalloon(FOUND)).toBeNull();
});

it("stays closed after Don't remind me, while Media Library still counts and scans", async () => {
  storeReminder(STORAGE_KEY, { never: true });
  await start([waitingRoot("a", 12)]);
  expect(trayIcon("12 new files found")).toBeTruthy();
  expect(trayBalloon(FOUND)).toBeNull();
  expect(storedReminder(STORAGE_KEY)).toEqual({ never: true });

  const library = openShortcut("Media Library");
  await elapse(0);
  within(library).getByText("12 new files");
  fireEvent.click(
    within(library).getByRole("button", { name: "Actions for /media/a" }),
  );
  screen.getByRole("menuitem", { name: "Scan new files" });
});

it("follows a root the owner disables or enables in Media Library at once", async () => {
  const root = waitingRoot("a", 12);
  const api = await startWithApi([root]);
  const library = openShortcut("Media Library");
  await elapse(0);
  /** Chooses the root's menu item, which the server saves and then reports. */
  const choose = async (name: string, enabled: boolean) => {
    api.reply("/media-roots/a", { ...root, enabled }, "PATCH");
    api.reply(ROOTS, [{ ...root, enabled }]);
    fireEvent.click(
      within(library).getByRole("button", { name: "Actions for /media/a" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name }));
    await elapse(0);
    await elapse(0);
  };
  expect(trayIcon(FOUND)).toBeTruthy();

  await choose("Disable", false);
  expect(trayIcon(FOUND)).toBeNull();

  await choose("Enable", true);
  expect(trayIcon("12 new files found")).toBeTruthy();
});

it("scans every enabled root with files waiting, skips a busy one, and opens no dialog", async () => {
  const api = await startWithApi([
    waitingRoot("a", 12),
    waitingRoot("busy", 3),
    waitingRoot("none", 0),
    { ...waitingRoot("off", 5), enabled: false },
  ]);
  api.reply(
    "/media-roots/busy/scan",
    { error: { code: "scan_in_progress", message: "Busy" } },
    "POST",
    409,
  );
  api.reply("/media-roots/a/scan", scanStatus(), "POST", 202);
  const reads = api.requestsTo(ROOTS).length;

  fireEvent.click(
    within(trayBalloon("15 new files found")!).getByRole("button", {
      name: "Scan new files",
    }),
  );
  await elapse(0);

  expect(
    api.requests
      .filter(({ method }) => method === "POST")
      .map(({ path, body }) => [path, body]),
  ).toEqual([
    ["/media-roots/a/scan", { kind: "new_files" }],
    ["/media-roots/busy/scan", { kind: "new_files" }],
  ]);
  expect(api.requestsTo(ROOTS)).toHaveLength(reads + 1);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(storedReminder(STORAGE_KEY)).toEqual({
    remindAfter: Date.now() + 7 * DAY_MS,
    answeredCount: { a: 12, busy: 3, none: 0 },
  });
});

it("hears about a look within 15 minutes in a browser left open, and only while the page shows", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  const api = await startWithApi([idleRoot("a")]);
  const library = openShortcut("Media Library");
  await elapse(0);
  api.reply(ROOTS, [waitingRoot("a", 12)]);
  await elapse(QUARTER_HOUR_MS - 1_000);
  expect(trayIcon(FOUND)).toBeNull();

  await elapse(1_000);
  await elapse(0);
  expect(trayBalloon("12 new files found")).toBeTruthy();
  // An open Media Library agrees with Gregg at once.
  within(library).getByText("12 new files");

  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  const reads = api.requestsTo(ROOTS).length;
  await elapse(2 * QUARTER_HOUR_MS);
  expect(api.requestsTo(ROOTS)).toHaveLength(reads);
});
