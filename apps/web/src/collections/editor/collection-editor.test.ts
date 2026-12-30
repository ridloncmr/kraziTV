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
import { BrowserApi } from "../../testing/browser-api.js";
import { adminFixtures, UNREADABLE } from "../../testing/admin-fixtures.js";
import type { MediaItem } from "../../http/contracts/media.js";
import {
  catalogSeries,
  episodes,
  officeCollection,
  serveCollection,
} from "../../testing/collection-api.js";
import { CollectionEditor } from "./collection-editor.js";
import { clickWhenEnabled } from "../../testing/click-when-enabled.js";
import { pressEnter } from "../../testing/press-enter.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Serves a collection, favorites by default, with the given saved order, so a
// test can change a route before the editor's first read.
function serveEditor(
  memberIds: string[],
  collection = adminFixtures.collections[0],
  extraCatalog: readonly MediaItem[] = [],
) {
  const api = new BrowserApi();
  serveCollection(api, collection.id, memberIds, extraCatalog);
  vi.stubGlobal("fetch", api.fetch);
  return api;
}

// Renders a served collection's editor; `openProgram` stands for the shell
// opening another program.
function mountEditor(collection = adminFixtures.collections[0]) {
  const onDirtyChange = vi.fn();
  const openProgram = vi.fn();
  render(
    createElement(CollectionEditor, {
      collection,
      visible: true,
      changed: vi.fn(),
      deleted: vi.fn(),
      onDirtyChange,
      openProgram,
    }),
  );
  return { onDirtyChange, openProgram };
}

// Serves a collection and renders its editor in one step.
function renderEditor(
  memberIds: string[],
  collection = adminFixtures.collections[0],
  extraCatalog: readonly MediaItem[] = [],
) {
  const api = serveEditor(memberIds, collection, extraCatalog);
  return { api, ...mountEditor(collection) };
}

// Reads the draft order from the member checkboxes, which render in position order.
function memberOrder() {
  return screen
    .getAllByLabelText(/^Select member /)
    .map((box) =>
      box.getAttribute("aria-label")?.replace("Select member ", ""),
    );
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

// Applies the Missing filter, or clears it when it is on.
function toggleMissing() {
  fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Missing" }));
  click("Apply");
}

function lastPut(api: BrowserApi) {
  return api.requests.filter((request) => request.method === "PUT").at(-1)
    ?.body;
}

it("adds picked catalog media in path order, moves a chosen block and saves the whole order", async () => {
  const { api, onDirtyChange } = renderEditor(["z", "a"]);
  await screen.findByText("1 of 2 can air");
  fireEvent.click(await screen.findByLabelText("Select Episode 10"));
  fireEvent.click(screen.getByLabelText("Select Episode 2"));
  expect(screen.queryByLabelText("Select Alpha")).toBeNull();
  click("Add selected (2)");
  expect(memberOrder()).toEqual(["Alpha", "Zulu", "Episode 2", "Episode 10"]);
  expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(screen.getByLabelText("Select member Episode 2"));
  fireEvent.click(screen.getByLabelText("Select member Zulu"));
  click("Move to top");
  expect(memberOrder()).toEqual(["Zulu", "Episode 2", "Alpha", "Episode 10"]);
  click("Save changes");

  await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  expect(lastPut(api)).toEqual({ mediaItemIds: ["a", "e2", "z", "e10"] });
  await screen.findByText("1 of 4 can air");
  expect(memberOrder()).toEqual(["Zulu", "Episode 2", "Alpha", "Episode 10"]);
});

it("adds every match of the settled search and refuses a capped match list", async () => {
  const { api } = renderEditor(["z"]);
  await screen.findByLabelText("Select Episode 2");
  fireEvent.change(screen.getByLabelText("Find media"), {
    target: { value: "show" },
  });
  await waitFor(() =>
    expect(
      api.requests.some(
        (request) => (request.body as { q?: string } | undefined)?.q === "show",
      ),
    ).toBe(true),
  );
  api.reply("/media-items/matches", { items: episodes, total: 2 }, "POST");
  await clickWhenEnabled(screen.getByRole("button", { name: "Add all (3)" }));

  await waitFor(() =>
    expect(memberOrder()).toEqual(["Alpha", "Episode 2", "Episode 10"]),
  );
  expect(
    api.requests.find((request) => request.path === "/media-items/matches")
      ?.body,
  ).toEqual({ q: "show", excludeIds: ["z"], filter: {} });

  api.reply(
    "/media-items/matches",
    { items: [episodes[0]], total: 5001 },
    "POST",
  );
  await clickWhenEnabled(
    await screen.findByRole("button", { name: "Add all (1)" }),
  );
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /5,001 items match/,
  );
  expect(memberOrder()).toEqual(["Alpha", "Episode 2", "Episode 10"]);
});

