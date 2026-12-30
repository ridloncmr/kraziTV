// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProgramId } from "../../../desktop/contracts.js";
import type { Bucket } from "../../../http/contracts/channel-buckets.js";
import type { MediaCollectionSummary } from "../../../http/contracts/collections.js";
import {
  adminFixtures,
  collectionWith,
  favoritesAssignment,
} from "../../../testing/admin-fixtures.js";
import { applyStylesheet } from "../../../testing/apply-stylesheet.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { clickWhenEnabled } from "../../../testing/click-when-enabled.js";
import { officeCollection } from "../../../testing/collection-api.js";

// jsdom lays nothing out, so it has no scrolling to stand in for.
const scrollIntoView = vi.fn<(this: Element) => void>();
Element.prototype.scrollIntoView = scrollIntoView;

afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
  vi.unstubAllGlobals();
});

const BUCKETS = "/channels/one/buckets";
const COMMERCIALS = `${BUCKETS}/commercial`;

const retro = collectionWith("retro", "90s ads", {
  clipTypes: ["commercial"],
});
// One commercial among shows is enough to be listed under the type.
const mixed = collectionWith("mixed", "Mixed tapes", {
  clipTypes: ["show", "commercial"],
});
const GONE = collectionWith("gone", "Deleted ads", {
  clipTypes: ["commercial"],
});
const [ALPHA] = adminFixtures.media;

// Opens the Breaks tab over `filled` and the Add dialog of the named bucket.
async function openAdd(
  filled: Parameters<typeof serveBuckets>[1] = {},
  bucketName = "Commercials",
  collections: MediaCollectionSummary[] = [retro, mixed, officeCollection],
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  api.reply("/media-collections", collections);
  // The catalog holds one show, so only an unfiltered page lists it.
  api.handle("/media-items", ({ query }) => {
    const items = query.has("clipType") ? [] : [ALPHA];
    return api.response({ items, total: items.length });
  });
  const held = serveBuckets(api, filled, [
    ...collections
      .filter((collection) => collection !== GONE)
      .map(({ id, name }) => bucketCollection(id, name)),
    bucketFile(ALPHA.id, ALPHA.title),
  ]);
  vi.stubGlobal("fetch", api.fetch);
  const openProgram = vi.fn<(id: ProgramId) => void>();
  await openChannelTab(api, "Breaks", adminFixtures.channels[0], openProgram);
  const group = await screen.findByRole("group", { name: bucketName });
  const opener = within(group).getByRole("button", { name: "Add…" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = within(
    await screen.findByRole("dialog", { name: `Add to ${bucketName}` }),
  );
  return { api, held, dialog, group: within(group), opener, openProgram };
}

type Dialog = Awaited<ReturnType<typeof openAdd>>["dialog"];

const pick = async (dialog: Dialog, name: RegExp) =>
  fireEvent.click(await dialog.findByRole("checkbox", { name }));

const resultCount = (dialog: Dialog) =>
  within(dialog.getByRole("list", { name: "Search results" })).queryAllByRole(
    "checkbox",
  ).length;

const names = (held: Awaited<ReturnType<typeof openAdd>>["held"]) =>
  held.get("commercial")?.map(({ name }) => name);

it.each<[string, string, Bucket]>([
  ["Commercials", "Commercial", "commercial"],
  ["Filler", "Filler", "filler"],
  ["Promos", "Promo", "promo"],
  ["Bumpers", "Bumper", "bumper"],
  ["Station IDs", "Station ID", "station_id"],
  ["Infomercials", "Infomercial", "infomercial"],
])("opens %s on its own type, for files too", async (name, label, type) => {
  const { api, dialog } = await openAdd({}, name);

  const only = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: `Only collections with a file marked ${label}`,
  });
  expect(only.checked).toBe(true);

  fireEvent.click(dialog.getByRole("radio", { name: "Single items" }));
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", {
      name: `Only files marked ${label}`,
    }).checked,
  ).toBe(true);
  await dialog.findByText(
    `No file is marked ${label} yet. Clear the box above to see them all.`,
  );
  expect(
    api.requestsTo("/media-items").at(-1)?.query.getAll("clipType"),
  ).toEqual([type]);
});

it("lists collections holding one of the type, and everything once that is cleared", async () => {
  const { api, dialog } = await openAdd();
  await dialog.findByRole("checkbox", { name: /90s ads/ });
  expect(dialog.getByRole("checkbox", { name: /Mixed tapes/ })).toBeTruthy();
  expect(dialog.queryByRole("checkbox", { name: /The Office/ })).toBeNull();

  await pick(dialog, /^Only collections/);
  expect(
    dialog.getByRole("checkbox", { name: "The Office TV series" }),
  ).toBeTruthy();

  // The same clearing holds for files, and sends no type.
  fireEvent.click(dialog.getByRole("radio", { name: "Single items" }));
  await dialog.findByRole("checkbox", { name: /^Alpha/ });
  expect(api.requestsTo("/media-items").at(-1)?.query.has("clipType")).toBe(
    false,
  );
});

