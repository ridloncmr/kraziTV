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
import { adminFixtures } from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { chooseOption, chosenOption } from "../../testing/choose-option.js";
import { mediaRoot } from "../../testing/scan-fixtures.js";
import { MediaLibraryApp } from "../media-library-app.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FOLDER_WRITE = "/media-items/folder/clip-type";
const FILES_WRITE = "/media-items/clip-types/batch";

/** Media Library over one root of 1,200 commercials and the two fixture files. */
async function showLibrary() {
  const api = new BrowserApi();
  api.reply("/media-roots", [
    mediaRoot({
      clipType: "commercial",
      matchCounts: { ...mediaRoot().matchCounts, items: 1200 },
    }),
  ]);
  api.reply("/media-items", { items: adminFixtures.media, total: 2 });
  vi.stubGlobal("fetch", api.fetch);
  const onMediaRootsChanged = vi.fn();
  render(
    createElement(MediaLibraryApp, {
      visible: true,
      openProgram: vi.fn(),
      onMediaRootsChanged,
    }),
  );
  await screen.findByText("Alpha");
  return { api, onMediaRootsChanged };
}

/** Opens the root's type dialog from its menu. */
async function openRootType() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Actions for /media" }),
  );
  fireEvent.click(
    screen.getByRole("menuitem", { name: "What's in this folder…" }),
  );
  return within(screen.getByRole("dialog", { name: "What's in this folder" }));
}

/** Says, in either dialog, that a type can take a file off the air. */
const SKIPPED =
  "Commercials, filler, and other files made for breaks are skipped on the air when an automatic collection picked them up by itself.";

const isTicked = (title: string) =>
  screen.getByLabelText<HTMLInputElement>(`Select ${title}`).checked;

const typeButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Type…" });

/** Selects files by title and opens their type dialog. */
function openFileTypes(...titles: string[]) {
  for (const title of titles)
    fireEvent.click(screen.getByLabelText(`Select ${title}`));
  // A real click focuses the button; fireEvent does not.
  typeButton().focus();
  fireEvent.click(typeButton());
  return within(screen.getByRole("dialog", { name: "Type" }));
}

type Dialog = ReturnType<typeof openFileTypes>;
const typeField = (dialog: Dialog) =>
  dialog.getByLabelText<HTMLSelectElement>("Type");
const ok = (dialog: Dialog) =>
  dialog.getByRole<HTMLButtonElement>("button", { name: "OK" });

it("sets a media root's type, starting at the type it has", async () => {
  const { api, onMediaRootsChanged } = await showLibrary();
  api.reply(FOLDER_WRITE, { changedItemCount: 1150 }, "PUT");
  const row = (await screen.findByText("/media")).closest("tr")!;
  expect(within(row).getByText("Commercial")).toBeTruthy();

  const dialog = await openRootType();
  expect(chosenOption(typeField(dialog))).toBe("Commercial");
  expect(
    within(typeField(dialog))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual([
    "Show",
    "Commercial",
    "Filler",
    "Promo",
    "Bumper",
    "Station ID",
    "Infomercial",
  ]);
  expect(dialog.getByText(/^Reaches the 1,200 files in it/)).toBeTruthy();
  expect(
    dialog.getByText(/not looked up on TMDB\. Files kraziTV scans here later/),
  ).toBeTruthy();
  expect(dialog.getByText(SKIPPED)).toBeTruthy();
  chooseOption(typeField(dialog), "Station ID");
  api.reply("/media-roots", [mediaRoot({ clipType: "station_id" })]);
  fireEvent.click(ok(dialog));

  await screen.findByText(
    "Set /media to Station ID. 1,150 files changed type.",
  );
  await within(row).findByText("Station ID");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.requestsTo(FOLDER_WRITE)[0].body).toEqual({
    mediaRootId: "root",
    path: "/media",
    clipType: "station_id",
  });
  expect(onMediaRootsChanged).toHaveBeenCalledOnce();
});

it("sets the selected files' type once one is chosen, then clears the selection", async () => {
  const { api } = await showLibrary();
  api.reply(FILES_WRITE, { changedItemCount: 1 }, "POST");
  expect(typeButton().disabled).toBe(true);

  const dialog = openFileTypes("Alpha", "Zulu");
  expect(
    dialog.getByText("Sets the type of the 2 files you selected."),
  ).toBeTruthy();
  expect(dialog.getByText(SKIPPED)).toBeTruthy();
  expect(ok(dialog).disabled).toBe(true);
  chooseOption(typeField(dialog), "Promo");
  api.reply("/media-items", {
    items: adminFixtures.media.map((item) => ({ ...item, clipType: "promo" })),
    total: 2,
  });
  fireEvent.click(ok(dialog));

  await screen.findByText("Set 2 files to Promo. 1 file changed type.");
  expect(await screen.findAllByText("Promo")).toHaveLength(2);
  expect(api.requestsTo(FILES_WRITE)[0].body).toEqual({
    mediaItemIds: ["z", "a"],
    clipType: "promo",
  });
  expect(isTicked("Alpha")).toBe(false);
  expect(typeButton().disabled).toBe(true);
});

