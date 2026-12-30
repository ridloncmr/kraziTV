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
import { afterEach, expect, it, vi } from "vitest";
import { WindowDialogFrame } from "../controls/dialogs/window-dialog.js";
import { displayTime } from "../controls/formatting/display-time.js";
import type { FolderListing, MediaRoot } from "../http/contracts/media.js";
import type { ScanStatus } from "../http/contracts/scan.js";
import { RefreshScope } from "../http/resources/refresh-scope.js";
import { adminFixtures, UNREADABLE } from "../testing/admin-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
import {
  mediaRoot,
  scanStatus,
  scanSummary,
} from "../testing/scan-fixtures.js";
import {
  openMediaDetails,
  showMediaLibrary,
} from "../testing/media-library-actions.js";
import { MediaLibraryApp } from "./media-library-app.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("pages the catalog on the server and restarts at the first page for a new search", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.handle("/media-items", ({ query }) =>
    api.response({
      items: [{ ...adminFixtures.media[0], id: `at-${query.get("offset")}` }],
      total: 120,
    }),
  );
  vi.stubGlobal("fetch", api.fetch);
  const lastQuery = () =>
    api.requests.filter((request) => request.path === "/media-items").at(-1)
      ?.query;
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );

  await screen.findByText("1–50 of 120");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("51–100 of 120");
  expect(lastQuery()?.get("offset")).toBe("50");
  expect(lastQuery()?.get("limit")).toBe("50");

  fireEvent.change(screen.getByLabelText("Find media"), {
    target: { value: "  pilot " },
  });
  await waitFor(() => expect(lastQuery()?.get("q")).toBe("pilot"));
  expect(lastQuery()?.get("offset")).toBe("0");
});

it.each([
  { configured: false, offered: true },
  { configured: true, offered: false },
])(
  "offers Set up TMDB in the intro only while no key is set (configured: $configured)",
  async ({ configured, offered }) => {
    const api = new BrowserApi();
    api.reply("/media-roots", []);
    api.reply("/media-items", { items: [], total: 0 });
    api.reply("/metadata/tmdb-key", { configured });
    vi.stubGlobal("fetch", api.fetch);
    const openProgram = vi.fn();
    render(
      createElement(MediaLibraryApp, {
        visible: true,
        openProgram,
        onMediaRootsChanged: () => {},
      }),
    );
    await screen.findByText(/No media roots yet/);
    await waitFor(() =>
      expect(api.requestsTo("/metadata/tmdb-key")).toHaveLength(1),
    );
    // The key's answer lands in the same pass as the roots'; flush it.
    await act(async () => {});

    const link = screen.queryByRole("button", { name: "Set up TMDB…" });
    expect(link !== null).toBe(offered);
    if (!link) return;
    expect(link.closest("p")?.textContent).toMatch(
      /scan it into the catalog\. Without TMDB, titles come from file names only\. Set up TMDB…$/,
    );
    fireEvent.click(link);
    expect(openProgram).toHaveBeenCalledExactlyOnceWith(
      "account",
      "set-up-tmdb",
    );
  },
);

it("names each item's availability in the owner's words, never the status code", async () => {
  await showMediaLibrary([...adminFixtures.media, UNREADABLE]);

  const availability = (title: string) =>
    within(screen.getByText(title).closest("tr")!).getAllByRole("cell")[2]
      .textContent;
  expect(availability("Alpha")).toBe("Available");
  expect(availability("Zulu")).toBe("Missing");
  expect(availability("Unreadable")).toBe("Could not be read");
  expect(screen.queryByText(/probe_failed/)).toBeNull();
});

it("keeps ffprobe's text out of the row and explains an unreadable file in Details", async () => {
  await showMediaLibrary([UNREADABLE]);
  expect(screen.queryByText(UNREADABLE.probeError)).toBeNull();

  const dialog = within(openMediaDetails("Unreadable"));

  expect(dialog.getByText("Why")).toBeTruthy();
  const why = dialog.getByText("kraziTV could not read this file");
  expect(why.getAttribute("title")).toBe(UNREADABLE.probeError);
});

it("says what disabling a root means, since the save is otherwise silent", async () => {
  const { api } = renderScanLibrary([mediaRoot()]);
  api.reply("/media-roots/root", { ...mediaRoot(), enabled: false }, "PATCH");
  await advance();

  chooseRootAction("Disable");
  await advance();

  expect(screen.getByRole("status").textContent).toBe(
    "Disabled /media. Its files stay in the catalog; scans and refreshes skip it.",
  );
  expect(
    api.requests.find((request) => request.method === "PATCH")?.body,
  ).toEqual({ enabled: false });
});

it("keeps the current rows on screen while the next page loads", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items: [adminFixtures.media[0]], total: 120 });
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );
  await screen.findByText("Alpha");

  api.hold("/media-items");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("51–100 of 120");
  expect(screen.getByText("Alpha")).toBeTruthy();

  await act(async () => {
    api.release("/media-items", {
      items: [adminFixtures.media[1]],
      total: 120,
    });
  });
  expect(screen.getByText("Zulu")).toBeTruthy();
  expect(screen.queryByText("Alpha")).toBeNull();
});

it("keeps a rejected path in its dialog, then lists the added root", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items: [], total: 0 });
  api.reply(
    "/media-roots",
    { error: { code: "invalid_path", message: "Path is not a directory" } },
    "POST",
    400,
  );
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add a media root…" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Add media root" });
  fireEvent.change(screen.getByLabelText("Folder on the kraziTV server"), {
    target: { value: "/media" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add root" }));
  expect(
    (await screen.findByText("Path is not a directory")).closest(
      '[role="dialog"]',
    ),
  ).toBe(dialog);

  const root = {
    id: "root",
    path: "/media",
    enabled: true,
    lastScannedAt: null,
  };
  api.reply("/media-roots", root, "POST");
  api.reply("/media-roots", [mediaRoot()]);
  fireEvent.click(screen.getByRole("button", { name: "Add root" }));
  // Not now keeps the root and asks nothing more of the owner.
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByRole("button", { name: "Actions for /media" });
  expect(
    api.requests.find((request) => request.method === "POST")?.body,
  ).toEqual({ path: "/media" });
  expect(api.requestsTo("/media-roots/root/scan")).toEqual([]);
});

it("words a relative path in Browse and a root still airing after its delete, never the server's words", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items: [], total: 0 });
  api.reply(
    "/media-roots/folders",
    {
      error: {
        code: "invalid_request",
        message: "path must be a fully qualified absolute path",
        fields: [{ path: "path", code: "custom" }],
      },
    },
    "GET",
    400,
  );
  const airingUntil = "2026-11-05T21:00:00.000Z";
  api.reply(
    "/media-roots",
    {
      error: {
        code: "media_root_removal_pending",
        message: `A removed media root at /media still airs until ${airingUntil}; add it again after that`,
        airingUntil,
      },
    },
    "POST",
    409,
  );
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add a media root…" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Add media root" });
  fireEvent.change(
    within(dialog).getByLabelText("Folder on the kraziTV server"),
    {
      target: { value: "media" },
    },
  );

  fireEvent.click(within(dialog).getByRole("button", { name: "Browse…" }));
  const browser = within(dialog).getByRole("group", { name: "Server folders" });
  expect((await within(browser).findByRole("alert")).textContent).toBe(
    "Type the full path of a folder on the server, starting from its root.",
  );

  fireEvent.click(within(dialog).getByRole("button", { name: "Add root" }));
  // The time reads as the owner's clock, never the API's ISO timestamp.
  expect(
    await within(dialog).findByText(
      `This folder was deleted while a channel was still airing from it. Add it again after ${displayTime(airingUntil)}.`,
    ),
  ).toBeTruthy();
  expect(dialog.textContent).not.toContain(airingUntil);
});

