// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  MediaItem,
  SourceHintTargets,
} from "../../http/contracts/media.js";
import { ALIEN, FIREFLY, SOURCE_FACTS } from "../../testing/admin-fixtures.js";
import type { BrowserApi } from "../../testing/browser-api.js";
import {
  openMediaDetails,
  showMediaLibrary,
} from "../../testing/media-library-actions.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BATCH = "/media-items/source-hints/batch";
const NO_TARGETS: SourceHintTargets = { series: null, collections: [] };
const FIREFLY_TARGETS: SourceHintTargets = {
  series: { tmdbId: 1437, name: "Firefly", itemCount: 1204 },
  collections: [
    { id: "westerns", name: "Westerns", itemCount: 1 },
    { id: "favorites", name: "Favorites", itemCount: 30 },
  ],
};

/** One item's route under `/media-items`. */
function itemPath(item: MediaItem, rest: string) {
  return `/media-items/${encodeURIComponent(item.id)}/${rest}`;
}

/** Shows the library with `item` and opens its Playback hints. */
async function openHints(item: MediaItem, targets = NO_TARGETS) {
  const api = await showMediaLibrary([item]);
  api.reply(itemPath(item, "source-hint-targets"), targets);
  return { api, dialog: openHintsFromDetails(item) };
}

/** Opens Playback hints from the item's details and returns its queries. */
function openHintsFromDetails(item: MediaItem) {
  fireEvent.click(
    within(openMediaDetails(item.title)).getByRole("button", {
      name: "Playback hints…",
    }),
  );
  return within(screen.getByRole("dialog", { name: "Playback hints" }));
}

type HintsDialog = ReturnType<typeof openHintsFromDetails>;

/** The labels a dropdown offers, in order. */
function optionsOf(dialog: HintsDialog, label: string) {
  return Array.from(
    dialog.getByLabelText<HTMLSelectElement>(label).options,
    (option) => option.text,
  );
}

/** Picks a dropdown's option by the words the owner reads. */
function pick(dialog: HintsDialog, label: string, words: string) {
  const { value } = dialog.getByRole<HTMLOptionElement>("option", {
    name: words,
  });
  fireEvent.change(dialog.getByLabelText(label), { target: { value } });
}

/** Presses OK and returns the details dialog that takes the form's place. */
async function save(dialog: HintsDialog) {
  fireEvent.click(dialog.getByRole("button", { name: "OK" }));
  return within(await screen.findByRole("dialog", { name: "Media details" }));
}

/** Answers a group save with `itemCount`, then the opened file's reread with `reread`. */
function replyToGroupSave(
  api: BrowserApi,
  itemCount: number,
  reread: MediaItem,
) {
  api.reply(BATCH, { itemCount }, "POST");
  api.reply(`/media-items/${encodeURIComponent(reread.id)}`, reread);
}

/** The bodies sent to a write route, in order. */
function bodiesTo(api: BrowserApi, path: string) {
  return api.requestsTo(path).map((request) => request.body);
}

it("offers each hint in the owner's words, defaults first, for a file in no series or collection", async () => {
  const { api, dialog } = await openHints(ALIEN);
  await waitFor(() =>
    expect(api.requestsTo(itemPath(ALIEN, "source-hint-targets"))).toHaveLength(
      1,
    ),
  );

  expect(optionsOf(dialog, "Interlacing")).toEqual([
    "As detected",
    "Interlaced",
    "Progressive",
  ]);
  expect(optionsOf(dialog, "Picture shape")).toEqual([
    "As the file says",
    "4:3 inside black bars",
    "16:9 inside black bars",
  ]);
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: "Play it safe" })
      .checked,
  ).toBe(false);
  expect(optionsOf(dialog, "Apply to")).toEqual(["This file"]);
  expect(dialog.queryByText(/replaces every playback hint/)).toBeNull();
});

