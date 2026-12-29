// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ALIEN } from "../testing/admin-fixtures.js";
import type { BrowserApi } from "../testing/browser-api.js";
import { showMediaLibrary } from "../testing/media-library-actions.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SERIES = Array.from({ length: 10 }, (_, index) => ({
  tmdbId: 100 + index,
  name: index === 0 ? "Firefly" : `Show ${index}`,
  itemCount: 14,
}));

// Shows the library with catalog lists for the filter's dynamic sections.
async function showFilterableLibrary() {
  const api = await showMediaLibrary([ALIEN]);
  api.reply("/media-collections/series", SERIES);
  api.reply("/media-collections/franchises", [
    { tmdbId: 8091, name: "Alien Collection", itemCount: 4 },
  ]);
  api.reply("/media-collections/genres", [
    { name: "Horror", itemCount: 7 },
    { name: "Drama", itemCount: 30 },
  ]);
  api.reply("/media-collections/tags", [
    { tagId: "tag-1", name: "Christmas", itemCount: 3 },
  ]);
  api.reply("/media-items/decades", [
    { decade: 1980, itemCount: 12 },
    { decade: 1990, itemCount: 1204 },
  ]);
  return api;
}

// Opens the filter dialog and returns queries scoped to it.
function openFilter(name = "Filter…") {
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("dialog", { name: "Filter media" }));
}

// The filter parameters of the latest list request, keyed by name.
function lastFilter(api: BrowserApi) {
  const query = api.requestsTo("/media-items").at(-1)?.query;
  const kept: Record<string, string[]> = {};
  for (const [key, value] of query ?? []) {
    if (!["q", "limit", "offset"].includes(key)) {
      kept[key] = [...(kept[key] ?? []), value];
    }
  }
  return kept;
}

it("applies several values of several sections together, read from the catalog lists", async () => {
  const api = await showFilterableLibrary();
  const dialog = openFilter();

  fireEvent.click(await dialog.findByRole("checkbox", { name: /Firefly/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Horror/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Drama/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Christmas/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "Missing" }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "Corrected by you" }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "In no collection" }));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));

  await vi.waitFor(() =>
    expect(lastFilter(api)).toEqual({
      collection: ["none"],
      detail: ["corrected"],
      genre: ["Horror", "Drama"],
      seriesTmdbId: ["100"],
      status: ["missing"],
      tagId: ["tag-1"],
    }),
  );
  expect(screen.queryByRole("dialog", { name: "Filter media" })).toBeNull();
  expect(screen.getByRole("button", { name: "Filter (6)…" })).toBeTruthy();
});

it("labels availability with the library's words and filters by the status they name", async () => {
  const api = await showFilterableLibrary();
  const dialog = openFilter();

  const section = within(
    (await dialog.findByText("Availability")).closest("fieldset")!,
  );
  expect(
    section
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")?.textContent),
  ).toEqual(["Available", "Missing", "Could not be read"]);
  fireEvent.click(section.getByRole("checkbox", { name: "Could not be read" }));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));

  await vi.waitFor(() =>
    expect(lastFilter(api)).toEqual({ status: ["probe_failed"] }),
  );
});

it("offers what an item is under Content and what it is for under Type", async () => {
  await showFilterableLibrary();
  const dialog = openFilter();

  const options = (legend: string) =>
    within(dialog.getByRole("group", { name: legend }))
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")?.textContent);
  expect(options("Content")).toEqual([
    "Movie",
    "TV episode",
    "Extra",
    "Unidentified",
  ]);
  expect(options("Type")).toEqual([
    "Show",
    "Commercial",
    "Filler",
    "Promo",
    "Bumper",
    "Station ID",
    "Infomercial",
  ]);
});

