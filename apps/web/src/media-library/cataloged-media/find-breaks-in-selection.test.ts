// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { adminFixtures } from "../../testing/admin-fixtures.js";
import { showMediaLibrary } from "../../testing/media-library-actions.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REQUESTS = "/break-scan/requests";
const button = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Find breaks" });
const select = (title: string) =>
  fireEvent.click(screen.getByLabelText(`Select ${title}`));

/** Media Library with both fixture files selected. */
async function selectBoth() {
  const api = await showMediaLibrary(adminFixtures.media);
  expect(button().disabled).toBe(true);
  select("Alpha");
  select("Zulu");
  return api;
}

it("asks for exactly the selected files, with no question first", async () => {
  const api = await selectBoth();
  api.reply(REQUESTS, { fileCount: 2 }, "POST", 202);
  fireEvent.click(button());
  expect(screen.queryByRole("dialog")).toBeNull();

  const done =
    "Asked kraziTV to look for breaks in 2 files. Break Finder shows how far it is.";
  expect(await screen.findByText(done)).toBeTruthy();
  expect(api.requestsTo(REQUESTS).map(({ body }) => body)).toEqual([
    {
      kind: "items",
      mediaItemIds: adminFixtures.media.map(({ id }) => id),
    },
  ]);

  // The selection stays, and changing it retires what was said of it.
  expect(button().disabled).toBe(false);
  select("Zulu");
  expect(screen.queryByText(done)).toBeNull();
});

it.each([
  {
    fileCount: 1,
    says: "Asked kraziTV to look for breaks in 1 file. 1 file couldn't be found or read by the last media scan, so it is left out. Break Finder shows how far it is.",
  },
  {
    fileCount: 0,
    says: "The last media scan couldn't find or read the files you selected, so they can't be checked for breaks.",
  },
])("says which files were left out ($fileCount taken)", async (answer) => {
  const api = await selectBoth();
  api.reply(REQUESTS, { fileCount: answer.fileCount }, "POST", 202);
  fireEvent.click(button());
  expect(await screen.findByText(answer.says)).toBeTruthy();
});

it("sends one request however often it is pressed", async () => {
  const api = await selectBoth();
  api.hold(REQUESTS, "POST");
  fireEvent.click(button());
  fireEvent.click(button());
  expect(api.requestsTo(REQUESTS)).toHaveLength(1);
});

it("says what to do when a selected file was deleted meanwhile", async () => {
  const api = await selectBoth();
  api.reply(
    REQUESTS,
    { error: { code: "media_item_not_found", message: "gone" } },
    "POST",
    400,
  );
  fireEvent.click(button());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Some of the selected files are no longer in the catalog. Clear the selection, click Refresh, and select them again.",
  );
});