it("offers to scan an added root, with Scan focused, and opens the progress dialog on Scan", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items: [], total: 0 });
  api.reply(
    "/media-roots",
    { id: "root", path: "/media", enabled: true, lastScannedAt: null },
    "POST",
  );
  api.hold("/media-roots/root/scan", "POST");
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add a media root…" }),
  );
  fireEvent.change(screen.getByLabelText("Folder on the kraziTV server"), {
    target: { value: "/media" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add root" }));

  const dialog = screen.getByRole("dialog", { name: "Add media root" });
  await within(dialog).findByText("/media was added. Scan it now?");
  const scanButton = within(dialog).getByRole("button", { name: "Scan" });
  // Scan takes focus in an effect, which React may run a task after the
  // question renders when the render used up its time slice.
  await waitFor(() => expect(document.activeElement).toBe(scanButton));
  // The list refreshed on the add, before the owner answered.
  expect(api.readAfterLastWrite("/media-roots")).toBe(true);

  api.reply("/media-roots", [mediaRoot()]);
  fireEvent.click(scanButton);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Add media root" })).toBeNull(),
  );
  expect(api.requestsTo("/media-roots/root/scan")).toHaveLength(1);
  api.release(
    "/media-roots/root/scan",
    scanStatus({ phase: "discovering", discoveredCount: 3 }),
    "POST",
    202,
  );
  const scanning = await screen.findByRole("dialog", {
    name: "Scanning media root",
  });
  expect(within(scanning).getByRole("status").textContent).toBe(
    "Looking for media files in /media…",
  );
});

it("raises Scan in the row of a never-scanned root only, starting the same scan as the menu", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", [
    mediaRoot(),
    mediaRoot({
      id: "old",
      path: "/old",
      lastScannedAt: "2026-10-27T12:00:00.000Z",
    }),
    mediaRoot({ id: "off", path: "/off", enabled: false }),
  ]);
  api.reply("/media-items", { items: [], total: 0 });
  api.hold("/media-roots/root/scan", "POST");
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );

  const scanButton = await screen.findByRole("button", { name: "Scan /media" });
  expect(screen.queryByRole("button", { name: "Scan /old" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Scan /off" })
      .disabled,
  ).toBe(true);
  expect(screen.getAllByRole("button", { name: /^Actions for/ })).toHaveLength(
    3,
  );

  fireEvent.click(scanButton);
  await waitFor(() =>
    expect(api.requestsTo("/media-roots/root/scan")).toHaveLength(1),
  );
  api.release("/media-roots/root/scan", scanStatus(), "POST", 202);
  await screen.findByRole("dialog", { name: "Scanning media root" });
});

it("fills the path by browsing server folders from the typed path", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", []);
  api.reply("/media-items", { items: [], total: 0 });
  const listings: Record<string, FolderListing> = {
    "": {
      path: null,
      parent: null,
      folders: [{ name: "D:\\", path: "D:\\" }],
    },
    "D:\\": {
      path: "D:\\",
      parent: null,
      folders: [{ name: "TV", path: "D:\\TV" }],
    },
    "D:\\TV": { path: "D:\\TV", parent: "D:\\", folders: [] },
  };
  api.handle("/media-roots/folders", ({ query }) =>
    api.response(listings[query.get("path") ?? ""]),
  );
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: () => {},
      onMediaRootsChanged: () => {},
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add a media root…" }),
  );
  const field = screen.getByLabelText<HTMLInputElement>(
    "Folder on the kraziTV server",
  );
  fireEvent.change(field, { target: { value: "D:\\" } });

  fireEvent.click(screen.getByRole("button", { name: "Browse…" }));
  const browser = screen.getByRole("group", { name: "Server folders" });
  fireEvent.click(await within(browser).findByRole("button", { name: "TV" }));
  await within(browser).findByText("No folders here.");
  expect(field.value).toBe("D:\\TV");

  fireEvent.click(within(browser).getByRole("button", { name: "Up" }));
  await within(browser).findByRole("button", { name: "TV" });
  fireEvent.click(within(browser).getByRole("button", { name: "Up" }));
  await within(browser).findByText("This server");
  expect(field.value).toBe("D:\\");
});

const SCAN_PATH = "/media-roots/root/scan";

/**
 * A Media Library in a window frame beside an unrelated control, on fake
 * timers so each one-second poll is driven explicitly. The scan route answers
 * with whatever `scan.status` holds at each poll.
 */
function renderScanLibrary(
  roots: MediaRoot[],
  first = scanStatus(),
  tmdbKeyConfigured = true,
) {
  vi.useFakeTimers();
  const api = new BrowserApi();
  const scan = { status: first };
  api.reply("/media-roots", roots);
  api.reply("/metadata/tmdb-key", { configured: tmdbKeyConfigured });
  api.reply("/media-items", { items: [], total: 0 });
  api.reply(SCAN_PATH, first, "POST", 202);
  api.handle(SCAN_PATH, () => api.response(scan.status));
  vi.stubGlobal("fetch", api.fetch);
  const jobStarted = vi.fn();
  const tree = (visible: boolean) =>
    createElement(
      "div",
      null,
      createElement("button", null, "Other window"),
      createElement(RefreshScope, {
        active: true,
        children: createElement(WindowDialogFrame, {
          active: true,
          children: createElement(MediaLibraryApp, {
            visible,
            openProgram: () => {},
            onMediaRootsChanged: jobStarted,
          }),
        }),
      }),
    );
  const view = render(tree(true));
  return {
    api,
    scan,
    /** What the shell was told each time a job started. */
    jobStarted,
    setVisible: (visible: boolean) => view.rerender(tree(visible)),
    count: (path: string, method = "GET") =>
      api.requests.filter(
        (request) => request.path === path && request.method === method,
      ).length,
  };
}