it("confirms Add all of more than one page, naming the count and the collection", async () => {
  const { api } = renderEditor(["z"]);
  // The server reports more matches than the page shows.
  api.handle(
    "/media-items/search",
    () => api.response({ items: episodes, total: 1234 }),
    "POST",
  );
  await screen.findByText("Add all (1,234)");
  api.reply("/media-items/matches", { items: episodes, total: 2 }, "POST");
  click("Add all (1,234)");

  const dialog = screen.getByRole("dialog", { name: "Add all" });
  expect(dialog.textContent).toMatch(
    /Add all 1,234 matching items to Favorites\?/,
  );
  expect(api.requests.some((r) => r.path === "/media-items/matches")).toBe(
    false,
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog", { name: "Add all" })).toBeNull();

  click("Add all (1,234)");
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Add all" })).getByRole(
      "button",
      { name: "Add 1,234 items" },
    ),
  );
  expect(screen.queryByRole("dialog", { name: "Add all" })).toBeNull();
  await waitFor(() =>
    expect(memberOrder()).toEqual(["Alpha", "Episode 2", "Episode 10"]),
  );
});

it("narrows the catalog with Media Library's filter, for its pages and Add all", async () => {
  const { api } = renderEditor(["z"]);
  api.reply("/media-roots", []);
  await screen.findByLabelText("Select Episode 2");

  click("Filter…");
  const filter = screen.getByRole("dialog", { name: "Filter media" });
  fireEvent.click(within(filter).getByRole("checkbox", { name: "Missing" }));
  fireEvent.click(
    within(within(filter).getByRole("group", { name: "Type" })).getByRole(
      "checkbox",
      { name: "Commercial" },
    ),
  );
  fireEvent.click(within(filter).getByRole("button", { name: "Apply" }));

  expect(screen.queryByRole("dialog", { name: "Filter media" })).toBeNull();
  screen.getByRole("button", { name: "Filter (2)…" });
  await waitFor(() =>
    expect(
      api.requests
        .filter((request) => request.path === "/media-items/search")
        .at(-1)?.body,
    ).toMatchObject({
      excludeIds: ["z"],
      offset: 0,
      filter: { status: ["missing"], clipType: ["commercial"] },
    }),
  );
  api.reply("/media-items/matches", { items: episodes, total: 2 }, "POST");
  await clickWhenEnabled(screen.getByRole("button", { name: "Add all (3)" }));

  await waitFor(() =>
    expect(
      api.requests.find((request) => request.path === "/media-items/matches")
        ?.body,
    ).toEqual({
      q: "",
      excludeIds: ["z"],
      filter: { status: ["missing"], clipType: ["commercial"] },
    }),
  );
});

