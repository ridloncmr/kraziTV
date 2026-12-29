// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CollectionEditor } from "../../collections/editor/collection-editor.js";
import type { AskedFilesCount } from "../../http/contracts/break-scan.js";
import { MediaLibraryApp } from "../../media-library/media-library-app.js";
import { adminFixtures } from "../../testing/admin-fixtures.js";
import { breakScanStatus } from "../../testing/break-scan-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { serveCollection } from "../../testing/collection-api.js";
import { mediaRoot } from "../../testing/scan-fixtures.js";
import { BreakFinderApp } from "../break-finder-app.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REQUESTS = "/break-scan/requests";
const PREVIEW = `${REQUESTS}/preview`;
const [collection] = adminFixtures.collections;

/** Clicks a button once it is there. */
async function press(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

/** Every place that asks first: how to get to its question, and what it asks for. */
const PLACES = [
  {
    place: "a media root's menu",
    title: "Find breaks",
    files: { kind: "media_root", mediaRootId: "root" },
    named: "/media",
    done: "Asked kraziTV to look for breaks in 340 files. Break Finder shows how far it is, and whether it is paused.",
    show: (api: BrowserApi) => {
      api.reply("/media-roots", [
        mediaRoot({ matchCounts: { ...mediaRoot().matchCounts, items: 340 } }),
      ]);
      api.reply("/media-items", { items: [], total: 0 });
      render(
        createElement(MediaLibraryApp, {
          visible: true,
          openProgram: vi.fn(),
          onMediaRootsChanged: vi.fn(),
        }),
      );
    },
    open: async () => {
      await press("Actions for /media");
      fireEvent.click(screen.getByRole("menuitem", { name: "Find breaks…" }));
    },
  },
  {
    place: "Collection Properties",
    title: "Find breaks",
    files: { kind: "collection", mediaCollectionId: collection.id },
    named: collection.name,
    done: "Asked kraziTV to look for breaks in 340 files. Break Finder shows how far it is, and whether it is paused.",
    show: (api: BrowserApi) => {
      serveCollection(api, collection.id, ["a"]);
      render(
        createElement(CollectionEditor, {
          collection,
          visible: true,
          changed: vi.fn(),
          deleted: vi.fn(),
          onDirtyChange: vi.fn(),
          openProgram: vi.fn(),
        }),
      );
    },
    open: () => press("Find breaks…"),
  },
  {
    place: "Break Finder",
    title: "Check the whole library",
    files: { kind: "library" },
    named: "every show and movie in your library",
    done: "Asked kraziTV to look for breaks in 340 files.",
    show: (api: BrowserApi) => {
      api.reply("/break-scan", breakScanStatus());
      api.reply("/break-scan/files", { items: [], total: 0 });
      render(createElement(BreakFinderApp, { visible: true }));
    },
    open: () => press("Check the whole library…"),
  },
];
const LIBRARY = PLACES[2];

/** Shows one place on a server that counts `count`, and returns how to open its question. */
function showPlace(
  { title, show, open }: (typeof PLACES)[number],
  count: Partial<AskedFilesCount> = {},
) {
  const api = new BrowserApi();
  api.reply(
    PREVIEW,
    {
      fileCount: 340,
      chapterMarkFileCount: 12,
      unreadChapterFileCount: 0,
      ...count,
    },
    "POST",
  );
  api.reply(REQUESTS, { fileCount: 340 }, "POST", 202);
  vi.stubGlobal("fetch", api.fetch);
  show(api);
  return {
    api,
    openDialog: async () => {
      await open();
      const element = await screen.findByRole("dialog", { name: title });
      const dialog = within(element);
      return {
        element,
        box: dialog.getByRole<HTMLInputElement>("checkbox", {
          name: "Also check shows and movies that have chapter marks",
        }),
        confirm: dialog.getByRole<HTMLButtonElement>("button", { name: title }),
        cancel: dialog.getByRole("button", { name: "Cancel" }),
      };
    },
  };
}

it.each(PLACES)(
  "asks first in $place, unticked every time, and sends the box as ticked",
  async (place) => {
    const { api, openDialog } = showPlace(place);

    const first = await openDialog();
    expect(first.box.checked).toBe(false);
    expect(first.element.textContent).toContain(place.named);
    await waitFor(() =>
      expect(first.element.textContent).toContain(
        "340 files are left to check.",
      ),
    );
    expect(first.element.textContent).toContain(
      "Adds 12 files. They already have breaks, at the chapter marks.",
    );
    expect(api.requestsTo(PREVIEW)[0].body).toEqual(place.files);
    fireEvent.click(first.box);
    fireEvent.click(first.cancel);
    expect(api.requestsTo(REQUESTS)).toHaveLength(0);

    const second = await openDialog();
    expect(second.box.checked).toBe(false);
    await waitFor(() => expect(second.confirm.disabled).toBe(false));
    fireEvent.click(second.box);
    fireEvent.click(second.confirm);
    expect(await screen.findByText(place.done)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    const third = await openDialog();
    expect(third.box.checked).toBe(false);
    await waitFor(() => expect(third.confirm.disabled).toBe(false));
    fireEvent.click(third.confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.requestsTo(REQUESTS).map(({ body }) => body)).toEqual([
      { ...place.files, includesChapterMarks: true },
      { ...place.files, includesChapterMarks: false },
    ]);
  },
);

it.each([
  {
    count: { chapterMarkFileCount: 12, unreadChapterFileCount: 5 },
    says: "Adds at least 12 files. They already have breaks, at the chapter marks.",
  },
  {
    count: { chapterMarkFileCount: 1 },
    says: "Adds 1 file. It already has breaks, at the chapter marks.",
  },
  {
    count: { chapterMarkFileCount: 0, unreadChapterFileCount: 340 },
    says: "kraziTV hasn't looked for chapter marks in 340 of these files yet, so it can't say how many this adds.",
  },
  { count: { chapterMarkFileCount: 0 }, says: "Adds no files." },
])("says what ticking the box adds ($says)", async ({ count, says }) => {
  const { openDialog } = showPlace(LIBRARY, count);
  const { element } = await openDialog();
  await waitFor(() => expect(element.textContent).toContain(says));
  expect(element.textContent).not.toContain("at least 0");
});

it("asks for nothing before the files are counted", async () => {
  const { api, openDialog } = showPlace(LIBRARY);
  api.hold(PREVIEW, "POST");
  const { element, confirm } = await openDialog();
  expect(element.textContent).toContain("Counting files…");
  expect(confirm.disabled).toBe(true);
});

it("can only ask for files with chapter marks once the box is ticked, when no others are left", async () => {
  const { openDialog } = showPlace(LIBRARY, { fileCount: 0 });
  const { element, box, confirm } = await openDialog();
  await waitFor(() =>
    expect(element.textContent).toContain(
      "Only files that have chapter marks are left to check.",
    ),
  );
  expect(confirm.disabled).toBe(true);
  fireEvent.click(box);
  expect(confirm.disabled).toBe(false);
});

it("says that nothing is left to check, and cannot ask for it", async () => {
  const { openDialog } = showPlace(LIBRARY, {
    fileCount: 0,
    chapterMarkFileCount: 0,
  });
  const { element, box, confirm } = await openDialog();
  await waitFor(() =>
    expect(element.textContent).toContain(
      "Nothing is left to check. kraziTV looks for breaks only in shows and movies that the last media scan could find and read.",
    ),
  );
  fireEvent.click(box);
  expect(confirm.disabled).toBe(true);
});

it("stays open and says why when what was asked for is gone", async () => {
  const { api, openDialog } = showPlace(PLACES[1]);
  api.reply(
    REQUESTS,
    { error: { code: "media_collection_not_found", message: "gone" } },
    "POST",
    404,
  );
  const { element, confirm } = await openDialog();
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  expect((await within(element).findByRole("alert")).textContent).toBe(
    "This collection no longer exists.",
  );
});

it("stops counting and says why when the files could not be counted", async () => {
  const { api, openDialog } = showPlace(PLACES[1]);
  api.reply(
    PREVIEW,
    { error: { code: "media_collection_not_found", message: "gone" } },
    "POST",
    404,
  );
  const { element, confirm } = await openDialog();
  expect((await within(element).findByRole("alert")).textContent).toBe(
    "This collection no longer exists.",
  );
  expect(element.textContent).not.toContain("Counting files…");
  expect(confirm.disabled).toBe(true);
});

const BUSY = { error: { code: "schedule_busy", message: "busy" } };

it.each([
  {
    place: PLACES[1],
    earlier: "rename",
    fail: async (api: BrowserApi) => {
      api.reply(`/media-collections/${collection.id}`, BUSY, "PATCH", 503);
      await press("Rename");
    },
  },
  {
    place: LIBRARY,
    earlier: "pause",
    fail: async (api: BrowserApi) => {
      api.reply("/break-scan/pause", BUSY, "POST", 503);
      await press("Pause");
    },
  },
])(
  "retires the error of an earlier $earlier once it asks",
  async ({ place, fail }) => {
    const { api, openDialog } = showPlace(place);
    await fail(api);
    expect(await screen.findByRole("alert")).toBeTruthy();

    const { confirm } = await openDialog();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    expect(await screen.findByText(place.done)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("offers nothing for a media root with no cataloged files", async () => {
  const api = new BrowserApi();
  api.reply("/media-roots", [
    mediaRoot({ matchCounts: { ...mediaRoot().matchCounts, items: 0 } }),
  ]);
  api.reply("/media-items", { items: [], total: 0 });
  vi.stubGlobal("fetch", api.fetch);
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: vi.fn(),
      onMediaRootsChanged: vi.fn(),
    }),
  );
  await press("Actions for /media");
  expect(
    screen.getByRole<HTMLButtonElement>("menuitem", { name: "Find breaks…" })
      .disabled,
  ).toBe(true);
});

it("waits for a changed member list to be saved, since the saved one is checked", async () => {
  showPlace(PLACES[1]);
  const button = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Find breaks…",
  });
  expect(button.disabled).toBe(false);
  fireEvent.click(await screen.findByLabelText(/^Select member /));
  fireEvent.click(screen.getByRole("button", { name: "Remove selected (1)" }));
  expect(button.disabled).toBe(true);
  expect(button.title).toBe("Save or discard your changes first");
});
