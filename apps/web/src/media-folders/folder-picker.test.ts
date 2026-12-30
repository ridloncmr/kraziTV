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
import type { ProgramId } from "../desktop/contracts.js";
import { BrowserApi } from "../testing/browser-api.js";
import { mediaRoot } from "../testing/scan-fixtures.js";
import { FolderPicker, type PickedFolder } from "./folder-picker.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROOT = mediaRoot({
  matchCounts: { ...mediaRoot().matchCounts, items: 9 },
});
const ADS = {
  name: "Ads",
  path: "/media/Ads",
  itemCount: 9,
  clipType: "show" as const,
};
const LEVEL = "/media-items/folder";

/** The picker over `roots`, whose first holds Ads. */
function showPicker(roots = [ROOT]) {
  const api = new BrowserApi();
  api.reply("/media-roots", roots);
  api.reply(LEVEL, { folders: [ADS], items: [], total: 1 });
  vi.stubGlobal("fetch", api.fetch);
  const onPick = vi.fn<(folder: PickedFolder) => void>();
  const openProgram = vi.fn<(id: ProgramId) => void>();
  render(createElement(FolderPicker, { visible: true, onPick, openProgram }));
  return { api, onPick, openProgram };
}

const openRoot = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "/media" }));

it("opens Media Library when there is no media root yet", async () => {
  const { openProgram } = showPicker([]);
  await screen.findByText("There are no media roots yet.");
  fireEvent.click(screen.getByRole("button", { name: "Open Media Library" }));
  expect(openProgram).toHaveBeenCalledExactlyOnceWith("media");
});

it("picks a folder with the names on the way to it", async () => {
  const { onPick } = showPicker();
  await openRoot();
  fireEvent.click(
    await screen.findByRole("button", { name: "Make a collection from Ads" }),
  );
  expect(onPick).toHaveBeenCalledExactlyOnceWith({
    ...ADS,
    mediaRootId: "root",
    trail: ["/media", "Ads"],
  });
});

it("neither opens nor picks a row of the level being replaced", async () => {
  const { api, onPick } = showPicker();
  await openRoot();
  const row = await screen.findByRole("button", { name: "Ads" });
  api.hold(LEVEL);
  fireEvent.click(row);
  fireEvent.click(row);
  const make = screen.getByRole<HTMLButtonElement>("button", {
    name: "Make a collection from Ads",
  });
  expect(make.disabled).toBe(true);
  await waitFor(() => expect(api.requestsTo(LEVEL)).toHaveLength(2));
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(onPick).not.toHaveBeenCalled();
});

it.each([
  [
    "folder_not_found",
    404,
    "This media root has no cataloged files yet. Scan it to look for some.",
    0,
  ],
  ["internal_error", 500, /^kraziTV hit a problem/, 1],
] as const)(
  "says why a folder lists nothing: %s",
  async (code, status, words, alerts) => {
    const { api } = showPicker();
    api.reply(LEVEL, { error: { code, message: "for logs" } }, "GET", status);
    await openRoot();
    await screen.findByText(words);
    expect(screen.queryAllByRole("alert")).toHaveLength(alerts);
    expect(screen.queryByRole("table")).toBeNull();
  },
);
