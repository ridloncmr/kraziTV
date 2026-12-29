// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SuggestionGroup } from "../../http/contracts/clip-type-suggestions.js";
import { adminFixtures } from "../../testing/admin-fixtures.js";
import { showMediaLibrary } from "../../testing/media-library-actions.js";
import {
  serveSuggestions,
  suggestionGroup,
} from "../../testing/suggestion-api.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = "/media-items/clip-type-suggestions";
const ACCEPT = `${LIST}/accept`;
const DECLINE = `${LIST}/decline`;

/** A group as an answer names it. */
const ref = (folder: string, overrides = {}) => ({
  mediaRootId: "root",
  evidence: "folder_name",
  folder,
  startsTicked: true,
  ...overrides,
});

const SPECIALS = {
  evidence: "season_zero",
  startsTicked: false,
  clipType: "filler",
} as const;

const openButton = (count: string) =>
  screen.findByRole<HTMLButtonElement>("button", {
    name: `Review suggestions (${count})…`,
  });

/** Opens the dialog over these groups, from Media Library's button. */
async function openSuggestions(...groups: SuggestionGroup[]) {
  const api = await showMediaLibrary(adminFixtures.media, [], groups);
  const total = groups.reduce((sum, group) => sum + group.fileCount, 0);
  const button = await openButton(String(total));
  // A real click focuses the button; fireEvent does not.
  button.focus();
  fireEvent.click(button);
  const dialog = within(
    screen.getByRole("dialog", { name: "Review suggestions" }),
  );
  await dialog.findByRole("table");
  return { api, dialog };
}

type Dialog = Awaited<ReturnType<typeof openSuggestions>>["dialog"];
const tick = (dialog: Dialog, name: string | RegExp) =>
  dialog.getByRole<HTMLInputElement>("checkbox", { name });
const press = (dialog: Dialog, name: string) =>
  fireEvent.click(dialog.getByRole("button", { name }));

const sent = (
  api: Awaited<ReturnType<typeof showMediaLibrary>>,
  path: string,
) => api.requestsTo(path).map((request) => request.body);

it("shows the server's count and is disabled at zero", async () => {
  await showMediaLibrary(
    adminFixtures.media,
    [],
    [suggestionGroup("/m/Ads", 1200)],
  );
  expect((await openButton("1,200")).disabled).toBe(false);
  cleanup();

  await showMediaLibrary(adminFixtures.media);
  expect((await openButton("0")).disabled).toBe(true);
});

it("lists each group's type, reason, and lengths, with specials unticked", async () => {
  const { dialog } = await openSuggestions(
    suggestionGroup("/m/Ads", 2),
    suggestionGroup("/m/Weeds/Season 0", 1, SPECIALS),
  );

  expect(dialog.getByText("In a folder named Ads.")).toBeTruthy();
  expect(dialog.getByText(/^Specials \(season 0\)/)).toBeTruthy();
  expect(dialog.getAllByText("0:30")).toHaveLength(3);
  expect(tick(dialog, "Select all: Commercial, /m/Ads").checked).toBe(true);
  expect(tick(dialog, "Select Ads 1").checked).toBe(true);
  expect(tick(dialog, "Select all: Filler, /m/Weeds/Season 0").checked).toBe(
    false,
  );
  expect(tick(dialog, "Select Season 0 1").checked).toBe(false);
  expect(dialog.getByRole("button", { name: "Accept 2 files" })).toBeTruthy();
});