it("saves this file's hints and shows the server's item, marked as the owner's", async () => {
  const item = { ...ALIEN, sourceFacts: SOURCE_FACTS };
  const { api, dialog } = await openHints(item);
  const put = itemPath(item, "source-hints");
  const hints = { interlaced: true, shape: "4:3" as const, playSafe: false };
  api.reply(put, { ...item, sourceHints: hints }, "PUT");
  const listReads = api.requestsTo("/media-items").length;

  pick(dialog, "Interlacing", "Interlaced");
  pick(dialog, "Picture shape", "4:3 inside black bars");
  const details = await save(dialog);

  expect(bodiesTo(api, put)).toEqual([hints]);
  expect(
    details.getByText("1 file now has these playback hints."),
  ).toBeTruthy();
  expect(
    details.getByText(/interlaced \(your hint\), 4:3 inside black bars/),
  ).toBeTruthy();
  await waitFor(() =>
    expect(api.requestsTo("/media-items").length).toBeGreaterThan(listReads),
  );
});

it("applies to every episode of the series after saying it replaces their hints, and counts the files", async () => {
  const { api, dialog } = await openHints(FIREFLY, FIREFLY_TARGETS);
  // The count can move between the read and the save; the save's is reported.
  replyToGroupSave(api, 1205, {
    ...FIREFLY,
    sourceHints: { interlaced: false, shape: null, playSafe: false },
  });
  await dialog.findByRole("option", { name: "Every episode of Firefly" });
  expect(optionsOf(dialog, "Apply to")).toEqual([
    "This file",
    "Every episode of Firefly",
    "Every file in Westerns",
    "Every file in Favorites",
  ]);

  pick(dialog, "Interlacing", "Progressive");
  pick(dialog, "Apply to", "Every episode of Firefly");
  expect(
    dialog.getByText(/on 1,204 files and replaces every playback hint/),
  ).toBeTruthy();
  const details = await save(dialog);

  expect(bodiesTo(api, BATCH)).toEqual([
    {
      hints: { interlaced: false, shape: null, playSafe: false },
      target: { kind: "series", tmdbId: 1437 },
    },
  ]);
  expect(
    details.getByText("1,205 files now have these playback hints."),
  ).toBeTruthy();
  expect(await details.findByText("progressive (your hint)")).toBeTruthy();
});

it("applies to every file in the chosen collection", async () => {
  const { api, dialog } = await openHints(FIREFLY, FIREFLY_TARGETS);
  replyToGroupSave(api, 1, {
    ...FIREFLY,
    sourceHints: { interlaced: null, shape: null, playSafe: true },
  });
  await dialog.findByRole("option", { name: "Every file in Westerns" });

  fireEvent.click(dialog.getByRole("checkbox", { name: "Play it safe" }));
  pick(dialog, "Apply to", "Every file in Westerns");
  expect(dialog.getByText(/on 1 file and replaces/)).toBeTruthy();
  const details = await save(dialog);

  expect(bodiesTo(api, BATCH)).toEqual([
    {
      hints: { interlaced: null, shape: null, playSafe: true },
      target: { kind: "collection", mediaCollectionId: "westerns" },
    },
  ]);
  expect(await details.findByText("play it safe (your hint)")).toBeTruthy();
});

it("disables the other hints while Play it safe is ticked, keeping and saving what they say", async () => {
  const item = {
    ...ALIEN,
    sourceHints: { interlaced: false, shape: "16:9" as const, playSafe: false },
  };
  const { api, dialog } = await openHints(item);
  const put = itemPath(item, "source-hints");
  api.reply(put, item, "PUT");
  const interlacing = dialog.getByLabelText<HTMLSelectElement>("Interlacing");
  const shape = dialog.getByLabelText<HTMLSelectElement>("Picture shape");
  const playSafe = dialog.getByRole("checkbox", { name: "Play it safe" });

  fireEvent.click(playSafe);
  expect([interlacing.disabled, shape.disabled]).toEqual([true, true]);
  expect(interlacing.selectedOptions[0].text).toBe("Progressive");
  expect(shape.selectedOptions[0].text).toBe("16:9 inside black bars");
  fireEvent.click(playSafe);
  expect([interlacing.disabled, shape.disabled]).toEqual([false, false]);
  fireEvent.click(playSafe);
  await save(dialog);

  expect(bodiesTo(api, put)).toEqual([
    { interlaced: false, shape: "16:9", playSafe: true },
  ]);
});

