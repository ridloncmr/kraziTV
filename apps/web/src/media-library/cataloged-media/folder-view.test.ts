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
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefreshScope } from "../../http/resources/refresh-scope.js";
import { adminFixtures } from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { chooseOption, chosenOption } from "../../testing/choose-option.js";
import { mediaRoot } from "../../testing/scan-fixtures.js";
import { MediaLibraryApp } from "../media-library-app.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const [ALPHA, ZULU] = adminFixtures.media;
const TV = "/media/TV Shows";
const WEEDS = `${TV}/Weeds`;

// What each folder holds, as the server would answer it.
const LEVELS: Record<string, unknown> = {
  "/media": {
    folders: [
      { name: "TV Shows", path: TV, itemCount: 1234, clipType: "show" },
    ],
    items: [ALPHA],
    total: 2,
  },
  [TV]: {
    folders: [{ name: "Weeds", path: WEEDS, itemCount: 1, clipType: "show" }],
    items: [],
    total: 1,
  },
  [WEEDS]: { folders: [], items: [ZULU], total: 1 },
};

/** Renders Media Library over one root and the levels above, each other folder answering 404. */
async function showLibrary() {
  const api = new BrowserApi();
  api.reply("/media-roots", [
    mediaRoot({
      matchCounts: {
        items: 1235,
        shows: 1235,
        matched: 0,
        needsChoice: 0,
        notLookedUp: 0,
        failedLookups: 0,
      },
    }),
  ]);
  api.reply("/media-items", { items: adminFixtures.media, total: 2 });
  api.handle("/media-items/folder", ({ query }) => {
    const level = LEVELS[query.get("path") ?? ""];
    return level
      ? api.response(level)
      : refusal(api, "folder_not_found", "No cataloged file is in this folder");
  });
  vi.stubGlobal("fetch", api.fetch);
  render(
    // The window's scope, which the toolbar's Refresh reloads.
    createElement(RefreshScope, {
      active: true,
      children: createElement(MediaLibraryApp, {
        visible: true,
        openProgram: vi.fn(),
        onMediaRootsChanged: vi.fn(),
      }),
    }),
  );
  await screen.findByText("Alpha");
  return api;
}

/** A 404 in the API's error envelope. */
function refusal(api: BrowserApi, code: string, message: string) {
  return api.response({ error: { code, message } }, 404);
}

/** Makes every later read of a path fail. */
function failReads(api: BrowserApi, path: string) {
  api.reply(
    path,
    { error: { code: "request_failed", message: "The read failed" } },
    "GET",
    500,
  );
}

/** Waits for the failure `failReads` causes to be shown. */
async function findReadFailure() {
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("The read failed"),
  );
}

const view = () => screen.getByLabelText<HTMLSelectElement>("View");
const path = () => screen.getByRole("navigation", { name: "Folder" });
const pathNames = () =>
  within(path())
    .getAllByRole("listitem")
    .map((part) => part.textContent);