/** Runs timers and the fetches they start, as that much wall clock would. */
async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Opens the only root's … menu and chooses one of its commands. */
function chooseRootAction(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Actions for /media" }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

/** Starts a scan of the only root and returns its progress dialog. */
async function startScan() {
  await advance();
  chooseRootAction("Scan");
  await advance();
  return screen.getByRole("dialog", { name: "Scanning media root" });
}

/**
 * The dialog's polite live region, which announces phase changes and the
 * outcome's sentences, never counts.
 */
function statusRegion(dialog: HTMLElement) {
  return within(dialog).getByRole("status");
}

/** The live region's first line: the phase or outcome itself. */
function statusLine(dialog: HTMLElement) {
  return statusRegion(dialog).firstElementChild!;
}

it("opens the progress dialog on start and locks only the Media Library window", async () => {
  renderScanLibrary(
    [mediaRoot()],
    scanStatus({ phase: "discovering", discoveredCount: 812 }),
  );
  const dialog = await startScan();

  expect(statusLine(dialog).textContent).toBe(
    "Looking for media files in /media…",
  );
  expect(within(dialog).getByText("812 found")).toBeTruthy();
  const bar = within(dialog).getByRole("progressbar");
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  const content = document.querySelector(".window-content")!;
  expect(content.hasAttribute("inert")).toBe(true);
  expect(
    screen.getByRole("button", { name: "Other window" }).closest("[inert]"),
  ).toBeNull();

  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(
    within(dialog)
      .getByRole("button", { name: "Close Scanning media root" })
      .matches(":disabled"),
  ).toBe(true);
  expect(screen.getByRole("dialog", { name: "Scanning media root" })).toBe(
    dialog,
  );
  expect(screen.queryByText(/Scan started/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows probing as a determinate bar and committing as indeterminate", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();

  scan.status = scanStatus({ phase: "probing" });
  await advance(1_000);
  const bar = within(dialog).getByRole("progressbar");
  expect(bar.getAttribute("aria-valuemax")).toBe("1");
  expect(bar.getAttribute("aria-valuenow")).toBe("0");

  scan.status = scanStatus({
    phase: "probing",
    discoveredCount: 3_880,
    settledCount: 1_204,
    currentPath: "/media/show/Pilot.mkv",
  });
  await advance(1_000);
  expect(statusLine(dialog).textContent).toBe("Reading media files…");
  expect(within(dialog).getByText("Last read: Pilot.mkv")).toBeTruthy();
  expect(within(dialog).getByText("1,204 of 3,880 files")).toBeTruthy();
  expect(bar.getAttribute("aria-valuemin")).toBe("0");
  expect(bar.getAttribute("aria-valuemax")).toBe("3880");
  expect(bar.getAttribute("aria-valuenow")).toBe("1204");

  scan.status = scanStatus({
    phase: "committing",
    discoveredCount: 3_880,
    settledCount: 3_880,
  });
  await advance(1_000);
  expect(statusLine(dialog).textContent).toBe("Saving to the catalog…");
  expect(within(dialog).getByText("3,880 found")).toBeTruthy();
  expect(
    within(dialog).getByRole("progressbar").hasAttribute("aria-valuenow"),
  ).toBe(false);
});

it("animates the decorative paper only while discovering or probing", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  /** The paper animation; the stylesheet moves it only while it is animating. */
  const animation = () => dialog.querySelector("svg.scan-animation");
  expect(animation()?.getAttribute("aria-hidden")).toBe("true");
  expect(animation()?.classList.contains("animating")).toBe(true);

  scan.status = scanStatus({ phase: "probing", discoveredCount: 3 });
  await advance(1_000);
  expect(animation()?.classList.contains("animating")).toBe(true);

  scan.status = scanStatus({ phase: "committing", discoveredCount: 3 });
  await advance(1_000);
  expect(animation()?.classList.contains("animating")).toBe(false);

  scan.status = scanStatus({
    phase: "completed",
    summary: scanSummary({
      discoveredCount: 3,
      probedCount: 3,
      probeFailedCount: 0,
      missingCount: 0,
    }),
  });
  await advance(1_000);
  expect(animation()).not.toBeNull();
  expect(animation()?.classList.contains("animating")).toBe(false);
});

it("cancels the scan, reads Cancelling… until the outcome, keeps focus in the dialog, and OK refreshes", async () => {
  const { api, scan, count } = renderScanLibrary(
    [mediaRoot()],
    scanStatus({ phase: "probing", discoveredCount: 10 }),
  );
  api.handle(
    SCAN_PATH,
    () => {
      scan.status = { ...scan.status, cancelRequested: true };
      return api.response(scan.status, 202);
    },
    "DELETE",
  );
  const dialog = await startScan();

  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  cancel.focus();
  fireEvent.click(cancel);
  await advance();
  expect(count(SCAN_PATH, "DELETE")).toBe(1);
  // The disabled button cannot hold focus, so the dialog panel takes it.
  expect(document.activeElement).toBe(dialog);
  const cancelling = within(dialog).getByRole("button", {
    name: "Cancelling…",
  });
  expect(cancelling.matches(":disabled")).toBe(true);
  await advance(1_000);
  expect(within(dialog).getByRole("button", { name: "Cancelling…" })).toBe(
    cancelling,
  );

  scan.status = scanStatus({
    phase: "cancelled",
    discoveredCount: 10,
    cancelRequested: true,
  });
  await advance(1_000);
  expect(statusLine(dialog).textContent).toBe(
    "Scan cancelled. The catalog is unchanged.",
  );
  expect(within(dialog).queryByRole("progressbar")).toBeNull();
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "OK" }),
  );
  const roots = count("/media-roots");
  const media = count("/media-items");
  fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
  await advance();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(count("/media-roots")).toBe(roots + 1);
  expect(count("/media-items")).toBe(media + 1);
});

it("aborts a pending cancel when the program closes, so its late answer speaks for no session", async () => {
  const { api } = renderScanLibrary(
    [mediaRoot()],
    scanStatus({ phase: "probing", discoveredCount: 10 }),
  );
  api.hold(SCAN_PATH, "DELETE");
  const dialog = await startScan();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await advance();
  const request = api.requests.find(
    (sent) => sent.path === SCAN_PATH && sent.method === "DELETE",
  );
  expect(request?.signal?.aborted).toBe(false);

  cleanup();
  expect(request?.signal?.aborted).toBe(true);
});

it("disables Cancel without claiming Cancelling… while the scan commits", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  scan.status = scanStatus({ phase: "committing", discoveredCount: 3 });
  await advance(1_000);

  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  expect(cancel.matches(":disabled")).toBe(true);
});

it("reads Cancel again when the server ignores a cancel because the commit started", async () => {
  const { api, scan } = renderScanLibrary(
    [mediaRoot()],
    scanStatus({ phase: "probing", discoveredCount: 3 }),
  );
  api.handle(
    SCAN_PATH,
    () => {
      // The commit began before the request arrived, so the server ignores it.
      scan.status = scanStatus({ phase: "committing", discoveredCount: 3 });
      return api.response(scan.status, 202);
    },
    "DELETE",
  );
  const dialog = await startScan();

  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await advance();
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  expect(cancel.matches(":disabled")).toBe(true);
  expect(within(dialog).queryByRole("button", { name: "Cancelling…" })).toBe(
    null,
  );
});