it("cannot add all while the page for a cleared filter is still read", async () => {
  const api = serveEditor([]);
  api.reply("/media-roots", []);
  api.reply("/media-items/search", { items: [episodes[0]], total: 1 }, "POST");
  api.reply("/media-items/matches", { items: episodes, total: 2 }, "POST");
  mountEditor();
  const addAll = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: /^Add all/ });
  await screen.findByText("Add all (1)");
  toggleMissing();
  await waitFor(() => expect(addAll().disabled).toBe(false));

  api.hold("/media-items/search", "POST");
  const reads = api.requestsTo("/media-items/search").length;
  toggleMissing();
  await waitFor(() =>
    expect(api.requestsTo("/media-items/search")).toHaveLength(reads + 1),
  );
  expect(addAll().disabled).toBe(true);
  fireEvent.click(addAll());
  expect(api.requestsTo("/media-items/matches")).toHaveLength(0);

  // The whole catalog is counted now, so adding it asks first.
  await act(async () => {
    api.release(
      "/media-items/search",
      { items: episodes, total: 1234 },
      "POST",
    );
  });
  await clickWhenEnabled(addAll());
  expect(addAll().textContent).toBe("Add all (1,234)");
  screen.getByRole("dialog", { name: "Add all" });
  expect(api.requestsTo("/media-items/matches")).toHaveLength(0);
});

it("cannot confirm Add all while the page for a search typed just before is still read", async () => {
  const api = serveEditor([]);
  api.reply("/media-items/search", { items: episodes, total: 60 }, "POST");
  api.reply("/media-items/matches", { items: episodes, total: 2 }, "POST");
  mountEditor();
  await screen.findByText("Add all (60)");

  // The dialog opens in the pause before the typed search is sent.
  api.hold("/media-items/search", "POST");
  const reads = api.requestsTo("/media-items/search").length;
  fireEvent.change(screen.getByLabelText("Find media"), {
    target: { value: "show" },
  });
  click("Add all (60)");
  const dialog = within(screen.getByRole("dialog", { name: "Add all" }));
  const confirm = () =>
    dialog.getByRole<HTMLButtonElement>("button", { name: /^Add .* items$/ });
  expect(confirm().disabled).toBe(false);
  await waitFor(() =>
    expect(api.requestsTo("/media-items/search")).toHaveLength(reads + 1),
  );
  expect(confirm().disabled).toBe(true);
  fireEvent.click(confirm());
  expect(api.requestsTo("/media-items/matches")).toHaveLength(0);

  await act(async () => {
    api.release(
      "/media-items/search",
      { items: episodes, total: 1234 },
      "POST",
    );
  });
  await waitFor(() => expect(confirm().disabled).toBe(false));
  // The count is the one of the page that answers the search now in use.
  expect(confirm().textContent).toBe("Add 1,234 items");
  expect(dialog.getByText(/^Add all 1,234 matching items to/)).toBeTruthy();
  fireEvent.click(confirm());
  expect(screen.queryByRole("dialog", { name: "Add all" })).toBeNull();
  expect(api.requestsTo("/media-items/matches")[0]?.body).toMatchObject({
    q: "show",
  });
});

it("cannot add all after the page for a new filter could not be read, until one is", async () => {
  const api = serveEditor([]);
  api.reply("/media-roots", []);
  const serve = () =>
    api.reply("/media-items/search", { items: episodes, total: 2 }, "POST");
  serve();
  mountEditor();
  const addAll = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: /^Add all/ });
  await screen.findByText("Add all (2)");

  api.reply(
    "/media-items/search",
    { error: { code: "internal_error", message: "No" } },
    "POST",
    500,
  );
  toggleMissing();
  await screen.findByRole("alert");
  expect(addAll().disabled).toBe(true);
  fireEvent.click(addAll());
  expect(api.requestsTo("/media-items/matches")).toHaveLength(0);

  serve();
  toggleMissing();
  await waitFor(() => expect(addAll().disabled).toBe(false));
});

it("keeps member edits made while an add-all request is pending", async () => {
  const { api } = renderEditor(["z", "a"]);
  await screen.findByText("Add all (2)");
  api.hold("/media-items/matches", "POST");
  click("Add all (2)");
  fireEvent.click(screen.getByLabelText("Select member Zulu"));
  click("Move to top");

  api.release("/media-items/matches", { items: episodes, total: 2 }, "POST");

  await waitFor(() =>
    expect(memberOrder()).toEqual(["Zulu", "Alpha", "Episode 2", "Episode 10"]),
  );
});