it("clears a file's hints when each is set back to its default", async () => {
  const item = {
    ...ALIEN,
    sourceHints: { interlaced: true, shape: "4:3" as const, playSafe: false },
  };
  const { api, dialog } = await openHints(item);
  const put = itemPath(item, "source-hints");
  api.reply(put, { ...item, sourceHints: null }, "PUT");

  pick(dialog, "Interlacing", "As detected");
  pick(dialog, "Picture shape", "As the file says");
  const details = await save(dialog);

  expect(bodiesTo(api, put)).toEqual([
    { interlaced: null, shape: null, playSafe: false },
  ]);
  expect(details.getByText("1 file now has no playback hints.")).toBeTruthy();
  expect(details.queryByText(/your hint/)).toBeNull();
});

it("clears a whole series' hints with every default", async () => {
  const item = {
    ...FIREFLY,
    sourceHints: { interlaced: null, shape: null, playSafe: true },
  };
  const { api, dialog } = await openHints(item, FIREFLY_TARGETS);
  replyToGroupSave(api, 14, { ...item, sourceHints: null });
  await dialog.findByRole("option", { name: "Every episode of Firefly" });

  fireEvent.click(dialog.getByRole("checkbox", { name: "Play it safe" }));
  pick(dialog, "Apply to", "Every episode of Firefly");
  const details = await save(dialog);

  expect(
    details.getByText("14 files now have no playback hints."),
  ).toBeTruthy();
  await waitFor(() => expect(details.queryByText(/your hint/)).toBeNull());
});

it("shows the hints the server has when the file left the group before the save", async () => {
  const item = {
    ...FIREFLY,
    sourceHints: { interlaced: true, shape: null, playSafe: false },
  };
  const { api, dialog } = await openHints(item, FIREFLY_TARGETS);
  replyToGroupSave(api, 13, { ...item, title: "Reread" });
  await dialog.findByRole("option", { name: "Every episode of Firefly" });

  pick(dialog, "Interlacing", "Progressive");
  pick(dialog, "Apply to", "Every episode of Firefly");
  const details = await save(dialog);

  expect(await details.findByText("Reread")).toBeTruthy();
  expect(details.getByText("interlaced (your hint)")).toBeTruthy();
  expect(
    details.getByText("13 files now have these playback hints."),
  ).toBeTruthy();
});

it("says the details may be out of date when the file cannot be read after a group save, until the next save", async () => {
  const { api, dialog } = await openHints(FIREFLY, FIREFLY_TARGETS);
  api.reply(BATCH, { itemCount: 14 }, "POST");
  api.reply(
    `/media-items/${encodeURIComponent(FIREFLY.id)}`,
    { error: { code: "internal_error", message: "Server unavailable" } },
    "GET",
    500,
  );
  api.reply(itemPath(FIREFLY, "source-hints"), FIREFLY, "PUT");
  await dialog.findByRole("option", { name: "Every episode of Firefly" });

  pick(dialog, "Apply to", "Every episode of Firefly");
  const details = await save(dialog);

  expect(await details.findByText(/may be out of date/)).toBeTruthy();
  expect(details.getByText(/14 files now have/)).toBeTruthy();
  await waitFor(() =>
    expect(api.readAfterLastWrite("/media-items")).toBe(true),
  );

  fireEvent.click(details.getByRole("button", { name: "Playback hints…" }));
  const again = await save(
    within(screen.getByRole("dialog", { name: "Playback hints" })),
  );
  expect(again.getByText(/1 file now has/)).toBeTruthy();
  expect(again.queryByText(/may be out of date/)).toBeNull();
});