it("sends only the second batch when files are typed in two goes", async () => {
  const { api } = await showLibrary();
  api.reply(FILES_WRITE, { changedItemCount: 1 }, "POST");
  for (const [title, type] of [
    ["Alpha", "Commercial"],
    ["Zulu", "Bumper"],
  ]) {
    const dialog = openFileTypes(title);
    chooseOption(typeField(dialog), type);
    fireEvent.click(ok(dialog));
    await screen.findByText(`Set 1 file to ${type}. 1 file changed type.`);
    // Type… cannot take focus back with nothing selected, so its group does,
    // which under load is only after the words above are on screen.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("group", { name: "Selected media" }),
      ),
    );
  }
  expect(api.requestsTo(FILES_WRITE).map((request) => request.body)).toEqual([
    { mediaItemIds: ["z"], clipType: "commercial" },
    { mediaItemIds: ["a"], clipType: "bumper" },
  ]);
});

it("keeps the selected files when a folder's type is saved", async () => {
  const { api } = await showLibrary();
  api.reply(FOLDER_WRITE, { changedItemCount: 0 }, "PUT");
  fireEvent.click(screen.getByLabelText("Select Alpha"));

  const dialog = await openRootType();
  chooseOption(typeField(dialog), "Filler");
  fireEvent.click(ok(dialog));

  await screen.findByText("Set /media to Filler. No file changed type.");
  expect(isTicked("Alpha")).toBe(true);
});

it("stores nothing on a folder when OK is clicked with its type unchanged", async () => {
  const { api } = await showLibrary();

  const dialog = await openRootType();
  chooseOption(typeField(dialog), "Filler");
  chooseOption(typeField(dialog), "Commercial");
  fireEvent.click(ok(dialog));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.requestsTo(FOLDER_WRITE)).toEqual([]);
});

it("gives focus back to the folder's menu button on Escape", async () => {
  await showLibrary();
  await openRootType();

  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Actions for /media" }),
  );
});

it("clears a file's own type for Same as folder", async () => {
  const { api } = await showLibrary();
  api.reply(FILES_WRITE, { changedItemCount: 0 }, "POST");

  const dialog = openFileTypes("Alpha");
  chooseOption(typeField(dialog), "Same as folder");
  fireEvent.click(ok(dialog));

  await screen.findByText(
    "Set 1 file to the same type as its folder. No file changed type.",
  );
  expect(api.requestsTo(FILES_WRITE)[0].body).toEqual({
    mediaItemIds: ["z"],
    clipType: null,
  });
});

it.each([
  {
    code: "schedule_busy",
    words: "kraziTV is busy saving another change. Try again in a moment.",
  },
  {
    code: "folder_not_found",
    words:
      "This folder is no longer in the catalog. Close this and click Refresh.",
  },
])(
  "stays open with its choice when a folder's write fails: $code",
  async ({ code, words }) => {
    const { api } = await showLibrary();
    api.reply(
      FOLDER_WRITE,
      { error: { code, message: "for logs" } },
      "PUT",
      503,
    );

    const dialog = await openRootType();
    chooseOption(typeField(dialog), "Bumper");
    fireEvent.click(ok(dialog));

    await waitFor(() =>
      expect(dialog.getByRole("alert").textContent).toBe(words),
    );
    expect(chosenOption(typeField(dialog))).toBe("Bumper");
    expect(ok(dialog).disabled).toBe(false);
  },
);

it("says what to do when a selected file has left the catalog", async () => {
  const { api } = await showLibrary();
  api.reply(
    FILES_WRITE,
    { error: { code: "media_item_not_found", message: "for logs" } },
    "POST",
    400,
  );

  const dialog = openFileTypes("Alpha");
  chooseOption(typeField(dialog), "Filler");
  fireEvent.click(ok(dialog));

  await waitFor(() =>
    expect(dialog.getByRole("alert").textContent).toBe(
      "Some of the selected files are no longer in the catalog. Close this, clear the selection, and select them again.",
    ),
  );
  expect(isTicked("Alpha")).toBe(true);
});