it("hides draft members from the catalog and clears an offset left past the last page", async () => {
  const { api } = renderEditor(["z", "a"]);
  await screen.findByText("Add all (2)");
  expect(screen.queryByLabelText("Select Alpha")).toBeNull();

  fireEvent.click(screen.getByLabelText("Select this page"));
  click("Add selected (2)");

  await screen.findByText(
    "Every cataloged item is already in this collection.",
  );
  expect(
    api.requests
      .filter((request) => request.path === "/media-items/search")
      .at(-1)?.body,
  ).toMatchObject({ excludeIds: ["a", "e10", "e2", "z"], offset: 0 });
});

it("offers Open Media Library when the catalog itself is empty, not when the owner narrowed it", async () => {
  const api = serveEditor([]);
  // Nothing has been scanned yet.
  api.reply("/media-items/search", { items: [], total: 0 }, "POST");
  const { openProgram } = mountEditor();

  await screen.findByText(
    "The catalog is empty. Scan a media root in Media Library.",
  );
  click("Open Media Library");
  expect(openProgram).toHaveBeenCalledWith("media");

  fireEvent.change(screen.getByLabelText("Find media"), {
    target: { value: "pilot" },
  });
  await screen.findByText(
    "No cataloged media outside this collection matches this search.",
  );
  expect(
    screen.queryByRole("button", { name: "Open Media Library" }),
  ).toBeNull();
});

it("says nothing about the catalog while the page without the filter is still read", async () => {
  const api = serveEditor([]);
  api.reply("/media-roots", []);
  api.reply("/media-items/search", { items: [], total: 0 }, "POST");
  mountEditor();
  await screen.findByText(/^The catalog is empty/);
  toggleMissing();
  await screen.findByText(
    "No cataloged media outside this collection matches these filters.",
  );

  api.hold("/media-items/search", "POST");
  const reads = api.requestsTo("/media-items/search").length;
  toggleMissing();
  await waitFor(() =>
    expect(api.requestsTo("/media-items/search")).toHaveLength(reads + 1),
  );
  expect(screen.queryByText(/The catalog is empty/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Open Media Library" }),
  ).toBeNull();

  // The answer may say it: here nothing is there at all.
  await act(async () => {
    api.release("/media-items/search", { items: [], total: 0 }, "POST");
  });
  await screen.findByText(/^The catalog is empty/);
});

it("toggles catalog and member rows from anywhere on the row except its buttons", async () => {
  renderEditor(["z", "a"]);
  const box = (label: string) =>
    screen.getByLabelText<HTMLInputElement>(label).checked;

  fireEvent.click(await screen.findByText("Episode 2"));
  expect(box("Select Episode 2")).toBe(true);
  fireEvent.click(screen.getByText("Episode 2"));
  expect(box("Select Episode 2")).toBe(false);
  fireEvent.click(screen.getByText("Episode 10"));
  fireEvent.click(
    within(screen.getByRole("group", { name: "Add from catalog" })).getByRole(
      "button",
      { name: "Clear selection" },
    ),
  );
  expect(box("Select Episode 10")).toBe(false);

  fireEvent.click(screen.getByText("Zulu"));
  expect(box("Select member Zulu")).toBe(true);
  click("Move Zulu up");
  expect(memberOrder()).toEqual(["Zulu", "Alpha"]);
  expect(box("Select member Zulu")).toBe(true);
  expect(box("Select member Alpha")).toBe(false);

  click("Remove selected (1)");
  expect(memberOrder()).toEqual(["Alpha"]);
});

it("shift-clicks a catalog range from rows or checkboxes to the clicked row's new state", async () => {
  renderEditor([]);
  const box = (label: string) =>
    screen.getByLabelText<HTMLInputElement>(label).checked;

  fireEvent.click(await screen.findByText("Alpha"));
  fireEvent.click(screen.getByText("Episode 10"), { shiftKey: true });
  expect(
    ["Alpha", "Zulu", "Episode 10", "Episode 2"].map((title) =>
      box(`Select ${title}`),
    ),
  ).toEqual([true, true, true, false]);

  fireEvent.click(screen.getByLabelText("Select Zulu"), { shiftKey: true });
  expect(
    ["Alpha", "Zulu", "Episode 10", "Episode 2"].map((title) =>
      box(`Select ${title}`),
    ),
  ).toEqual([true, false, false, false]);
});

it("shift-clicks a member range through the filtered order only", async () => {
  renderEditor(["e10", "z", "a", "e2"]);
  await screen.findByLabelText("Select member Zulu");
  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "episode" },
  });

  fireEvent.click(screen.getByText("Episode 10"));
  fireEvent.click(screen.getByText("Episode 2"), { shiftKey: true });
  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "" },
  });
  expect(
    screen.getByRole("button", { name: "Remove selected (2)" }),
  ).toBeTruthy();
  expect(
    screen.getByLabelText<HTMLInputElement>("Select member Alpha").checked,
  ).toBe(false);
});