it.each([
  {
    action: "Keep match",
    route: "keep",
    method: "POST",
    metadata: { fileChanged: true },
  },
  {
    action: "Reject match",
    route: "rejection",
    method: "POST",
    metadata: {},
  },
  {
    action: "Clear rejection",
    route: "rejection",
    method: "DELETE",
    metadata: { matchState: "rejected" },
  },
] as const)(
  "drops the last save's count on $action, even when it fails",
  async ({ action, route, method, metadata }) => {
    const item = { ...ALIEN, metadata: { ...ALIEN.metadata, ...metadata } };
    const { api, dialog } = await openHints(item);
    api.reply(itemPath(item, "source-hints"), item, "PUT");
    api.reply(
      `/metadata/matches/${encodeURIComponent(item.id)}/${route}`,
      { error: { code: "internal_error", message: "Server unavailable" } },
      method,
      500,
    );
    const details = await save(dialog);
    expect(details.getByText(/1 file now has/)).toBeTruthy();

    fireEvent.click(details.getByRole("button", { name: action }));

    expect(await details.findByRole("alert")).toBeTruthy();
    expect(details.queryByText(/1 file now has/)).toBeNull();
  },
);

it("changes nothing on Cancel, and drops the last save's count when reopened", async () => {
  const { api, dialog } = await openHints(ALIEN);
  api.reply(itemPath(ALIEN, "source-hints"), ALIEN, "PUT");
  const details = await save(dialog);
  expect(details.getByText(/1 file now has/)).toBeTruthy();

  fireEvent.click(details.getByRole("button", { name: "Playback hints…" }));
  const again = within(screen.getByRole("dialog", { name: "Playback hints" }));
  pick(again, "Interlacing", "Interlaced");
  fireEvent.click(again.getByRole("button", { name: "Cancel" }));

  expect(bodiesTo(api, itemPath(ALIEN, "source-hints"))).toHaveLength(1);
  const back = within(screen.getByRole("dialog", { name: "Media details" }));
  expect(back.queryByText(/1 file now has/)).toBeNull();
});

it("still saves this file when its series and collections cannot be read", async () => {
  const api = await showMediaLibrary([ALIEN]);
  api.reply(
    itemPath(ALIEN, "source-hint-targets"),
    { error: { code: "internal_error", message: "Server unavailable" } },
    "GET",
    500,
  );
  api.reply(itemPath(ALIEN, "source-hints"), ALIEN, "PUT");
  const dialog = openHintsFromDetails(ALIEN);

  expect(await dialog.findByText(/could not be loaded/)).toBeTruthy();
  expect(optionsOf(dialog, "Apply to")).toEqual(["This file"]);
  await save(dialog);
});

it("keeps the form and its choices when the series has no matched file any more", async () => {
  const { api, dialog } = await openHints(FIREFLY, FIREFLY_TARGETS);
  api.reply(
    BATCH,
    {
      error: {
        code: "series_not_found",
        message: "No cataloged episode is matched to this series",
        tmdbId: 1437,
      },
    },
    "POST",
    404,
  );
  await dialog.findByRole("option", { name: "Every episode of Firefly" });

  pick(dialog, "Interlacing", "Interlaced");
  pick(dialog, "Apply to", "Every episode of Firefly");
  fireEvent.click(dialog.getByRole("button", { name: "OK" }));

  expect(
    await dialog.findByText(
      "No file is matched to this series any more. Close this and open it again.",
    ),
  ).toBeTruthy();
  expect(
    dialog.getByLabelText<HTMLSelectElement>("Interlacing").selectedOptions[0]
      .text,
  ).toBe("Interlaced");
});

it("shows hints on a file no scan has read, still asking for the rescan", async () => {
  await showMediaLibrary([
    {
      ...ALIEN,
      sourceHints: { interlaced: true, shape: null, playSafe: false },
    },
  ]);

  const details = within(openMediaDetails(ALIEN.title));

  expect(details.getByText("interlaced (your hint)")).toBeTruthy();
  expect(details.queryByText("Length")).toBeNull();
  expect(details.getByText("Rescan to read file details")).toBeTruthy();
});