it.each([
  ["Content", "TV episode", { contentType: ["episode"] }],
  ["Type", "Show", { clipType: ["show"] }],
  ["Type", "Commercial", { clipType: ["commercial"] }],
  ["Type", "Station ID", { clipType: ["station_id"] }],
  ["Picture size", "4K", { pictureSize: ["4k"] }],
  ["Picture size", "1080p", { pictureSize: ["1080p"] }],
  ["Picture size", "720p", { pictureSize: ["720p"] }],
  ["Picture size", "SD", { pictureSize: ["sd"] }],
  ["Shape", "Widescreen", { shape: ["widescreen"] }],
  ["Shape", "4:3", { shape: ["4:3"] }],
  ["Interlacing", "Interlaced", { fieldOrder: ["interlaced"] }],
  ["Interlacing", "Progressive", { fieldOrder: ["progressive"] }],
  ["Decade", /^1990s\s*\(1,204\)$/, { decade: ["1990"] }],
  ["Breaks", "Has breaks", { breaks: ["has_breaks"] }],
  ["Breaks", "None found", { breaks: ["none_found"] }],
  ["Breaks", "Uses chapter marks", { breaks: ["uses_chapter_marks"] }],
  ["Breaks", "Not checked", { breaks: ["not_checked"] }],
  ["Details", "Needs rescan", { detail: ["needs_rescan"] }],
  ["Details", "Playback hints by you", { detail: ["hinted"] }],
])("sends the field %s: %s names", async (legend, tick, sent) => {
  const api = await showFilterableLibrary();
  const dialog = openFilter();

  const section = within(dialog.getByRole("group", { name: legend }));
  fireEvent.click(await section.findByRole("checkbox", { name: tick }));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));

  await vi.waitFor(() => expect(lastFilter(api)).toEqual(sent));
});

it("says no release dates are known when the catalog has no decades", async () => {
  const api = await showFilterableLibrary();
  api.reply("/media-items/decades", []);
  const dialog = openFilter();

  expect(
    await within(dialog.getByRole("group", { name: "Decade" })).findByText(
      "No release dates are known yet.",
    ),
  ).toBeTruthy();
});

it("words a section that could not load in one sentence, with the request's text as a tooltip", async () => {
  const api = await showFilterableLibrary();
  api.reply(
    "/media-collections/genres",
    { error: { code: "internal_error", message: "Server unavailable" } },
    "GET",
    500,
  );
  const dialog = openFilter();

  const failed = await dialog.findByText(
    "These could not be loaded. Close the filter and open it again.",
  );

  expect(failed.getAttribute("title")).toBe("Server unavailable");
  expect(dialog.queryByText(/Server unavailable/)).toBeNull();
  expect(await dialog.findByRole("checkbox", { name: /Firefly/ })).toBeTruthy();
});

it("narrows a long section by typing without unchecking what it hides", async () => {
  await showFilterableLibrary();
  const dialog = openFilter();
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Firefly/ }));

  fireEvent.change(dialog.getByLabelText("Find tv series"), {
    target: { value: "show 3" },
  });

  expect(
    dialog
      .getAllByRole("checkbox", { name: /Show \d|Firefly/ })
      .map((box) => box.closest("label")?.textContent),
  ).toEqual(["Show 3 (14)"]);
  fireEvent.change(dialog.getByLabelText("Find tv series"), {
    target: { value: "" },
  });
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: /Firefly/ }).checked,
  ).toBe(true);
});

it("discards a draft closed with Escape and clears every applied filter", async () => {
  const api = await showFilterableLibrary();
  let dialog = openFilter();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Extra" }));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
  await vi.waitFor(() =>
    expect(lastFilter(api)).toEqual({ contentType: ["extra"] }),
  );

  dialog = openFilter("Filter (1)…");
  fireEvent.click(dialog.getByRole("checkbox", { name: "Matched" }));
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Filter media" }), {
    key: "Escape",
  });
  expect(screen.queryByRole("dialog", { name: "Filter media" })).toBeNull();

  dialog = openFilter("Filter (1)…");
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: "Matched" }).checked,
  ).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Clear" }));
  await vi.waitFor(() => expect(lastFilter(api)).toEqual({}));
  expect(screen.getByRole("button", { name: "Filter…" })).toBeTruthy();
});

it("cancels a draft without requesting the list again", async () => {
  const api = await showFilterableLibrary();
  const requests = api.requestsTo("/media-items").length;
  const dialog = openFilter();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Movie" }));

  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

  expect(screen.queryByRole("dialog", { name: "Filter media" })).toBeNull();
  expect(screen.getByRole("button", { name: "Filter…" })).toBeTruthy();
  expect(api.requestsTo("/media-items")).toHaveLength(requests);
});

it("says no media matches the filters when a filtered page is empty", async () => {
  const api = await showFilterableLibrary();
  api.reply("/media-items", { items: [], total: 0 });
  const dialog = openFilter();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Rejected" }));
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));

  expect(
    await screen.findByText("No cataloged media matches these filters."),
  ).toBeTruthy();
});