it("removes every member the filter shows and keeps choices it hides", async () => {
  renderEditor(["e10", "z", "a", "e2"]);
  fireEvent.click(await screen.findByLabelText("Select member Zulu"));
  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "episode" },
  });

  click("Remove all (2)");
  expect(screen.getByText("No members match this filter.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "" },
  });
  expect(memberOrder()).toEqual(["Alpha", "Zulu"]);
  click("Remove selected (1)");
  expect(memberOrder()).toEqual(["Alpha"]);
});

it("filters without renumbering, moves to a position, sorts and discards back to the saved order", async () => {
  renderEditor(["e10", "z", "a", "e2"]);
  await screen.findByLabelText("Select member Zulu");

  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "episode" },
  });
  expect(memberOrder()).toEqual(["Episode 10", "Episode 2"]);
  fireEvent.click(screen.getByLabelText("Select all shown members"));
  fireEvent.change(screen.getByLabelText("Filter members"), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("Target position"), {
    target: { value: "2" },
  });
  click("Move to position");
  expect(memberOrder()).toEqual(["Alpha", "Episode 10", "Episode 2", "Zulu"]);

  click("Sort all by path");
  expect(memberOrder()).toEqual(["Alpha", "Zulu", "Episode 2", "Episode 10"]);

  click("Discard changes");
  expect(memberOrder()).toEqual(["Episode 10", "Alpha", "Zulu", "Episode 2"]);
  expect(screen.queryByText(/Unsaved changes/)).toBeNull();
});

it("searches with Enter in Find media and Filter members, never adding, removing, renaming, or saving", async () => {
  const { api } = renderEditor(["z", "a"]);
  fireEvent.click(await screen.findByLabelText("Select Episode 2"));
  fireEvent.click(screen.getByLabelText("Select member Zulu"));

  pressEnter(screen.getByLabelText<HTMLInputElement>("Find media"));
  pressEnter(screen.getByLabelText<HTMLInputElement>("Filter members"));

  expect(memberOrder()).toEqual(["Alpha", "Zulu"]);
  expect(screen.queryByText(/Unsaved changes/)).toBeNull();
  expect(
    api.requests.filter((request) => ["PUT", "PATCH"].includes(request.method)),
  ).toEqual([]);
});

it("labels a missing member as not airing until its file returns, with an icon beside the text", async () => {
  renderEditor(["z", "a"]);

  const zulu = (await screen.findByLabelText("Select member Zulu")).closest(
    "tr",
  )!;
  const alpha = screen.getByLabelText("Select member Alpha").closest("tr")!;

  expect(
    within(zulu).getByText("Missing — won't air until the file returns"),
  ).toBeTruthy();
  expect(within(zulu).getByRole("img", { name: "Warning" })).toBeTruthy();
  expect(within(alpha).queryByText(/Missing/)).toBeNull();
});

// One catalog item per availability: Alpha available, Zulu missing, Unreadable could not be read.
const EVERY_AVAILABILITY = ["z", "a", UNREADABLE.id];