it("shows Cancelling… when the server reports another client's cancel", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  scan.status = scanStatus({ cancelRequested: true });
  await advance(1_000);
  expect(
    within(dialog)
      .getByRole("button", { name: "Cancelling…" })
      .matches(":disabled"),
  ).toBe(true);
});

it.each([
  {
    outcome: scanStatus({
      phase: "completed",
      summary: scanSummary({
        discoveredCount: 7,
        probedCount: 5,
        probeFailedCount: 2,
        missingCount: 3,
      }),
    }),
    line: "Scan completed.",
    facts: ["Files found 7", "Could not be read 2", "Missing 3"],
    note: null,
  },
  {
    outcome: scanStatus({
      phase: "failed",
      error: {
        code: "media_root_unavailable",
        message: "Media root /media is unavailable",
      },
    }),
    line: "Media root /media is unavailable",
    facts: [],
    note: "The catalog is unchanged.",
  },
])(
  "shows the $outcome.phase outcome with an OK that refreshes roots and catalog",
  async ({ outcome, line, facts, note }) => {
    const { scan, count } = renderScanLibrary([mediaRoot()]);
    const dialog = await startScan();
    scan.status = outcome;
    await advance(1_000);

    expect(statusLine(dialog).textContent).toBe(line);
    const shown = [...dialog.querySelectorAll(".facts dt")].map(
      (term) => `${term.textContent} ${term.nextElementSibling?.textContent}`,
    );
    expect(shown).toEqual(facts);
    expect(
      within(statusRegion(dialog)).queryByText("The catalog is unchanged.")
        ?.textContent ?? null,
    ).toBe(note);
    expect(
      within(dialog)
        .getByRole("button", { name: "Close Scanning media root" })
        .matches(":disabled"),
    ).toBe(false);
    const roots = count("/media-roots");
    const media = count("/media-items");
    fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    await advance();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(count("/media-roots")).toBe(roots + 1);
    expect(count("/media-items")).toBe(media + 1);
    expect(document.querySelector(".window-content[inert]")).toBeNull();
  },
);

it.each([
  { configured: false, shown: true },
  { configured: true, shown: false },
])(
  "says titles come from file names after a scan only without a TMDB key (configured: $configured)",
  async ({ configured, shown }) => {
    const { api, scan } = renderScanLibrary([mediaRoot()]);
    api.reply("/metadata/tmdb-key", { configured });
    const dialog = await startScan();
    scan.status = scanStatus({
      phase: "completed",
      summary: scanSummary({
        discoveredCount: 1,
        probedCount: 1,
        probeFailedCount: 0,
        missingCount: 0,
      }),
    });
    await advance(1_000);
    await advance();

    expect(
      within(statusRegion(dialog)).queryByText(
        "TMDB isn't set up, so titles come from file names.",
      ) !== null,
    ).toBe(shown);
  },
);

it("says what kraziTV looks for, in the server's words, when a scan finds no files", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  scan.status = scanStatus({
    phase: "completed",
    summary: scanSummary({
      discoveredCount: 0,
      supportedExtensions: [".mkv", ".ogv", ".avi"],
    }),
  });
  await advance(1_000);

  // Inside the live region, so a screen reader hears it with "Scan completed."
  expect(
    within(statusRegion(dialog)).getByText(/^No video files found\./)
      .textContent,
  ).toBe(
    "No video files found. kraziTV looks for .mkv, .ogv, and .avi in this folder and its subfolders.",
  );
  expect(statusLine(dialog).textContent).toBe("Scan completed.");
});

it("announces with the outcome that a lookup retry found nothing to look up", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  scan.status = scanStatus({
    kind: "retry",
    phase: "completed",
    summary: scanSummary(),
  });
  await advance(1_000);

  expect(statusLine(dialog).textContent).toBe("TMDB lookup completed.");
  expect(
    within(statusRegion(dialog)).getByText("Nothing here needed a lookup."),
  ).toBeTruthy();
});

it.each([
  { kind: "scan" as const, discoveredCount: 1 },
  { kind: "retry" as const, discoveredCount: 0 },
])(
  "never says no video files were found after a $kind that discovered $discoveredCount",
  async ({ kind, discoveredCount }) => {
    const { scan } = renderScanLibrary([mediaRoot()]);
    const dialog = await startScan();
    scan.status = scanStatus({
      kind,
      phase: "completed",
      summary: scanSummary({ discoveredCount, supportedExtensions: [".mkv"] }),
    });
    await advance(1_000);

    expect(statusLine(dialog).textContent).toMatch(/completed\.$/);
    expect(within(dialog).queryByText(/No video files found/)).toBeNull();
  },
);

it("shows lookup progress while the scan looks media up on TMDB", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  const dialog = await startScan();
  scan.status = scanStatus({
    phase: "enriching",
    discoveredCount: 300,
    settledCount: 300,
    lookupCount: 240,
    lookedUpCount: 86,
    currentTitle: "Alien",
  });
  await advance(1_000);

  expect(statusLine(dialog).textContent).toBe("Looking up media on TMDB…");
  expect(within(dialog).getByText("Last looked up: Alien")).toBeTruthy();
  expect(within(dialog).getByText("86 of 240 looked up")).toBeTruthy();
  const bar = within(dialog).getByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("86");
  expect(bar.getAttribute("aria-valuemax")).toBe("240");
  expect(
    within(dialog).getByRole("button", { name: "Cancel" }).matches(":disabled"),
  ).toBe(false);
  expect(
    dialog.querySelector("svg.scan-animation")?.classList.contains("animating"),
  ).toBe(true);
});

it.each([{ ambiguousCount: 2 }, { ambiguousCount: 0 }])(
  "adds lookup counts to a scan that looked media up (ambiguous: $ambiguousCount)",
  async ({ ambiguousCount }) => {
    const { api, scan } = renderScanLibrary([mediaRoot()]);
    api.reply("/metadata/tmdb-key", { configured: true });
    const dialog = await startScan();
    scan.status = scanStatus({
      phase: "completed",
      lookupCount: 7,
      lookedUpCount: 7,
      summary: scanSummary({
        discoveredCount: 7,
        probedCount: 7,
        matchedCount: 3,
        ambiguousCount,
        unmatchedCount: 1,
        lookupErrorCount: 3 - ambiguousCount,
      }),
    });
    await advance(1_000);

    const shown = [...dialog.querySelectorAll(".facts dt")].map(
      (term) => `${term.textContent} ${term.nextElementSibling?.textContent}`,
    );
    expect(shown.slice(3)).toEqual([
      "Matched 3",
      `Needs your choice ${ambiguousCount}`,
      "Unmatched 1",
      `Lookup failed ${3 - ambiguousCount}`,
    ]);
    // The count row says it once; no sentence repeats it.
    expect(within(dialog).queryByText(/need your choice/)).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Review matches…" }) !==
        null,
    ).toBe(ambiguousCount > 0);
  },
);