it("says that no collection holds the type yet, and how to see them all", async () => {
  const { dialog } = await openAdd({}, "Commercials", [officeCollection]);
  await dialog.findByText(
    "No collection has a file marked Commercial yet. Clear the box above to see them all.",
  );
});

it("saves what the bucket held, with its hours, then the picks in order, and closes", async () => {
  const hours = { startMinute: 1320, endMinute: 240 };
  const { api, dialog, group, opener } = await openAdd({
    commercial: [bucketFile("cola", "Cola spot", { hours })],
  });
  await pick(dialog, /^Only collections/);
  await pick(dialog, /The Office/);
  await pick(dialog, /90s ads/);
  await clickWhenEnabled(dialog.getByRole("button", { name: "Add (2)" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.requestsTo(COMMERCIALS).map(({ body }) => body)).toEqual([
    {
      fingerprint: expect.any(String) as string,
      members: [
        { source: { kind: "media_item", mediaItemId: "cola" }, hours },
        {
          source: { kind: "collection", mediaCollectionId: "office" },
          hours: null,
        },
        {
          source: { kind: "collection", mediaCollectionId: "retro" },
          hours: null,
        },
      ],
    },
  ]);
  // The read after the write lists and counts them.
  await group.findByText("90s ads");
  expect(group.getByText("The Office")).toBeTruthy();
  expect(document.activeElement).toBe(opener);

  // Opening again starts with nothing picked.
  fireEvent.click(opener);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled,
  ).toBe(true);
});

it("cannot pick what the bucket already holds, one by one or with Select all", async () => {
  const { dialog } = await openAdd({
    commercial: [bucketCollection("retro", "90s ads")],
  });
  const already = await dialog.findByRole<HTMLInputElement>("checkbox", {
    name: /90s ads .* already in Commercials/,
  });
  expect(already.disabled).toBe(true);

  await pick(dialog, /^Select all/);
  expect(already.checked).toBe(false);
  expect(dialog.getByRole("button", { name: "Add (1)" })).toBeTruthy();
});

it("keeps the picks and says why when the bucket changed elsewhere, then adds them to what it holds now", async () => {
  const { api, held, dialog } = await openAdd({
    commercial: [bucketFile("cola", "Cola spot")],
  });
  await pick(dialog, /90s ads/);
  await pick(dialog, /Mixed tapes/);
  // Another browser swaps the ad and adds one of the same picks.
  held.set("commercial", [
    bucketFile("soap", "Soap spot"),
    bucketCollection("mixed", "Mixed tapes"),
  ]);
  await clickWhenEnabled(dialog.getByRole("button", { name: "Add (2)" }));

  expect((await dialog.findByRole("alert")).textContent).toBe(
    "This list was changed somewhere else, so nothing was saved.",
  );
  expect(names(held)).toEqual(["Soap spot", "Mixed tapes"]);
  // Only the pick the bucket does not hold is left to add.
  const again = await dialog.findByRole("button", { name: "Add (1)" });
  expect(api.readAfterLastWrite(BUCKETS)).toBe(true);
  expect(dialog.getByRole("button", { name: "Remove 90s ads" })).toBeTruthy();
  expect(dialog.getByRole("alert")).toBeTruthy();

  await clickWhenEnabled(again);
  await waitFor(() =>
    expect(names(held)).toEqual(["Soap spot", "Mixed tapes", "90s ads"]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("adds nothing twice when the answer to a save never arrives", async () => {
  const { api, held, dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const answer = await api.fetch(...sent);
    if (sent[1]?.method === "PUT") throw new TypeError("Failed to fetch");
    return answer;
  });
  fireEvent.click(dialog.getByRole("button", { name: "Add (1)" }));

  // It was saved, so the picker now shows it as held and has nothing to add.
  await dialog.findByRole("checkbox", { name: /already in Commercials/ });
  expect(dialog.getByRole("alert")).toBeTruthy();
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled,
  ).toBe(true);
  expect(names(held)).toEqual(["90s ads"]);
});

it("says so when a pick has left the library, and adds the rest once it is removed", async () => {
  const { held, dialog } = await openAdd({}, "Commercials", [
    retro,
    mixed,
    // Listed by the read, and deleted before the write.
    GONE,
  ]);
  await pick(dialog, /90s ads/);
  await pick(dialog, /Deleted ads/);
  await clickWhenEnabled(dialog.getByRole("button", { name: "Add (2)" }));

  expect((await dialog.findByRole("alert")).textContent).toBe(
    "Deleted ads could not be added: it is no longer in your library, so nothing was saved. Remove it under Selected, then add the rest.",
  );
  fireEvent.click(dialog.getByRole("button", { name: "Remove Deleted ads" }));
  await clickWhenEnabled(dialog.getByRole("button", { name: "Add (1)" }));
  await waitFor(() => expect(names(held)).toEqual(["90s ads"]));
});

it.each([
  [
    "names a file that has left the library",
    { mediaItemIds: [ALPHA.id] },
    /^Alpha could not be added: it is no longer/,
  ],
  [
    "names no pick when the refusal is about none of them",
    {},
    /^Something you picked/,
  ],
])("%s", async (_, details, words) => {
  const { api, dialog } = await openAdd();
  fireEvent.click(dialog.getByRole("radio", { name: "Single items" }));
  await pick(dialog, /^Only files/);
  await pick(dialog, /^Alpha/);
  api.reply(
    COMMERCIALS,
    { error: { code: "media_item_not_found", message: "Gone", ...details } },
    "PUT",
    400,
  );
  fireEvent.click(dialog.getByRole("button", { name: "Add (1)" }));

  expect((await dialog.findByRole("alert")).textContent).toMatch(words);
  // The sentence stands once the pick it names is gone from the list.
  await clickWhenEnabled(dialog.getByRole("button", { name: "Remove Alpha" }));
  expect(dialog.getByRole("alert").textContent).toMatch(words);
});

it("keeps the focus in the dialog through a refused save and a removed pick, with the reason in sight", async () => {
  const { api, dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  await pick(dialog, /Mixed tapes/);
  api.hold(COMMERCIALS, "PUT");
  const add = dialog.getByRole("button", { name: "Add (2)" });
  add.focus();
  fireEvent.click(add);

  // Every control is off while it saves, so none of them can hold the focus.
  const waiting = document.activeElement;
  expect(waiting?.matches("button, input, body")).toBe(false);
  expect(scrollIntoView).not.toHaveBeenCalled();
  await waitFor(() => expect(api.requestsTo(COMMERCIALS)).toHaveLength(1));
  api.release(
    COMMERCIALS,
    { error: { code: "schedule_busy", message: "busy" } },
    "PUT",
    503,
  );
  const alert = await dialog.findByRole("alert");
  expect(document.activeElement).toBe(waiting);
  expect(waiting?.contains(alert)).toBe(true);
  expect(scrollIntoView.mock.contexts).toEqual([waiting]);

  // The reason shows a render before the controls come back on, and a button
  // that is off cannot take the focus.
  const remove = dialog.getByRole("button", { name: "Remove 90s ads" });
  await waitFor(() => expect(remove.matches(":disabled")).toBe(false));
  remove.focus();
  fireEvent.click(remove);
  expect(document.activeElement?.textContent).toMatch(/^Selected \(1\)/);
});

it("never breaks a pick's Remove letter by letter beside a long name", async () => {
  applyStylesheet("controls/controls.css");
  const { dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  const remove = dialog.getByRole("button", { name: "Remove 90s ads" });
  expect(getComputedStyle(remove).flexShrink).toBe("0");
});

it("holds Add back while the bucket could not be read again, and keeps the picks", async () => {
  const { api, dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  const failure = { error: { code: "internal_error", message: "no" } };
  api.reply(COMMERCIALS, failure, "PUT", 500);
  api.reply(BUCKETS, failure, "GET", 500);
  fireEvent.click(dialog.getByRole("button", { name: "Add (1)" }));

  await dialog.findByText(
    "You can add once kraziTV has read Commercials again.",
  );
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Add (1)" }).disabled,
  ).toBe(true);
});

it("opens Media Library from the picker when there is nothing to pick", async () => {
  const { dialog, openProgram } = await openAdd({}, "Commercials", []);
  await dialog.findByText("There are no collections yet.");
  expect(resultCount(dialog)).toBe(0);
  fireEvent.click(dialog.getByRole("button", { name: "Open Media Library" }));
  expect(openProgram).toHaveBeenCalledExactlyOnceWith("media");
});

it("still says that a save failed when the owner was on another tab, and keeps the picks", async () => {
  const { api, dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  api.hold(COMMERCIALS, "PUT");
  fireEvent.click(dialog.getByRole("button", { name: "Add (1)" }));
  await waitFor(() => expect(api.requestsTo(COMMERCIALS)).toHaveLength(1));

  fireEvent.click(screen.getByRole("tab", { name: "Lineup" }));
  api.release(
    COMMERCIALS,
    { error: { code: "schedule_busy", message: "busy" } },
    "PUT",
    503,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));

  expect((await dialog.findByRole("alert")).textContent).toMatch(
    /busy saving another change/,
  );
  expect(dialog.getByRole("button", { name: "Add (1)" })).toBeTruthy();
});

it("offers no second save between a refusal and the read after it", async () => {
  const { api, held, dialog } = await openAdd();
  await pick(dialog, /90s ads/);
  const add = dialog.getByRole<HTMLButtonElement>("button", {
    name: "Add (1)",
  });
  held.set("commercial", [bucketFile("soap", "Soap spot")]);
  fireEvent.click(add);
  expect(add.disabled).toBe(true);
  const observer = new MutationObserver(() => {
    if (!add.disabled) setImmediate(() => fireEvent.click(add));
  });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    childList: true,
  });

  // The first is refused, and the next is from the list as it is now.
  await waitFor(() => expect(names(held)).toEqual(["Soap spot", "90s ads"]));
  observer.disconnect();
  expect(api.requestsTo(COMMERCIALS)).toHaveLength(2);
});