// The line under a row's title: what the row says and the full path it keeps for hovering.
function fileLine(row: HTMLElement) {
  const line = row.querySelector<HTMLElement>(".path-cell")!;
  return [line.textContent, line.title];
}

it("names each member's availability beside its file name, keeping the full path for hovering", async () => {
  renderEditor(EVERY_AVAILABILITY, adminFixtures.collections[0], [UNREADABLE]);

  const row = async (title: string) =>
    (await screen.findByLabelText(`Select member ${title}`)).closest("tr")!;
  expect(fileLine(await row("Alpha"))).toEqual([
    "alpha.mp4",
    "/media/alpha.mp4",
  ]);
  // The missing label already says Missing, so the file line does not repeat it.
  const zulu = await row("Zulu");
  expect(fileLine(zulu)).toEqual(["zulu.mp4", "/media/zulu.mp4"]);
  expect(within(zulu).getAllByText(/Missing/)).toHaveLength(1);
  expect(fileLine(await row("Unreadable"))).toEqual([
    "Could not be read · unreadable.mkv",
    "/media/shows/unreadable.mkv",
  ]);
  expect(screen.queryByText(/probe_failed/)).toBeNull();
});

it("names each catalog item's availability beside its file name in the picker", async () => {
  renderEditor([], adminFixtures.collections[0], [UNREADABLE]);

  const row = async (title: string) =>
    (await screen.findByLabelText(`Select ${title}`)).closest("tr")!;
  expect(fileLine(await row("Alpha"))).toEqual([
    "alpha.mp4",
    "/media/alpha.mp4",
  ]);
  expect(fileLine(await row("Zulu"))).toEqual([
    "Missing · zulu.mp4",
    "/media/zulu.mp4",
  ]);
  expect(fileLine(await row("Unreadable"))).toEqual([
    "Could not be read · unreadable.mkv",
    "/media/shows/unreadable.mkv",
  ]);
  expect(screen.queryByText(/probe_failed/)).toBeNull();
});

it("names each read-only member's availability beside its file name in an automatic collection", async () => {
  renderEditor(EVERY_AVAILABILITY, officeCollection, [UNREADABLE]);

  const row = async (title: string) =>
    (await screen.findByText(title)).closest("tr")!;
  expect(fileLine(await row("Alpha"))).toEqual([
    "alpha.mp4",
    "/media/alpha.mp4",
  ]);
  const zulu = await row("Zulu");
  expect(fileLine(zulu)).toEqual(["zulu.mp4", "/media/zulu.mp4"]);
  expect(within(zulu).getAllByText(/Missing/)).toHaveLength(1);
  expect(fileLine(await row("Unreadable"))).toEqual([
    "Could not be read · unreadable.mkv",
    "/media/shows/unreadable.mkv",
  ]);
});

it("explains incomplete maintenance in the automatic editor", async () => {
  renderEditor(["e2", "e10"], {
    ...officeCollection,
    maintenanceIncomplete: true,
  });

  expect(
    await screen.findByText(
      /Some media's TMDB data expired, so their membership could not be checked/,
    ),
  ).toBeTruthy();
});

it("reports a failed maintenance in one sentence, keeping the stored text as a tooltip", async () => {
  renderEditor(["e2", "e10"], {
    ...officeCollection,
    maintenanceError: "disk I/O error",
  });

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(
    /^This collection could not be updated; kraziTV will try again after the next scan\. Its members are as of /,
  );
  expect(alert.getAttribute("title")).toBe("disk I/O error");
});

it("confirms a rename in its own sentence, since saves are otherwise silent", async () => {
  const { api } = renderEditor(["a"]);
  api.reply(
    "/media-collections/favorites",
    { ...adminFixtures.collections[0], name: "Weeknights" },
    "PATCH",
  );
  await screen.findByText("Alpha");

  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Weeknights" },
  });
  click("Rename");

  expect(await screen.findByText("Renamed to Weeknights.")).toBeTruthy();
  expect(
    api.requests.find((request) => request.method === "PATCH")?.body,
  ).toEqual({ name: "Weeknights" });
});