it("opens Review matches from a completed scan that left items needing a choice", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  api.reply("/metadata/tmdb-key", { configured: true });
  api.reply("/metadata/match-reviews", { steps: [] });
  const dialog = await startScan();
  scan.status = scanStatus({
    phase: "completed",
    lookupCount: 2,
    lookedUpCount: 2,
    summary: scanSummary({ ambiguousCount: 2 }),
  });
  await advance(1_000);

  fireEvent.click(
    within(dialog).getByRole("button", { name: "Review matches…" }),
  );
  await advance();

  expect(
    screen.queryByRole("dialog", { name: "Scanning media root" }),
  ).toBeNull();
  expect(
    within(screen.getByRole("dialog", { name: "Review matches" })).getByText(
      "All done.",
    ),
  ).toBeTruthy();
});

it("attaches to another client's running scan when the start reports scan_in_progress", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  api.reply(
    SCAN_PATH,
    {
      error: {
        code: "scan_in_progress",
        message: "Media root root is already being scanned",
      },
    },
    "POST",
    409,
  );
  scan.status = scanStatus({
    id: "other-client",
    phase: "probing",
    discoveredCount: 40,
    settledCount: 12,
  });
  const dialog = await startScan();

  expect(within(dialog).getByText("12 of 40 files")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  await advance(1_000);
  expect(screen.queryByText(/replaced this one/)).toBeNull();
});

/** A root whose menu offers Scan new files. */
function scannedRoot(overrides: Partial<MediaRoot> = {}): MediaRoot {
  return mediaRoot({ lastScannedAt: "2026-12-20T12:00:00.000Z", ...overrides });
}

/** Chooses Scan new files on the only root and returns its progress dialog. */
async function startNewFilesScan() {
  await advance();
  chooseRootAction("Scan new files");
  await advance();
  return screen.getByRole("dialog", { name: "Scanning new files" });
}

it.each([
  { newCount: 1, changedCount: 0, words: "1 new file" },
  { newCount: 1_200, changedCount: 0, words: "1,200 new files" },
  { newCount: 9, changedCount: 3, words: "12 new or changed files" },
  { newCount: 0, changedCount: 1, words: "1 new or changed file" },
])(
  "says $words wait on a root with $newCount new and $changedCount changed",
  async ({ newCount, changedCount, words }) => {
    renderScanLibrary([
      scannedRoot({
        newFiles: {
          newCount,
          changedCount,
          lookedAt: "2026-12-28T12:00:00.000Z",
        },
      }),
    ]);
    await advance();

    const row = screen.getByText("/media").closest("tr")!;
    expect(within(row).getByText(words)).toBeTruthy();
  },
);

it.each([
  { look: "found nothing", newCount: 0 },
  { look: "has not answered", newCount: null },
])("shows no waiting files when the look $look", async ({ newCount }) => {
  renderScanLibrary([
    scannedRoot({
      newFiles:
        newCount === null
          ? null
          : {
              newCount,
              changedCount: 0,
              lookedAt: "2026-12-28T12:00:00.000Z",
            },
    }),
  ]);
  await advance();

  const row = screen.getByText("/media").closest("tr")!;
  expect(within(row).queryByText(/new/)).toBeNull();
});

it.each([
  { state: "scanned", root: scannedRoot(), offered: true },
  {
    state: "disabled",
    root: scannedRoot({ enabled: false }),
    offered: false,
  },
  { state: "never scanned", root: mediaRoot(), offered: false },
])(
  "offers Scan new files after Scan on a $state root: $offered",
  async ({ root, offered }) => {
    renderScanLibrary([root]);
    await advance();
    fireEvent.click(screen.getByRole("button", { name: "Actions for /media" }));

    const labels = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(labels[labels.indexOf("Scan") + 1]).toBe(
      offered ? "Scan new files" : "Look up on TMDB",
    );
    expect(labels.includes("Scan new files")).toBe(offered);
  },
);

it("asks for a new-files scan and follows the job the server answered with", async () => {
  const { api, jobStarted } = renderScanLibrary(
    [scannedRoot()],
    scanStatus({ id: "new-files-1", kind: "new_files" }),
  );
  const dialog = await startNewFilesScan();

  expect(
    api.requests.find((request) => request.method === "POST"),
  ).toMatchObject({ path: SCAN_PATH, body: { kind: "new_files" } });
  expect(jobStarted).toHaveBeenCalledOnce();
  expect(statusLine(dialog).textContent).toBe(
    "Looking for media files in /media…",
  );
  // The listing has no count of new files yet, so none is claimed.
  expect(within(dialog).queryByText(/found/)).toBeNull();
});