it.each([
  ["extra", true, /^Extras, such as featurettes/],
  ["short", true, /no episode number and no match\.$/],
  ["short", false, /beside a show's episodes/],
  ["no_episode_number", false, /^In a show's folder/],
] as const)(
  "says why for %s, ticked %s",
  async (evidence, startsTicked, words) => {
    const { dialog } = await openSuggestions(
      suggestionGroup("/m/Mixed", 1, { evidence, startsTicked }),
    );
    expect(dialog.getByText(words)).toBeTruthy();
  },
);

it("accepts whole groups by name alone, then lists what is left", async () => {
  const { api, dialog } = await openSuggestions(
    suggestionGroup("/m/Ads", 2),
    suggestionGroup("/m/Weeds/Season 0", 1, SPECIALS),
  );

  press(dialog, "Accept 2 files");

  await dialog.findByText("Accepted the suggested type of 2 files.");
  expect(sent(api, ACCEPT)).toEqual([{ selections: [ref("/m/Ads")] }]);
  await waitFor(() => expect(dialog.queryByText("Ads 1")).toBeNull());
  expect(dialog.getByText("Season 0 1")).toBeTruthy();
  await screen.findByRole("button", {
    name: "Review suggestions (1)…",
  });
  expect(api.readAfterLastWrite("/media-items")).toBe(true);
});

it("sends a group less the file cleared in it, and never ticks that file again", async () => {
  const { api, dialog } = await openSuggestions(suggestionGroup("/m/Ads", 3));

  fireEvent.click(tick(dialog, "Select Ads 2"));
  expect(tick(dialog, /^Select all/).indeterminate).toBe(true);
  press(dialog, "Accept 2 files");

  await waitFor(() => expect(dialog.queryByText("Ads 1")).toBeNull());
  expect(sent(api, ACCEPT)).toEqual([
    { selections: [{ ...ref("/m/Ads"), exceptMediaItemIds: ["/m/Ads/2"] }] },
  ]);
  expect(tick(dialog, "Select Ads 2").checked).toBe(false);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Accept 0 files" })
      .disabled,
  ).toBe(true);
});

it("declines only the files ticked one by one", async () => {
  const { api, dialog } = await openSuggestions(
    suggestionGroup("/m/Weeds/Season 0", 3, SPECIALS),
  );

  fireEvent.click(tick(dialog, "Select Season 0 1"));
  fireEvent.click(dialog.getByText("Season 0 3"));
  press(dialog, "Decline 2 files");

  await dialog.findByText(
    "Declined 2 files. kraziTV will not suggest a type for them again.",
  );
  expect(sent(api, DECLINE)).toEqual([
    {
      selections: [
        {
          ...ref("/m/Weeds/Season 0", {
            evidence: "season_zero",
            startsTicked: false,
          }),
          mediaItemIds: ["/m/Weeds/Season 0/1", "/m/Weeds/Season 0/3"],
        },
      ],
    },
  ]);
  expect(sent(api, ACCEPT)).toEqual([]);
  await openButton("1");
});

it("answers a group ticked file by file as the whole group it looks like", async () => {
  const { api, dialog } = await openSuggestions(suggestionGroup("/m/Ads", 2));

  fireEvent.click(tick(dialog, /^Select all/));
  fireEvent.click(tick(dialog, "Select Ads 1"));
  fireEvent.click(tick(dialog, "Select Ads 2"));
  expect(tick(dialog, /^Select all/).checked).toBe(true);
  press(dialog, "Accept 2 files");

  await dialog.findByText(/^Accepted/);
  expect(sent(api, ACCEPT)).toEqual([{ selections: [ref("/m/Ads")] }]);
});

it("ticks a group's files on a page opened later, and leaves unopened groups alone", async () => {
  const { api, dialog } = await openSuggestions(
    suggestionGroup("/m/Season 0", 60, SPECIALS),
    suggestionGroup("/m/Ads", 45),
  );
  expect(dialog.getByText(/60 files, 10 files on other pages/)).toBeTruthy();
  // The Ads start ticked, but nobody has seen them yet.
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Accept 0 files" })
      .disabled,
  ).toBe(true);
  fireEvent.click(tick(dialog, /^Select all/));
  expect(dialog.getByRole("button", { name: "Accept 60 files" })).toBeTruthy();

  press(dialog, "Next");
  await dialog.findByText("Season 0 60");
  expect(tick(dialog, "Select Season 0 60").checked).toBe(true);
  fireEvent.click(tick(dialog, "Select Season 0 60"));
  fireEvent.click(tick(dialog, "Select all: Commercial, /m/Ads"));
  press(dialog, "Accept 59 files");

  await dialog.findByText("Accepted the suggested type of 59 files.");
  expect(sent(api, ACCEPT)).toEqual([
    {
      selections: [
        {
          ...ref("/m/Season 0", {
            evidence: "season_zero",
            startsTicked: false,
          }),
          exceptMediaItemIds: ["/m/Season 0/60"],
        },
      ],
    },
  ]);
  // Back on the first page, with the file left out and the untouched Ads.
  await dialog.findByText("Season 0 60");
  expect(dialog.getByText("Ads 45")).toBeTruthy();
  await openButton("46");
});

it("shows that it works while a slow answer is awaited, and keeps focus", async () => {
  const { api, dialog } = await openSuggestions(suggestionGroup("/m/Ads", 2));
  api.hold(ACCEPT, "POST");

  press(dialog, "Accept 2 files");

  expect(dialog.getByText(/^Saving your answer\./)).toBeTruthy();
  for (const name of ["Accept 2 files", "Decline 2 files", "Close"])
    expect(
      dialog.getByRole<HTMLButtonElement>("button", { name }).disabled,
    ).toBe(true);
  fireEvent.click(dialog.getByText("Ads 1"));
  expect(tick(dialog, "Select Ads 1").checked).toBe(true);
  const panel = screen.getByRole("dialog");
  expect(panel.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeNull();

  api.release(ACCEPT, { acceptedItemCount: 0 }, "POST");
  await dialog.findByText(
    "Nothing changed. Those files were no longer suggested.",
  );
});

it("keeps the ticks and says why when an answer fails", async () => {
  const { api, dialog } = await openSuggestions(suggestionGroup("/m/Ads", 3));
  api.reply(
    ACCEPT,
    { error: { code: "schedule_busy", message: "for logs" } },
    "POST",
    503,
  );
  fireEvent.click(tick(dialog, "Select Ads 2"));
  press(dialog, "Accept 2 files");

  await waitFor(() =>
    expect(dialog.getByRole("alert").textContent).toBe(
      "kraziTV is busy saving another change. Try again in a moment.",
    ),
  );
  expect(tick(dialog, "Select Ads 1").checked).toBe(true);
  expect(tick(dialog, "Select Ads 2").checked).toBe(false);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Accept 2 files" })
      .disabled,
  ).toBe(false);
});

it("says nothing is left after the last answer, and gives focus back on close", async () => {
  const { dialog } = await openSuggestions(suggestionGroup("/m/Ads", 1));

  press(dialog, "Accept 1 file");
  await dialog.findByText(/^No suggestions are waiting\./);
  await openButton("0");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("group", { name: "Matches" }),
  );
});

it("steps back to the last page when the list shrank below the open one", async () => {
  const { api, dialog } = await openSuggestions(suggestionGroup("/m/Ads", 60));
  serveSuggestions(api, [suggestionGroup("/m/Ads", 40)]);

  press(dialog, "Next");

  await waitFor(() =>
    expect(api.requestsTo(LIST).at(-1)?.query.get("offset")).toBe("0"),
  );
  expect(
    await dialog.findByRole("button", { name: "Accept 40 files" }),
  ).toBeTruthy();
});