/** Opens a folder, or a media root, from its row. */
async function openFolder(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

/** Goes from All files down to Weeds. */
async function openWeeds() {
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await openFolder("TV Shows");
  await openFolder("Weeds");
  await screen.findByText("Zulu");
}

/** Types into Find media. */
function search(text: string) {
  fireEvent.change(screen.getByLabelText("Find media"), {
    target: { value: text },
  });
}

it("names a folder's type in its row unless it is show", async () => {
  const api = await showLibrary();
  api.reply("/media-roots", [
    mediaRoot({ clipType: "commercial" }),
    mediaRoot({ id: "shows", path: "/shows" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const typeOf = async (name: string) =>
    (await screen.findByRole("button", { name }))
      .closest("tr")!
      .lastElementChild!.querySelector("span")!.textContent;

  chooseOption(view(), "Folders");
  expect(await typeOf("/shows")).toBe("");
  expect(await typeOf("/media")).toBe("Commercial");

  await openFolder("/media");
  expect(await typeOf("TV Shows")).toBe("");
  api.reply("/media-items/folder", {
    folders: [
      { name: "Idents", path: WEEDS, itemCount: 1, clipType: "station_id" },
    ],
    items: [],
    total: 1,
  });
  await openFolder("TV Shows");
  expect(await typeOf("Idents")).toBe("Station ID");
});

it("sets the type of a folder below the root from its menu, then shows it on the row", async () => {
  const api = await showLibrary();
  api.reply("/media-items/folder/clip-type", { changedItemCount: 1 }, "PUT");
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await openFolder("TV Shows");
  await screen.findByRole("button", { name: "Weeds" });

  fireEvent.click(
    screen.getByRole("button", { name: "Folder actions for Weeds" }),
  );
  fireEvent.click(
    screen.getByRole("menuitem", { name: "What's in this folder…" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "What's in this folder" }),
  );
  expect(dialog.getByText(WEEDS)).toBeTruthy();
  chooseOption(dialog.getByLabelText("Type"), "Filler");
  api.reply("/media-items/folder", {
    folders: [{ name: "Weeds", path: WEEDS, itemCount: 1, clipType: "filler" }],
    items: [],
    total: 1,
  });
  fireEvent.click(dialog.getByRole("button", { name: "OK" }));

  await screen.findByText(`Set ${WEEDS} to Filler. 1 file changed type.`);
  expect(api.requestsTo("/media-items/folder/clip-type")[0].body).toEqual({
    mediaRootId: "root",
    path: WEEDS,
    clipType: "filler",
  });
  const row = screen.getByRole("button", { name: "Weeds" }).closest("tr")!;
  await within(row).findByText("Filler");
});

it("starts at All files, listing every file without reading a folder", async () => {
  const api = await showLibrary();

  expect(chosenOption(view())).toBe("All files");
  expect(screen.getByText("Zulu")).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Folder" })).toBeNull();
  expect(api.requestsTo("/media-items/folder")).toEqual([]);
  const [first] = api.requestsTo("/media-items");
  expect(first.query.toString()).toBe("q=&limit=50&offset=0");
});

it("goes down from the media roots one level at a time, and back by the path", async () => {
  const api = await showLibrary();

  chooseOption(view(), "Folders");
  const rootRow = () =>
    screen.getByRole("button", { name: "/media" }).closest("tr")!;
  expect(rootRow().textContent).toContain("1,235 files");
  expect(screen.queryByText("Alpha")).toBeNull();
  expect(pathNames()).toEqual(["Media roots"]);

  await openFolder("/media");
  const shows = await screen.findByRole("button", { name: "TV Shows" });
  expect(shows.closest("tr")!.textContent).toContain("1,234 files");
  // A level's folders come before the files directly in it.
  expect(
    shows.compareDocumentPosition(screen.getByText("Alpha")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    Object.fromEntries(api.requestsTo("/media-items/folder")[0].query),
  ).toEqual({ mediaRootId: "root", path: "/media", limit: "50", offset: "0" });

  await openFolder("TV Shows");
  const weeds = await screen.findByRole("button", { name: "Weeds" });
  expect(weeds.closest("tr")!.textContent).toMatch(/1 file(?!s)/);
  expect(pathNames()).toEqual(["Media roots", "/media", "TV Shows"]);
  // The row that had focus is gone, so the path keeps the keyboard in the list.
  expect(document.activeElement).toBe(path());

  fireEvent.click(within(path()).getByRole("button", { name: "/media" }));
  await screen.findByRole("button", { name: "TV Shows" });
  expect(pathNames()).toEqual(["Media roots", "/media"]);

  fireEvent.click(within(path()).getByRole("button", { name: "Media roots" }));
  expect(rootRow().textContent).toContain("1,235 files");
  expect(pathNames()).toEqual(["Media roots"]);
});

it("searches at every level below the open folder, and returns to it when cleared", async () => {
  const api = await showLibrary();
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await openFolder("TV Shows");
  await screen.findByRole("button", { name: "Weeds" });

  api.reply("/media-items", { items: [ZULU], total: 1 });
  search("zulu");
  await screen.findByText("Zulu");
  expect(screen.queryByRole("button", { name: "Weeds" })).toBeNull();
  const query = api.requestsTo("/media-items").at(-1)!.query;
  expect(query.get("folderRootId")).toBe("root");
  expect(query.get("folderPath")).toBe(TV);
  expect(query.get("q")).toBe("zulu");
  expect(pathNames()).toEqual(["Media roots", "/media", "TV Shows"]);

  search("");
  await screen.findByRole("button", { name: "Weeds" });
  expect(screen.queryByText("Zulu")).toBeNull();
});

it("says nothing about the catalog from a cleared search until every file is read", async () => {
  const api = await showLibrary();
  api.reply("/media-items", { items: [], total: 0 });
  search("nothing");
  await screen.findByText("No cataloged media matches this search.");

  api.hold("/media-items");
  const reads = api.requestsTo("/media-items").length;
  search("");
  // Before the pause that settles the search, and then while the page is read.
  expect(screen.queryByText(/The catalog is empty/)).toBeNull();
  await waitFor(() =>
    expect(api.requestsTo("/media-items")).toHaveLength(reads + 1),
  );
  expect(screen.queryByText(/The catalog is empty/)).toBeNull();

  // The answer may say it: here nothing is there at all.
  await act(async () => {
    api.release("/media-items", { items: [], total: 0 });
  });
  await screen.findByText(/^The catalog is empty/);
});

it("filters below the open folder, and returns to it when cleared", async () => {
  const api = await showLibrary();
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await screen.findByRole("button", { name: "TV Shows" });

  api.reply("/media-items", { items: [], total: 0 });
  fireEvent.click(screen.getByRole("button", { name: "Filter…" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Missing" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await screen.findByText(
    "No cataloged media in this folder matches these filters.",
  );
  const query = api.requestsTo("/media-items").at(-1)!.query;
  expect(query.get("folderPath")).toBe("/media");
  expect(query.get("status")).toBe("missing");

  fireEvent.click(screen.getByRole("button", { name: "Filter (1)…" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await screen.findByRole("button", { name: "TV Shows" });
});

it("pages a level from its folders into its files", async () => {
  const api = await showLibrary();
  api.handle("/media-items/folder", ({ query }) =>
    api.response(
      query.get("offset") === "0"
        ? { ...(LEVELS["/media"] as object), items: [], total: 51 }
        : { folders: [], items: [ZULU], total: 51 },
    ),
  );
  chooseOption(view(), "Folders");
  await openFolder("/media");

  await screen.findByText("1–50 of 51");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Zulu");
  expect(screen.getByText("51–51 of 51")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "TV Shows" })).toBeNull();

  // Another level starts at its own first page.
  fireEvent.click(within(path()).getByRole("button", { name: "Media roots" }));
  await openFolder("/media");
  await screen.findByText("1–50 of 51");
});

describe("Find breaks… in a folder's menu", () => {
  const REQUESTS = "/break-scan/requests";
  const PREVIEW = `${REQUESTS}/preview`;

  /** Shows the media roots as folders, on a server that counts 12 files in any. */
  async function showCounted() {
    const api = await showLibrary();
    api.reply(
      PREVIEW,
      { fileCount: 12, chapterMarkFileCount: 3, unreadChapterFileCount: 0 },
      "POST",
    );
    chooseOption(view(), "Folders");
    return api;
  }

  /** Opens a folder's menu in the level on screen, and gives its command. */
  async function findCommand(name: string) {
    fireEvent.click(
      await screen.findByRole("button", { name: `Folder actions for ${name}` }),
    );
    return screen.getByRole<HTMLButtonElement>("menuitem", {
      name: "Find breaks…",
    });
  }

  /** Opens the question for a folder, and waits until its files are counted. */
  async function openQuestion(name: string) {
    fireEvent.click(await findCommand(name));
    const element = await screen.findByRole("dialog", { name: "Find breaks" });
    const dialog = within(element);
    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Find breaks",
    });
    await waitFor(() => expect(confirm.disabled).toBe(false));
    return { element, dialog, confirm };
  }

  it("asks first, then asks for the folder by its path, with the box as ticked", async () => {
    const api = await showCounted();
    api.reply(REQUESTS, { fileCount: 15 }, "POST", 202);
    await openFolder("/media");
    await openFolder("TV Shows");
    const { element, dialog, confirm } = await openQuestion("Weeds");
    expect(element.textContent).toContain(WEEDS);
    expect(element.textContent).toContain("12 files are left to check.");
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(confirm);

    await screen.findByText(
      "Asked kraziTV to look for breaks in 15 files. Break Finder shows how far it is, and whether it is paused.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    const files = { kind: "folder", folderRootId: "root", folderPath: WEEDS };
    expect(api.requestsTo(PREVIEW)[0].body).toEqual(files);
    expect(api.requestsTo(REQUESTS).map(({ body }) => body)).toEqual([
      { ...files, includesChapterMarks: true },
    ]);
  });

  it("stays open and says why when the folder's files are gone", async () => {
    const api = await showCounted();
    api.handle(
      REQUESTS,
      () => refusal(api, "folder_not_found", "raw words"),
      "POST",
    );
    await openFolder("/media");
    const { dialog, confirm } = await openQuestion("TV Shows");
    fireEvent.click(confirm);
    expect((await dialog.findByRole("alert")).textContent).toBe(
      "This folder has no cataloged files any more.",
    );
  });

  it("is off for a media root with no cataloged files", async () => {
    const api = await showCounted();
    api.reply("/media-roots", [
      mediaRoot({ matchCounts: { ...mediaRoot().matchCounts, items: 0 } }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText("0 files");
    expect((await findCommand("/media")).disabled).toBe(true);
  });
});

it("keeps the selection and the open folder through All files", async () => {
  await showLibrary();
  await openWeeds();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Zulu" }));

  fireEvent.click(within(path()).getByRole("button", { name: "TV Shows" }));
  await screen.findByRole("button", { name: "Weeds" });
  const remove = within(
    screen.getByRole("group", { name: "Selected media" }),
  ).getByRole<HTMLButtonElement>("button", { name: "Delete…" });
  expect(remove.disabled).toBe(false);

  chooseOption(view(), "All files");
  await screen.findByText("Alpha");
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Select Zulu" })
      .checked,
  ).toBe(true);

  chooseOption(view(), "Folders");
  await screen.findByRole("button", { name: "Weeds" });
  expect(pathNames()).toEqual(["Media roots", "/media", "TV Shows"]);
});

it("opens a folder once when its row is clicked again while the level loads", async () => {
  const api = await showLibrary();
  chooseOption(view(), "Folders");
  await openFolder("/media");
  const shows = await screen.findByRole("button", { name: "TV Shows" });

  api.hold("/media-items/folder");
  fireEvent.click(shows);
  fireEvent.click(shows);
  expect(pathNames()).toEqual(["Media roots", "/media", "TV Shows"]);

  await act(async () => api.release("/media-items/folder", LEVELS[TV]));
  // The second half of a double-click lands on the row that replaced it.
  fireEvent.click(screen.getByRole("button", { name: "Weeds" }), { detail: 2 });
  expect(pathNames()).toEqual(["Media roots", "/media", "TV Shows"]);
});

it("ticks and opens nothing with the second click of the double-click that opened a level", async () => {
  await showLibrary();
  chooseOption(view(), "Folders");
  fireEvent.click(screen.getByRole("button", { name: "/media" }), {
    detail: 1,
  });
  const title = await screen.findByText("Alpha");
  const box = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Select Alpha",
  });

  fireEvent.click(title, { detail: 2 });
  expect(box.checked).toBe(false);
  fireEvent.click(box, { detail: 2 });
  expect(box.checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Details for Alpha" }), {
    detail: 2,
  });
  expect(screen.queryByRole("dialog")).toBeNull();

  // The next click is a new one, and a quick second click on it counts too.
  fireEvent.click(title, { detail: 1 });
  expect(box.checked).toBe(true);
  fireEvent.click(title, { detail: 2 });
  expect(box.checked).toBe(false);
});

it("ticks nothing when an impatient double-click begins before the level answers", async () => {
  const api = await showLibrary();
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await openFolder("TV Shows");
  const weeds = await screen.findByRole("button", { name: "Weeds" });

  api.hold("/media-items/folder");
  fireEvent.click(weeds, { detail: 1 });
  fireEvent.click(weeds, { detail: 1 });
  await act(async () => api.release("/media-items/folder", LEVELS[WEEDS]));
  fireEvent.click(screen.getByText("Zulu"), { detail: 2 });
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Select Zulu" })
      .checked,
  ).toBe(false);
});

it("takes a quick second click on a file in All files", async () => {
  await showLibrary();
  const box = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Select Alpha",
  });
  fireEvent.click(screen.getByText("Alpha"), { detail: 1 });
  expect(box.checked).toBe(true);
  fireEvent.click(screen.getByText("Alpha"), { detail: 2 });
  expect(box.checked).toBe(false);
});

it("words an empty media root, an emptied folder, and a deleted root by what was opened", async () => {
  const api = await showLibrary();
  const answer = (code: string) =>
    api.handle("/media-items/folder", () => refusal(api, code, "raw words"));
  answer("folder_not_found");
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await screen.findByText(
    "This media root has no cataloged files yet. Scan it to look for some.",
  );
  expect(screen.queryByRole("alert")).toBeNull();

  api.reply("/media-items/folder", LEVELS["/media"]);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("button", { name: "TV Shows" });
  answer("folder_not_found");
  await openFolder("TV Shows");
  await screen.findByText(
    "This folder has no cataloged files any more. Choose a folder in the path above to go back.",
  );

  answer("media_root_not_found");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText(
    "This media root was deleted from kraziTV. Choose Media roots above to see the others.",
  );
  expect(screen.queryByText("raw words")).toBeNull();
});

it("shows a failed read as an error, never the rows of the folder just left", async () => {
  const api = await showLibrary();
  chooseOption(view(), "Folders");
  await openFolder("/media");
  await screen.findByRole("button", { name: "TV Shows" });

  failReads(api, "/media-items/folder");
  await openFolder("TV Shows");
  await findReadFailure();
  expect(screen.queryByText("Alpha")).toBeNull();
});

it("never lists the open folder's files under All files when that read fails", async () => {
  const api = await showLibrary();
  await openWeeds();

  failReads(api, "/media-items");
  chooseOption(view(), "All files");
  expect(screen.queryByText("Zulu")).toBeNull();
  await findReadFailure();
  expect(screen.queryByText("Zulu")).toBeNull();
  expect(
    screen.getByRole("heading", { name: /Cataloged media/ }).textContent,
  ).toBe("Cataloged media");
});

it("never lists a folder's search matches under All files when that read fails", async () => {
  const api = await showLibrary();
  await openWeeds();
  api.reply("/media-items", { items: [ZULU], total: 1 });
  search("zulu");
  await waitFor(() =>
    expect(api.requestsTo("/media-items").at(-1)!.query.get("q")).toBe("zulu"),
  );
  await screen.findByText("Zulu");

  failReads(api, "/media-items");
  chooseOption(view(), "All files");
  await findReadFailure();
  expect(screen.queryByText("Zulu")).toBeNull();
});

it("keeps the last page of All files when the next one fails", async () => {
  const api = await showLibrary();
  api.reply("/media-items", { items: [ALPHA], total: 51 });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("1–50 of 51");

  failReads(api, "/media-items");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await findReadFailure();
  expect(screen.getByText("Alpha")).toBeTruthy();
});