it("attaches a refused new-files scan to the full scan already running, under its own title", async () => {
  const { api, scan } = renderScanLibrary([scannedRoot()]);
  api.reply(
    SCAN_PATH,
    { error: { code: "scan_in_progress", message: "Already being scanned" } },
    "POST",
    409,
  );
  scan.status = scanStatus({ id: "full", phase: "probing" });
  await advance();
  chooseRootAction("Scan new files");
  await advance();

  expect(
    screen.getByRole("dialog", { name: "Scanning media root" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(
  (["scan", "new_files"] as const).flatMap((kind) => [
    {
      kind,
      discoveredCount: 40,
      breakCheckCount: 12,
      where: "12 of these files",
    },
    { kind, discoveredCount: 1, breakCheckCount: 1, where: "this file" },
    { kind, discoveredCount: 40, breakCheckCount: 0, where: null },
  ]),
)(
  "says after a $kind that breaks come next in $where of $discoveredCount files",
  async ({ kind, discoveredCount, breakCheckCount, where }) => {
    const { scan } = renderScanLibrary([scannedRoot()], scanStatus({ kind }));
    const dialog = await (kind === "scan" ? startScan() : startNewFilesScan());
    scan.status = scanStatus({
      kind,
      phase: "completed",
      summary: scanSummary({ discoveredCount, breakCheckCount }),
    });
    await advance(1_000);

    expect(
      [...statusRegion(dialog).children].map((line) => line.textContent),
    ).toEqual([
      "Scan completed.",
      ...(where === null
        ? []
        : [
            `Next, kraziTV will look for commercial breaks in ${where}. You don't need to do anything.`,
          ]),
    ]);
  },
);

const NOTHING_NEW = "No new or changed files were found.";
const ONE_COPYING =
  "1 file was added in the last 15 minutes and may still be copying. Try again in a few minutes.";
const THREE_COPYING =
  "3 files were added in the last 15 minutes and may still be copying. Try again in a few minutes.";

it.each([
  { discoveredCount: 0, recentCount: 0, notes: [NOTHING_NEW] },
  { discoveredCount: 2, recentCount: 0, notes: [] },
  { discoveredCount: 0, recentCount: 1, notes: [ONE_COPYING] },
  { discoveredCount: 2, recentCount: 1, notes: [ONE_COPYING] },
  { discoveredCount: 0, recentCount: 3, notes: [THREE_COPYING] },
  { discoveredCount: 2, recentCount: 3, notes: [THREE_COPYING] },
])(
  "ends a new-files scan that found $discoveredCount and left $recentCount with $notes",
  async ({ discoveredCount, recentCount, notes }) => {
    const { scan } = renderScanLibrary(
      [scannedRoot()],
      scanStatus({ kind: "new_files" }),
    );
    const dialog = await startNewFilesScan();
    scan.status = scanStatus({
      kind: "new_files",
      phase: "completed",
      summary: scanSummary({ discoveredCount, recentCount, missingCount: 4 }),
    });
    await advance(1_000);

    // Inside the live region, so a screen reader hears it with the outcome.
    expect(
      [...statusRegion(dialog).children].map((line) => line.textContent),
    ).toEqual(["Scan completed.", ...notes]);
    expect(
      [...dialog.querySelectorAll(".facts dt")].map(
        (term) => `${term.textContent} ${term.nextElementSibling?.textContent}`,
      ),
    ).toEqual([
      `Files found ${discoveredCount}`,
      "Could not be read 0",
      "Missing 4",
    ]);
  },
);

it("reports other start rejections in the page feedback and opens no dialog", async () => {
  const { api } = renderScanLibrary([mediaRoot()]);
  api.reply(
    SCAN_PATH,
    {
      error: {
        code: "media_root_disabled",
        message: "Media root root is disabled; enable it before scanning",
      },
    },
    "POST",
    409,
  );
  await advance();
  chooseRootAction("Scan");
  await advance();

  expect(screen.getByRole("alert").textContent).toBe(
    "Media root root is disabled; enable it before scanning",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([
  ["Scan", SCAN_PATH],
  ["Look up on TMDB", "/metadata/lookup-retries"],
])(
  "tells the shell once %s starts a job, so the tray follows it",
  async (action, path) => {
    const { api, jobStarted } = renderScanLibrary([
      mediaRoot({
        matchCounts: {
          items: 3,
          shows: 3,
          matched: 0,
          needsChoice: 0,
          notLookedUp: 3,
          failedLookups: 0,
        },
      }),
    ]);
    api.reply(
      "/metadata/lookup-retries",
      scanStatus({ kind: "retry", phase: "enriching", lookupCount: 3 }),
      "POST",
      202,
    );
    await advance();
    expect(jobStarted).not.toHaveBeenCalled();

    chooseRootAction(action);
    await advance();

    expect(api.requestsTo(path).some(({ method }) => method === "POST")).toBe(
      true,
    );
    expect(jobStarted).toHaveBeenCalledOnce();
  },
);

it("tells the shell nothing when a start is refused", async () => {
  const { api, jobStarted } = renderScanLibrary([mediaRoot()]);
  api.reply(
    SCAN_PATH,
    {
      error: {
        code: "media_root_disabled",
        message: "Media root root is disabled; enable it before scanning",
      },
    },
    "POST",
    409,
  );
  await advance();
  chooseRootAction("Scan");
  await advance();

  expect(screen.getByRole("alert")).toBeTruthy();
  expect(jobStarted).not.toHaveBeenCalled();
});

it("keeps the last known status through a failed poll and retries", async () => {
  const { api, scan } = renderScanLibrary(
    [mediaRoot()],
    scanStatus({ phase: "probing", discoveredCount: 10, settledCount: 5 }),
  );
  const dialog = await startScan();
  api.handle(SCAN_PATH, () =>
    api.response(
      { error: { code: "internal_error", message: "Server unavailable" } },
      500,
    ),
  );
  await advance(1_000);
  expect(within(dialog).getByText("5 of 10 files")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();

  scan.status = scanStatus({
    phase: "probing",
    discoveredCount: 10,
    settledCount: 6,
  });
  api.handle(SCAN_PATH, () => api.response(scan.status));
  await advance(1_000);
  expect(within(dialog).getByText("6 of 10 files")).toBeTruthy();
});

it.each([
  {
    name: "a 404 poll",
    reply: (api: BrowserApi) =>
      api.response(
        { error: { code: "scan_not_found", message: "No scan" } },
        404,
      ),
    line: "This scan is no longer running on the server. The catalog may be unchanged; scan again.",
  },
  {
    name: "a status for a different job",
    reply: (api: BrowserApi) =>
      api.response(scanStatus({ id: "newer", phase: "probing" })),
    line: "A newer scan of this media root replaced this one.",
  },
])(
  "ends the dialog with its message after $name and stops polling",
  async ({ reply, line }) => {
    const { api, count } = renderScanLibrary([mediaRoot()]);
    const dialog = await startScan();
    api.handle(SCAN_PATH, () => reply(api));
    await advance(1_000);

    expect(statusLine(dialog).textContent).toBe(line);
    const polls = count(SCAN_PATH);
    await advance(5_000);
    expect(count(SCAN_PATH)).toBe(polls);
    fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    await advance();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it("reattaches on open to running scans in media-root order, one dialog at a time", async () => {
  const roots = [
    mediaRoot({
      id: "done",
      path: "/done",
      scan: scanStatus({ id: "d", rootId: "done", phase: "completed" }),
    }),
    mediaRoot({
      id: "b",
      path: "/b",
      scan: scanStatus({ id: "b1", rootId: "b" }),
    }),
    mediaRoot({
      id: "c",
      path: "/c",
      scan: scanStatus({ id: "c1", rootId: "c" }),
    }),
  ];
  const { api } = renderScanLibrary(roots);
  api.reply("/media-roots/b/scan", scanStatus({ id: "b1", rootId: "b" }));
  api.reply("/media-roots/c/scan", scanStatus({ id: "c1", rootId: "c" }));
  await advance();
  const first = screen.getByRole("dialog", { name: "Scanning media root" });
  expect(statusLine(first).textContent).toBe("Looking for media files in /b…");

  api.reply(
    "/media-roots/b/scan",
    scanStatus({ id: "b1", rootId: "b", phase: "completed" }),
  );
  await advance(1_000);
  // The refreshed list is held; the earlier list may hold scans that have
  // since finished, so no dialog opens from it.
  api.hold("/media-roots");
  fireEvent.click(within(first).getByRole("button", { name: "OK" }));
  await advance();
  expect(screen.queryByRole("dialog")).toBeNull();
  api.release("/media-roots", [
    roots[0],
    {
      ...roots[1],
      scan: scanStatus({ id: "b1", rootId: "b", phase: "completed" }),
    },
    roots[2],
  ]);
  await advance();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(
    statusLine(screen.getByRole("dialog", { name: "Scanning media root" }))
      .textContent,
  ).toBe("Looking for media files in /c…");
});

it("opens no dialog for a scan that finished while another dialog was open", async () => {
  const roots = [
    mediaRoot({
      id: "b",
      path: "/b",
      scan: scanStatus({ id: "b1", rootId: "b" }),
    }),
    mediaRoot({
      id: "c",
      path: "/c",
      scan: scanStatus({ id: "c1", rootId: "c" }),
    }),
  ];
  const { api } = renderScanLibrary(roots);
  api.reply(
    "/media-roots/b/scan",
    scanStatus({ id: "b1", rootId: "b", phase: "completed" }),
  );
  await advance();
  await advance(1_000);
  const first = screen.getByRole("dialog", { name: "Scanning media root" });
  const finished = (id: string, rootId: string) =>
    scanStatus({ id, rootId, phase: "completed" });
  api.reply("/media-roots", [
    { ...roots[0], scan: finished("b1", "b") },
    { ...roots[1], scan: finished("c1", "c") },
  ]);

  fireEvent.click(within(first).getByRole("button", { name: "OK" }));
  await advance();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("stops polling while the window is minimized and resumes on restore", async () => {
  const { setVisible, count } = renderScanLibrary([mediaRoot()]);
  await startScan();
  await advance(1_000);
  const polls = count(SCAN_PATH);
  expect(polls).toBeGreaterThan(0);

  setVisible(false);
  await advance(5_000);
  expect(count(SCAN_PATH)).toBe(polls);
  setVisible(true);
  await advance();
  expect(count(SCAN_PATH)).toBe(polls + 1);
});

it("follows a later scan of the same root without the earlier job's status", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  const first = await startScan();
  scan.status = scanStatus({ phase: "cancelled" });
  await advance(1_000);
  fireEvent.click(within(first).getByRole("button", { name: "OK" }));
  await advance();

  const second = scanStatus({ id: "scan-2", discoveredCount: 3 });
  api.reply(SCAN_PATH, second, "POST", 202);
  scan.status = second;
  const dialog = await startScan();
  expect(statusLine(dialog).textContent).toBe(
    "Looking for media files in /media…",
  );
  expect(within(dialog).getByText("3 found")).toBeTruthy();
});

it("shows each root's match counts, not-looked-up files formatted like the others", async () => {
  renderScanLibrary([
    mediaRoot({
      matchCounts: {
        items: 4_000,
        shows: 4_000,
        matched: 2_100,
        needsChoice: 2,
        notLookedUp: 1_312,
        failedLookups: 0,
      },
    }),
    mediaRoot({
      id: "done",
      path: "/done",
      matchCounts: {
        items: 12,
        shows: 12,
        matched: 9,
        needsChoice: 0,
        notLookedUp: 0,
        failedLookups: 3,
      },
    }),
  ]);
  await advance();

  const matches = (path: string) =>
    within(
      screen
        .getByText(path)
        .closest("tr")!
        .querySelector<HTMLElement>(".root-matches")!,
    );
  const media = matches("/media");
  expect(media.getByText(/2,100 of 4,000 matched/)).toBeTruthy();
  expect(media.getByText("2 need your choice")).toBeTruthy();
  expect(media.getByText("1,312 not looked up")).toBeTruthy();
  expect(media.queryByText(/failed lookup/)).toBeNull();
  const done = matches("/done");
  expect(done.getByText("3 failed lookups")).toBeTruthy();
  expect(done.queryByText(/not looked up/)).toBeNull();
});

it.each([
  {
    when: "files were never looked up",
    enabled: true,
    configured: true,
    notLookedUp: 3,
    failedLookups: 0,
    offered: true,
  },
  {
    when: "lookups failed",
    enabled: true,
    configured: true,
    notLookedUp: 0,
    failedLookups: 2,
    offered: true,
  },
  {
    when: "nothing is outstanding",
    enabled: true,
    configured: true,
    notLookedUp: 0,
    failedLookups: 0,
    offered: false,
  },
  {
    when: "the root is disabled",
    enabled: false,
    configured: true,
    notLookedUp: 3,
    failedLookups: 2,
    offered: false,
  },
  {
    when: "no TMDB key is set",
    enabled: true,
    configured: false,
    notLookedUp: 3,
    failedLookups: 2,
    offered: false,
  },
])(
  "offers Look up on TMDB only while it would look something up ($when)",
  async ({ enabled, configured, notLookedUp, failedLookups, offered }) => {
    renderScanLibrary(
      [
        mediaRoot({
          enabled,
          lastScannedAt: "2026-11-10T12:00:00.000Z",
          matchCounts: {
            items: 9,
            shows: 9,
            matched: 9 - notLookedUp - failedLookups,
            needsChoice: 0,
            notLookedUp,
            failedLookups,
          },
        }),
      ],
      scanStatus(),
      configured,
    );
    await advance();

    fireEvent.click(screen.getByRole("button", { name: "Actions for /media" }));
    expect(
      screen.getByRole<HTMLButtonElement>("menuitem", {
        name: "Look up on TMDB",
      }).disabled,
    ).toBe(!offered);
    expect(
      screen.queryByRole("menuitem", { name: "Retry failed lookups" }),
    ).toBeNull();
  },
);

it("says a root with no media has none, rather than 0 of 0 matched", async () => {
  const empty = {
    items: 0,
    shows: 0,
    matched: 0,
    needsChoice: 0,
    notLookedUp: 0,
    failedLookups: 0,
  };
  renderScanLibrary([
    mediaRoot({
      id: "new",
      path: "/new",
      lastScannedAt: null,
      matchCounts: empty,
    }),
    mediaRoot({
      id: "bare",
      path: "/bare",
      lastScannedAt: "2026-10-27T12:00:00.000Z",
      matchCounts: empty,
    }),
  ]);
  await advance();

  const row = (path: string) =>
    screen.getByText(path).closest("tr") as HTMLElement;
  expect(within(row("/new")).getByText("Scan to find media")).toBeTruthy();
  expect(within(row("/bare")).getByText("No media found")).toBeTruthy();
  expect(screen.queryByText(/0 of 0 matched/)).toBeNull();
});

it("counts matches out of a root's shows, and claims none for a root of clips", async () => {
  const noneOpen = { needsChoice: 0, notLookedUp: 0, failedLookups: 0 };
  renderScanLibrary([
    mediaRoot({
      id: "mixed",
      path: "/mixed",
      matchCounts: { items: 1_300, shows: 1_200, matched: 1_200, ...noneOpen },
    }),
    mediaRoot({
      id: "ads",
      path: "/ads",
      matchCounts: { items: 500, shows: 0, matched: 0, ...noneOpen },
    }),
  ]);
  await advance();

  const row = (path: string) =>
    within(screen.getByText(path).closest("tr") as HTMLElement);
  expect(row("/mixed").getByText("1,200 of 1,200 matched")).toBeTruthy();
  expect(row("/ads").getByText("No shows to match")).toBeTruthy();
  expect(row("/ads").queryByText(/matched/)).toBeNull();
});

it("looks up a root's outstanding files in the progress dialog, opening at enriching and summarizing lookups only", async () => {
  const { api, scan } = renderScanLibrary([
    mediaRoot({
      matchCounts: {
        items: 4,
        shows: 4,
        matched: 0,
        needsChoice: 0,
        notLookedUp: 3,
        failedLookups: 1,
      },
    }),
  ]);
  const retry = scanStatus({
    kind: "retry",
    phase: "enriching",
    lookupCount: 4,
  });
  scan.status = retry;
  api.reply("/metadata/lookup-retries", retry, "POST", 202);
  await advance();

  chooseRootAction("Look up on TMDB");
  await advance();
  const dialog = screen.getByRole("dialog", {
    name: "Looking up files on TMDB",
  });

  expect(statusLine(dialog).textContent).toBe("Looking up media on TMDB…");
  expect(within(dialog).getByText("0 of 4 looked up")).toBeTruthy();
  expect(api.requestsTo("/metadata/lookup-retries")).toMatchObject([
    { method: "POST", body: { scope: "outstanding", mediaRootId: "root" } },
  ]);

  scan.status = scanStatus({
    ...retry,
    phase: "completed",
    lookedUpCount: 4,
    summary: scanSummary({ matchedCount: 3, lookupErrorCount: 1 }),
  });
  await advance(1_000);
  expect(statusLine(dialog).textContent).toBe("TMDB lookup completed.");
  expect(within(dialog).getByText("Matched")).toBeTruthy();
  expect(within(dialog).queryByText("Files found")).toBeNull();
  expect(within(dialog).queryByText("Could not be read")).toBeNull();
});

/** Starts a lookup of the root's outstanding files and returns its dialog. */
async function startLookup() {
  const { api, scan } = renderScanLibrary([
    mediaRoot({
      matchCounts: {
        items: 4,
        shows: 4,
        matched: 0,
        needsChoice: 0,
        notLookedUp: 4,
        failedLookups: 0,
      },
    }),
  ]);
  const retry = scanStatus({
    kind: "retry",
    phase: "enriching",
    lookupCount: 4,
  });
  scan.status = retry;
  api.reply("/metadata/lookup-retries", retry, "POST", 202);
  await advance();
  chooseRootAction("Look up on TMDB");
  await advance();
  const dialog = screen.getByRole("dialog", {
    name: "Looking up files on TMDB",
  });
  return { api, scan, retry, dialog };
}

it("names a lookup's progress bar for the lookup, not a scan", async () => {
  const { dialog } = await startLookup();

  expect(
    within(dialog).getByRole("progressbar", { name: "Lookup progress" }),
  ).toBeTruthy();
});

it("says a cancelled lookup was a TMDB lookup", async () => {
  const { scan, retry, dialog } = await startLookup();
  scan.status = scanStatus({
    ...retry,
    phase: "cancelled",
    cancelRequested: true,
  });
  await advance(1_000);

  expect(statusLine(dialog).textContent).toBe(
    "TMDB lookup cancelled. The catalog is unchanged.",
  );
});

it("says a lookup the server no longer holds is a lookup", async () => {
  const { api, dialog } = await startLookup();
  api.handle(SCAN_PATH, () =>
    api.response(
      { error: { code: "scan_not_found", message: "No scan" } },
      404,
    ),
  );
  await advance(1_000);

  expect(statusLine(dialog).textContent).toBe(
    "This lookup is no longer running on the server. The catalog may be unchanged; look up again.",
  );
});

const actionsButton = () =>
  screen.getByRole("button", { name: "Actions for /media" });

/** Completes the followed job, so its dialog can close; `counts` fill its summary. */
async function complete(
  scan: { status: ScanStatus },
  counts: Parameters<typeof scanSummary>[0] = {},
) {
  scan.status = {
    ...scan.status,
    phase: "completed",
    summary: scanSummary(counts),
  };
  await advance(1_000);
}

it.each([
  { action: "Scan", kind: "scan" as const },
  { action: "Scan new files", kind: "new_files" as const },
  { action: "Look up on TMDB", kind: "retry" as const },
])(
  "returns focus to the root's menu when $action's dialog closes, by OK or Escape",
  async ({ action, kind }) => {
    const root = scannedRoot();
    const { api, scan } = renderScanLibrary(
      [{ ...root, matchCounts: { ...root.matchCounts, notLookedUp: 1 } }],
      scanStatus({ kind }),
    );
    api.handle(
      "/metadata/lookup-retries",
      () => api.response(scan.status, 202),
      "POST",
    );
    await advance();
    for (const [id, close] of [
      ["ok", () => fireEvent.click(screen.getByRole("button", { name: "OK" }))],
      [
        "escape",
        () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      ],
    ] as const) {
      scan.status = scanStatus({ id, kind });
      api.reply(SCAN_PATH, scan.status, "POST", 202);
      chooseRootAction(action);
      await advance();
      await complete(scan);
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(actionsButton());
      await advance();
      expect(document.activeElement).toBe(actionsButton());
    }
  },
);

it("returns focus to the root's menu when its first scan took the row's Scan button away", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  await advance();
  const button = screen.getByRole("button", { name: "Scan /media" });
  button.focus();
  fireEvent.click(button);
  await advance();
  await complete(scan);
  api.reply("/media-roots", [scannedRoot()]);
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  await advance();

  expect(screen.queryByRole("button", { name: "Scan /media" })).toBeNull();
  expect(document.activeElement).toBe(actionsButton());
});

it("returns focus to the root's menu when the row's Scan button went before the dialog closed", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  await advance();
  const button = screen.getByRole("button", { name: "Scan /media" });
  button.focus();
  fireEvent.click(button);
  await advance();
  api.reply("/media-roots", [scannedRoot()]);
  await complete(scan);
  // The list is read again behind the dialog, as when the window is refreshed.
  fireEvent.click(screen.getByText("Refresh"));
  await advance();
  expect(button.isConnected).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "OK" }));

  expect(document.activeElement).toBe(actionsButton());
  await advance();
  expect(document.activeElement).toBe(actionsButton());
});

it("returns focus to the media roots list when the scanned root is gone", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  await startScan();
  await complete(scan);
  api.reply("/media-roots", []);
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  await advance();

  expect(document.activeElement).toBe(
    screen.getByRole("group", { name: "Media roots" }),
  );
});

it("returns focus to the root once the Review matches a scan opened closes", async () => {
  const { api, scan } = renderScanLibrary([mediaRoot()]);
  api.reply("/metadata/match-reviews", { steps: [] });
  await startScan();
  await complete(scan, { ambiguousCount: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Review matches…" }));
  await advance();
  const review = screen.getByRole("dialog");
  expect(review.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(review, { key: "Escape" });

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(actionsButton());
});

it("leaves focus alone on list refreshes after the one that follows the scan", async () => {
  const { scan } = renderScanLibrary([mediaRoot()]);
  await startScan();
  await complete(scan);
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  await advance();
  actionsButton().blur();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await advance();

  expect(document.activeElement).toBe(document.body);
});