it("retires the rename sentence once a later write starts, so its error stands alone", async () => {
  const { api } = renderEditor(["a"]);
  api.reply(
    "/media-collections/favorites",
    { ...adminFixtures.collections[0], name: "Weeknights" },
    "PATCH",
  );
  api.reply(
    "/media-collections/favorites",
    { error: { code: "request_failed", message: "The disk is full." } },
    "DELETE",
    500,
  );
  await screen.findByText("Alpha");
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Weeknights" },
  });
  click("Rename");
  await screen.findByText("Renamed to Weeknights.");

  click("Delete collection");
  click("Delete collection permanently");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("The disk is full.");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(screen.getByRole("alert").textContent).toBe("The disk is full.");
  expect(screen.queryByText("Renamed to Weeknights.")).toBeNull();
});

it("shows an automatic collection's criterion and members read-only while allowing rename and delete", async () => {
  renderEditor(["e2", "e10"], officeCollection);

  await screen.findByText("Episode 10");

  expect(screen.getByText("TV series: The Office")).toBeTruthy();
  expect(screen.getByText(/^Last updated /)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  expect(screen.queryByLabelText(/^Select member /)).toBeNull();
  expect(screen.queryByLabelText("Find media")).toBeNull();
  expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Delete collection" }),
  ).toBeTruthy();
});

