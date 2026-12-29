// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
const isSelected = (title: string) =>
  screen.getByLabelText<HTMLInputElement>(`Select ${title}`).checked;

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
    "Asked kraziTV to look for breaks in 2 files. Break Finder shows how far it is, and whether it is paused.";
  expect(await screen.findByText(done)).toBeTruthy();
  expect(api.requestsTo(REQUESTS).map(({ body }) => body)).toEqual([
    {
      kind: "items",
      mediaItemIds: adminFixtures.media.map(({ id }) => id),
    },
  ]);

  // They are out of the selection, so no later press or Delete… takes them
  // again; the answer stays until the next selection begins.
  expect(isSelected("Alpha")).toBe(false);
  expect(isSelected("Zulu")).toBe(false);
  expect(button().disabled).toBe(true);
  select("Zulu");
  expect(screen.queryByText(done)).toBeNull();
});

it.each([
  {
    fileCount: 1,
    says: "Asked kraziTV to look for breaks in 1 file. 1 file is left out: kraziTV looks for breaks only in shows and movies that the last media scan could find and read. Break Finder shows how far it is, and whether it is paused.",
  },
  {
    fileCount: 0,
    says: "None of the files you selected can be checked. kraziTV looks for breaks only in shows and movies that the last media scan could find and read.",
  },
])("says which files were left out ($fileCount taken)", async (answer) => {
  const api = await selectBoth();
  api.reply(REQUESTS, { fileCount: answer.fileCount }, "POST", 202);
  fireEvent.click(button());
  expect(await screen.findByText(answer.says)).toBeTruthy();
});

it("keeps a file ticked while the others were asked for", async () => {
  const api = await showMediaLibrary(adminFixtures.media);
  api.hold(REQUESTS, "POST");
  select("Alpha");
  fireEvent.click(button());
  select("Zulu");
  api.release(REQUESTS, { fileCount: 1 }, "POST", 202);
  expect(
    await screen.findByText(/^Asked kraziTV to look for breaks in 1 file\./),
  ).toBeTruthy();
  expect(isSelected("Alpha")).toBe(false);
  expect(isSelected("Zulu")).toBe(true);
});

it("keeps keyboard focus beside the button that the used-up selection turns off", async () => {
  const api = await selectBoth();
  api.reply(REQUESTS, { fileCount: 2 }, "POST", 202);
  button().focus();
  fireEvent.click(button());
  await waitFor(() => expect(button().disabled).toBe(true));
  expect(document.activeElement).toBe(
    screen.getByRole("group", { name: "Selected media" }),
  );
});

it("leaves focus where the owner moved it before the answer", async () => {
  const api = await selectBoth();
  api.hold(REQUESTS, "POST");
  button().focus();
  fireEvent.click(button());
  const search = screen.getByLabelText("Find media");
  search.focus();
  api.release(REQUESTS, { fileCount: 2 }, "POST", 202);
  await waitFor(() => expect(button().disabled).toBe(true));
  expect(document.activeElement).toBe(search);
});

it("says why a second press sends nothing while the first is under way", async () => {
  const api = await showMediaLibrary(adminFixtures.media);
  api.hold(REQUESTS, "POST");
  select("Alpha");
  fireEvent.click(button());
  select("Zulu");
  fireEvent.click(button());
  const wait =
    "kraziTV is still taking the files you asked for. Wait a moment, then press Find breaks again for any others.";
  expect(screen.getByText(wait)).toBeTruthy();
  expect(api.requestsTo(REQUESTS)).toHaveLength(1);

  api.release(REQUESTS, { fileCount: 1 }, "POST", 202);
  await waitFor(() => expect(screen.queryByText(wait)).toBeNull());
  fireEvent.click(button());
  expect(api.requestsTo(REQUESTS)[1].body).toEqual({
    kind: "items",
    mediaItemIds: [adminFixtures.media.find((m) => m.title === "Zulu")?.id],
  });
});

it("says a refusal even when the selection changed meanwhile, and keeps the selection", async () => {
  const api = await showMediaLibrary(adminFixtures.media);
  api.hold(REQUESTS, "POST");
  select("Alpha");
  fireEvent.click(button());
  select("Zulu");
  api.release(
    REQUESTS,
    { error: { code: "schedule_busy", message: "busy" } },
    "POST",
    503,
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "kraziTV is busy saving another change. Try again in a moment.",
  );
  expect(isSelected("Alpha")).toBe(true);
  expect(isSelected("Zulu")).toBe(true);
  select("Zulu");
  expect(screen.queryByRole("alert")).toBeNull();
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
  expect(isSelected("Alpha")).toBe(true);
  expect(isSelected("Zulu")).toBe(true);
});