it("shows a folder collection's folder, with no way to change it", async () => {
  renderEditor(["e2"], {
    ...officeCollection,
    criterion: { kind: "folder", path: "/media/clips/Ads" },
    criterionLabel: "Ads",
  });

  await screen.findByText("Folder: Ads");

  expect(
    screen.queryByRole("button", { name: "Change criterion…" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Convert to manual…" }),
  ).toBeTruthy();
});

it.each([
  { state: "an automatic", collection: officeCollection },
  { state: "a manual", collection: adminFixtures.collections[0] },
])(
  "marks a commercial, and no show, on its member row in $state collection",
  async ({ collection }) => {
    const ad: MediaItem = {
      ...episodes[0],
      id: "ad",
      title: "Slinky",
      path: "/tv/show/slinky.mkv",
      clipType: "commercial",
    };
    renderEditor(["e2", "ad"], collection, [ad]);

    const row = (title: string) =>
      within(screen.getByText(title).closest("tr")!);
    await screen.findByText("Slinky");
    expect(row("Slinky").getByText("Commercial")).toBeTruthy();
    expect(row("Episode 2").queryByText("Show")).toBeNull();
  },
);

it("excludes a member, lists excluded items labelled with whether they still qualify, and restores one", async () => {
  const { api } = renderEditor(["e2", "e10"], officeCollection);
  const exclusions = "/media-collections/office/exclusions";
  api.reply(`${exclusions}/e2`, null, "PUT", 204);
  api.reply(`${exclusions}/z`, null, "DELETE", 204);
  api.reply(exclusions, [
    {
      mediaItemId: "z",
      title: "Alpha",
      path: "/media/alpha.mp4",
      status: "available",
      durationMs: 1_200_000,
      qualifies: false,
    },
    {
      mediaItemId: "a",
      title: "Zulu",
      path: "/media/zulu.mp4",
      status: "missing",
      durationMs: 1_300_000,
      qualifies: null,
    },
  ]);
  await screen.findByText("Episode 10");

  click("Exclude Episode 2 from this collection");
  await waitFor(() =>
    expect(api.requestsTo(`${exclusions}/e2`)[0]?.method).toBe("PUT"),
  );
  fireEvent.click(screen.getByLabelText("Show excluded"));

  const excluded = await screen.findByRole("table", { name: "Excluded media" });
  const row = within(excluded).getByText("Alpha").closest("tr")!;
  expect(within(row).getByText("Excluded")).toBeTruthy();
  expect(within(row).getByText("No longer matches")).toBeTruthy();
  expect(fileLine(row)).toEqual(["alpha.mp4", "/media/alpha.mp4"]);
  const unknown = within(excluded).getByText("Zulu").closest("tr")!;
  expect(fileLine(unknown)).toEqual(["Missing · zulu.mp4", "/media/zulu.mp4"]);
  expect(
    within(unknown).getByText("Unknown — its TMDB data expired"),
  ).toBeTruthy();
  fireEvent.click(
    within(row).getByRole("button", { name: "Restore inclusion of Alpha" }),
  );
  await waitFor(() =>
    expect(api.requestsTo(`${exclusions}/z`)[0]?.method).toBe("DELETE"),
  );
});

it("points to conversion for edits and converts an automatic collection to manual after confirmation", async () => {
  const { api } = renderEditor(["e2", "e10"], officeCollection);
  const conversion = "/media-collections/office/conversion";
  const conversions = () =>
    api.requestsTo(conversion).filter(({ method }) => method === "POST");
  api.reply(
    conversion,
    {
      id: "office",
      name: "The Office",
      maintenanceMode: "manual",
      criterion: null,
      criterionLabel: null,
      maintainedAt: null,
      maintenanceError: null,
      maintenanceIncomplete: null,
    },
    "POST",
  );
  await screen.findByText("Episode 10");
  expect(
    screen.getByText(
      /To add media or change the order, convert this collection to manual/,
    ),
  ).toBeTruthy();

  click("Convert to manual…");
  const dialog = screen.getByRole("dialog", { name: "Convert to manual" });
  expect(conversions()).toHaveLength(0);
  await clickWhenEnabled(
    within(dialog).getByRole("button", {
      name: "Convert to manual collection",
    }),
  );
  expect(within(dialog).queryByText(/for breaks only/)).toBeNull();

  await waitFor(() => expect(conversions()).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("says how many files for breaks a conversion puts on the air, as the server counts them now, before it can be confirmed", async () => {
  const { api } = renderEditor(["e2", "e10"], officeCollection);
  await screen.findByText("1 of 2 can air");
  // One was typed as a clip after the collection's window opened.
  const conversion = "/media-collections/office/conversion";
  api.hold(conversion);

  click("Convert to manual…");
  const dialog = screen.getByRole("dialog", { name: "Convert to manual" });
  const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "Convert to manual collection",
  });
  expect(confirm.disabled).toBe(true);
  api.release(conversion, { newlyAiringCount: 1 });

  await within(dialog).findByText(
    "1 file for breaks only will air as a program after converting, like the rest.",
  );
  expect(confirm.disabled).toBe(false);
});

it("changes an automatic collection's criterion after previewing it with the collection's exclusions", async () => {
  const { api } = renderEditor(["e2", "e10"], officeCollection);
  api.reply("/media-collections/series", catalogSeries);
  api.reply(
    "/media-collections/previews",
    [
      {
        position: 0,
        mediaItemId: "z",
        title: "Alpha",
        path: "/media/alpha.mp4",
        status: "available",
        durationMs: 1_200_000,
      },
    ],
    "POST",
  );
  api.reply("/media-collections/office", officeCollection, "PATCH");
  await screen.findByText("Episode 10");

  click("Change criterion…");
  const dialog = screen.getByRole("dialog", { name: "Change criterion" });
  await within(dialog).findByRole("option", { name: /^The Office/ });
  fireEvent.change(within(dialog).getByLabelText("Series"), {
    target: { value: "8592" },
  });
  await within(dialog).findByText("1 episode in this order");
  await clickWhenEnabled(
    within(dialog).getByRole("button", { name: "Apply criterion" }),
  );

  await waitFor(() =>
    expect(
      api.requests.find((request) => request.method === "PATCH")?.body,
    ).toEqual({ criterion: { kind: "series", tmdbId: 8592 } }),
  );
  expect(api.requestsTo("/media-collections/previews").at(-1)?.body).toEqual({
    criterion: { kind: "series", tmdbId: 8592 },
    mediaCollectionId: "office",
  });
});
