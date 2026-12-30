// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaCollectionSummary } from "../../../http/contracts/collections.js";
import type { CatalogFolder } from "../../../http/contracts/media.js";
import {
  adminFixtures,
  collectionWith,
  favoritesAssignment,
} from "../../../testing/admin-fixtures.js";
import { BrowserApi } from "../../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../../testing/bucket-api.js";
import { openChannelTab } from "../../../testing/channel-tabs.js";
import { clickWhenEnabled } from "../../../testing/click-when-enabled.js";
import { mediaRoot } from "../../../testing/scan-fixtures.js";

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
const TYPE = "/media-items/folder/clip-type";
const COLLECTIONS = "/media-collections";
const CLIPS = "/media/Clips";
const ADS = `${CLIPS}/Ads`;
const [ALPHA] = adminFixtures.media;

const folderCollection = (id: string, name: string, path: string) =>
  collectionWith(id, name, {
    maintenanceMode: "automatic",
    criterion: { kind: "folder", path },
    clipTypes: ["commercial"],
  });

/** Opens Add to Commercials at its Folders, over /media holding Clips, which holds Ads. */
async function openFolders({
  filled = {},
  collections = [],
  ads = {},
  matchedCount = 0,
  bucketName = "Commercials",
  collectionsFail = false,
}: {
  filled?: Parameters<typeof serveBuckets>[1];
  collections?: MediaCollectionSummary[];
  ads?: Partial<CatalogFolder>;
  /** How many files below Ads have an accepted match. */
  matchedCount?: number;
  bucketName?: string;
  /** Whether reading the collections fails until a test replies otherwise. */
  collectionsFail?: boolean;
} = {}) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  api.reply("/media-roots", [
    mediaRoot({ matchCounts: { ...mediaRoot().matchCounts, items: 40 } }),
    mediaRoot({ id: "empty", path: "/new" }),
  ]);
  const folder: CatalogFolder = {
    name: "Ads",
    path: ADS,
    itemCount: 34,
    clipType: "show",
    ...ads,
  };
  const levels: Record<string, unknown> = {
    "/media": {
      folders: [{ ...folder, name: "Clips", path: CLIPS, itemCount: 40 }],
      items: [],
      total: 1,
    },
    [CLIPS]: { folders: [folder], items: [], total: 1 },
    [ADS]: { folders: [], items: [ALPHA], total: 1 },
  };
  api.handle("/media-items/folder", ({ query }) =>
    api.response(levels[query.get("path")!]),
  );
  api.reply("/media-items", { items: [], total: matchedCount });
  // Stores the type, so the folder's row reads it back.
  api.handle(
    TYPE,
    ({ body }) => {
      folder.clipType = (body as CatalogFolder).clipType;
      return api.response({ changedItemCount: 34 });
    },
    "PUT",
  );
  const saved = [...collections];
  api.handle(COLLECTIONS, () =>
    collectionsFail
      ? api.response(failure("internal_error"), 500)
      : api.response(saved),
  );
  const library = [
    ...collections.map(({ id, name }) => bucketCollection(id, name)),
    bucketFile(ALPHA.id, ALPHA.title),
  ];
  // As the server does, a folder that has a collection gets that one back.
  api.handle(
    COLLECTIONS,
    ({ body }) => {
      const { name, criterion } = body as {
        name: string;
        criterion: { path: string };
      };
      const first = saved.find(
        ({ criterion: own }) =>
          own?.kind === "folder" && own.path === criterion.path,
      );
      if (first) return api.response(first);
      const made = folderCollection("made", name, criterion.path);
      saved.push(made);
      library.push(bucketCollection(made.id, name));
      return api.response(made, 201);
    },
    "POST",
  );
  const held = serveBuckets(api, filled, library);
  vi.stubGlobal("fetch", api.fetch);
  const onFolderTyped = vi.fn<() => void>();
  await openChannelTab(
    api,
    "Breaks",
    adminFixtures.channels[0],
    () => {},
    () => {},
    onFolderTyped,
  );
  const group = await screen.findByRole("group", { name: bucketName });
  const opener = within(group).getByRole("button", { name: "Add…" });
  opener.focus();
  fireEvent.click(opener);
  const picker = within(
    await screen.findByRole("dialog", { name: `Add to ${bucketName}` }),
  );
  fireEvent.click(picker.getByRole("radio", { name: "Folders" }));
  return { api, held, saved, picker, opener, onFolderTyped };
}

type Opened = Awaited<ReturnType<typeof openFolders>>;
type Dialog = Opened["picker"];

const open = async (picker: Dialog, name: string) =>
  clickWhenEnabled(await picker.findByRole("button", { name }));

/** Asks for a collection of the named folder's row. */
async function make(picker: Dialog, name: string) {
  const button = await picker.findByRole("button", {
    name: `Make a collection from ${name}`,
  });
  button.focus();
  await clickWhenEnabled(button);
  return within(
    await screen.findByRole("dialog", {
      name: "Make a collection from this folder",
    }),
  );
}

/** Goes down to Ads and asks for a collection of it. */
async function makeAds(picker: Dialog) {
  await open(picker, "/media");
  await open(picker, "Clips");
  return make(picker, "Ads");
}

const box = (dialog: Dialog, name = "commercials") =>
  dialog.findByRole<HTMLInputElement>("checkbox", {
    name: `Also mark this folder as ${name}`,
  });

const add = (dialog: Dialog, name = "Commercials") =>
  clickWhenEnabled(dialog.getByRole("button", { name: `Add to ${name}` }));

/** Every write sent, in order, as its path and body. */
const writes = (api: BrowserApi) =>
  api.requests
    .filter(({ method }) => method !== "GET")
    .map(({ path, body }) => [path, body]);

const pathNames = (picker: Dialog) =>
  within(picker.getByRole("navigation", { name: "Folder" }))
    .getAllByRole("listitem")
    .map((part) => part.textContent);

const names = (held: Opened["held"]) =>
  held.get("commercial")?.map(({ name }) => name);

const failure = (code: string) => ({ error: { code, message: "for logs" } });

it("opens two levels down from the media roots and goes back by the path", async () => {
  const { api, picker } = await openFolders();
  await open(picker, "/media");
  await open(picker, "Clips");
  await open(picker, "Ads");

  expect(pathNames(picker)).toEqual(["Media roots", "/media", "Clips", "Ads"]);
  // The files show what the folder holds, and cannot be picked.
  await picker.findByText("Alpha");
  expect(picker.queryByRole("checkbox")).toBeNull();
  expect(document.activeElement).toBe(
    picker.getByRole("navigation", { name: "Folder" }),
  );
  expect(
    api.requestsTo("/media-items/folder").map(({ query }) => query.get("path")),
  ).toEqual(["/media", CLIPS, ADS]);

  await open(picker, "/media");
  await picker.findByRole("button", { name: "Clips" });
  await open(picker, "Media roots");
  expect(pathNames(picker)).toEqual(["Media roots"]);
  // A root with no file yet has nothing to make a collection of.
  expect(
    picker.getByRole<HTMLButtonElement>("button", {
      name: "Make a collection from /new",
    }).disabled,
  ).toBe(true);
});

it("marks the folder, makes its collection, and adds it to the end of the bucket", async () => {
  const { api, held, picker, opener, onFolderTyped } = await openFolders({
    filled: { commercial: [bucketFile("cola", "Cola spot")] },
  });
  const dialog = await makeAds(picker);
  await waitFor(async () => expect((await box(dialog)).checked).toBe(true));
  expect(dialog.getByText(ADS)).toBeTruthy();
  dialog.getByText(
    "Makes the collection “Ads” from all 34 files in this folder and the folders below it, and adds it to Commercials. New files there join it after a scan.",
  );
  // One matched file is enough to know, and only this folder is asked about.
  expect(
    Object.fromEntries(api.requestsTo("/media-items").at(-1)!.query),
  ).toMatchObject({
    matchState: "matched",
    folderRootId: "root",
    folderPath: ADS,
    limit: "1",
  });
  await add(dialog);

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writes(api)).toEqual([
    [TYPE, { mediaRootId: "root", path: ADS, clipType: "commercial" }],
    [
      COLLECTIONS,
      {
        name: "Ads",
        criterion: { kind: "folder", mediaRootId: "root", path: ADS },
      },
    ],
    [
      COMMERCIALS,
      {
        fingerprint: expect.any(String) as string,
        members: [
          { source: { kind: "media_item", mediaItemId: "cola" }, hours: null },
          {
            source: { kind: "collection", mediaCollectionId: "made" },
            hours: null,
          },
        ],
      },
    ],
  ]);
  expect(names(held)).toEqual(["Cola spot", "Ads"]);
  expect(onFolderTyped).toHaveBeenCalledOnce();
  // A dialog gives the focus back just after it has left the page.
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

it("starts unticked over a matched file and then sets no type", async () => {
  const { api, held, picker, onFolderTyped } = await openFolders({
    matchedCount: 3,
  });
  const dialog = await makeAds(picker);
  await dialog.findByText(/^This starts unticked because TMDB knows/);
  expect((await box(dialog)).checked).toBe(false);
  await add(dialog);

  await waitFor(() => expect(names(held)).toEqual(["Ads"]));
  expect(api.requestsTo(TYPE)).toEqual([]);
  expect(onFolderTyped).not.toHaveBeenCalled();
});

it("starts unticked when it could not be learned whether files are matched", async () => {
  const { api, picker } = await openFolders();
  api.reply("/media-items", failure("internal_error"), "GET", 500);
  const dialog = await makeAds(picker);
  await dialog.findByText(
    /^This starts unticked because kraziTV could not find out whether TMDB knows any of these files\./,
  );
  expect((await box(dialog)).checked).toBe(false);
  // Adding still works, so nothing reads as having failed.
  expect(dialog.queryByRole("alert")).toBeNull();
});

it("says when the collections could not be read, and reads them again", async () => {
  const { api, picker } = await openFolders({ collectionsFail: true });
  const dialog = await makeAds(picker);
  expect((await dialog.findByRole("alert")).textContent).toMatch(
    /^kraziTV hit a problem/,
  );
  await box(dialog);
  await waitFor(() => expect(screen.queryByText(/^Working…/)).toBeNull());
  expect(
    dialog.getByRole<HTMLButtonElement>("button", {
      name: "Add to Commercials",
    }).disabled,
  ).toBe(true);

  api.reply(COLLECTIONS, []);
  const refresh = dialog.getByRole("button", { name: "Refresh" });
  refresh.focus();
  fireEvent.click(refresh);
  await dialog.findByText(/^Makes the collection “Ads”/);
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(document.activeElement).not.toBe(document.body);
});

it("words the box for the bucket and sets that bucket's type", async () => {
  const { api, held, picker } = await openFolders({
    bucketName: "Station IDs",
  });
  const dialog = await makeAds(picker);
  await waitFor(async () =>
    expect((await box(dialog, "station IDs")).checked).toBe(true),
  );
  await add(dialog, "Station IDs");

  await waitFor(() => expect(held.get("station_id")).toHaveLength(1));
  expect(api.requestsTo(TYPE)[0].body).toMatchObject({
    clipType: "station_id",
  });
});

it("offers no box on a folder that already has a type", async () => {
  const { api, held, picker } = await openFolders({
    ads: { clipType: "promo" },
  });
  const dialog = await makeAds(picker);
  await dialog.findByText(/^Makes the collection/);
  expect(dialog.queryByRole("checkbox")).toBeNull();
  await add(dialog);

  await waitFor(() => expect(names(held)).toEqual(["Ads"]));
  expect(api.requestsTo(TYPE)).toEqual([]);
});

it("adds the collection a folder already has, and makes none", async () => {
  const { held, saved, picker } = await openFolders({
    collections: [folderCollection("old", "Old ads", ADS)],
  });
  const dialog = await makeAds(picker);
  await dialog.findByText(/^“Old ads” is already a collection of this folder/);
  await add(dialog);

  await waitFor(() => expect(names(held)).toEqual(["Old ads"]));
  expect(saved).toHaveLength(1);
});

it("has nothing to add when the bucket holds the folder's collection", async () => {
  const { picker } = await openFolders({
    filled: { commercial: [bucketCollection("old", "Old ads")] },
    collections: [folderCollection("old", "Old ads", ADS)],
  });
  const dialog = await makeAds(picker);
  await dialog.findByText(
    "“Old ads”, the collection of this folder, is already in Commercials.",
  );
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(
    dialog.getByRole<HTMLButtonElement>("button", {
      name: "Add to Commercials",
    }).disabled,
  ).toBe(true);
});

it("keeps other picks waiting, and says the folder was added", async () => {
  const { held, picker } = await openFolders({
    collections: [
      collectionWith("retro", "90s ads", { clipTypes: ["commercial"] }),
    ],
  });
  fireEvent.click(picker.getByRole("radio", { name: "Collections" }));
  fireEvent.click(await picker.findByRole("checkbox", { name: /90s ads/ }));
  fireEvent.click(picker.getByRole("radio", { name: "Folders" }));
  await add(await makeAds(picker));

  await picker.findByText(
    "“Ads” was added to Commercials. Click Add to add what you selected too.",
  );
  // The row shows the type the folder was just given.
  const row = picker.getByRole("button", { name: "Ads" }).closest("tr")!;
  await within(row).findByText("Commercial");
  await clickWhenEnabled(picker.getByRole("button", { name: "Add (1)" }));
  await waitFor(() => expect(names(held)).toEqual(["Ads", "90s ads"]));
});

it.each([
  {
    stage: "type",
    path: TYPE,
    method: "PUT",
    code: "folder_not_found",
    words:
      "Marking the folder as commercials failed, so no collection was made. This folder has no cataloged files any more. Close this and choose another.",
    retried: [TYPE, COLLECTIONS, COMMERCIALS],
  },
  {
    stage: "collection",
    path: COLLECTIONS,
    method: "POST",
    code: "schedule_busy",
    words:
      "The folder is marked as commercials. Making its collection failed, so nothing was added. kraziTV is busy saving another change. Try again in a moment.",
    retried: [COLLECTIONS, COMMERCIALS],
  },
  {
    stage: "bucket",
    path: COMMERCIALS,
    method: "PUT",
    code: "bucket_out_of_date",
    words:
      "The folder is marked as commercials. The collection “Ads” is ready, but adding it to Commercials failed. Commercials was changed somewhere else at the same time. Try again to add to what it holds now.",
    retried: [COLLECTIONS, COMMERCIALS],
  },
])(
  "says the $stage write failed, and trying again does only what is left",
  async ({ path, method, code, words, retried }) => {
    const { api, held, saved, picker } = await openFolders();
    const dialog = await makeAds(picker);
    // Fails once, then answers as it would have.
    const { fetch } = api;
    let isRefused = false;
    vi.stubGlobal("fetch", (...sent: Parameters<BrowserApi["fetch"]>) => {
      const isFailing =
        !isRefused &&
        typeof sent[0] === "string" &&
        sent[0].endsWith(path) &&
        sent[1]?.method === method;
      if (!isFailing) return fetch(...sent);
      isRefused = true;
      return Promise.resolve(api.response(failure(code), 409));
    });
    const submit = dialog.getByRole("button", { name: "Add to Commercials" });
    submit.focus();
    await clickWhenEnabled(submit);

    const alert = await dialog.findByRole("alert");
    expect(alert.textContent).toBe(words);
    // The focus stays in the dialog, with the reason in sight.
    expect(document.activeElement?.contains(alert)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(scrollIntoView.mock.contexts).toEqual([document.activeElement]);

    const before = writes(api).length;
    await clickWhenEnabled(submit);
    await waitFor(() => expect(names(held)).toEqual(["Ads"]));
    expect(
      writes(api)
        .slice(before)
        .map(([sentTo]) => sentTo),
    ).toEqual(retried);
    expect(saved).toHaveLength(1);
  },
);

it("keeps what another browser added, and the hours already set, when trying again after a conflict", async () => {
  const late = { startMinute: 1320, endMinute: 240 };
  const cola = bucketFile("cola", "Cola spot", { hours: late });
  const { held, picker } = await openFolders({
    filled: { commercial: [cola] },
  });
  const dialog = await makeAds(picker);
  held.set("commercial", [cola, bucketFile(ALPHA.id, ALPHA.title)]);
  await add(dialog);
  expect((await dialog.findByRole("alert")).textContent).toMatch(
    /Commercials was changed somewhere else at the same time/,
  );
  expect(names(held)).toEqual(["Cola spot", "Alpha"]);

  await add(dialog);
  await waitFor(() =>
    expect(names(held)).toEqual(["Cola spot", "Alpha", "Ads"]),
  );
  expect(held.get("commercial")?.map(({ hours }) => hours)).toEqual([
    late,
    null,
    null,
  ]);
});

it("drops the failure when the bucket turns out to have been saved", async () => {
  const { api, held, picker } = await openFolders();
  const dialog = await makeAds(picker);
  // Saves the bucket, but its answer never arrives.
  const { fetch } = api;
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const answer = await fetch(...sent);
    if (
      sent[1]?.method === "PUT" &&
      typeof sent[0] === "string" &&
      sent[0].endsWith(COMMERCIALS)
    )
      throw new TypeError("Failed to fetch");
    return answer;
  });
  await add(dialog);

  await dialog.findByText(
    "“Ads”, the collection of this folder, is already in Commercials.",
  );
  expect(dialog.queryByRole("alert")).toBeNull();
  dialog.getByRole("button", { name: "Close" });
  expect(names(held)).toEqual(["Ads"]);
});

it("says to try again when kraziTV cannot be reached", async () => {
  const { api, picker } = await openFolders();
  const dialog = await makeAds(picker);
  const { fetch } = api;
  vi.stubGlobal("fetch", (...sent: Parameters<BrowserApi["fetch"]>) =>
    sent[1]?.method === "PUT"
      ? Promise.reject(new TypeError("Failed to fetch"))
      : fetch(...sent),
  );
  await add(dialog);
  expect((await dialog.findByRole("alert")).textContent).toBe(
    "Marking the folder as commercials failed, so no collection was made. Can't reach kraziTV. Check that it is running, then try again.",
  );
});

it("sends one of each write however often Add is clicked, and cannot close meanwhile", async () => {
  const { api, held, picker } = await openFolders();
  const dialog = await makeAds(picker);
  api.hold(TYPE, "PUT");
  const submit = dialog.getByRole("button", { name: "Add to Commercials" });
  await clickWhenEnabled(submit);
  fireEvent.click(submit);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(api.requestsTo(TYPE)).toHaveLength(1));
  expect(submit.isConnected).toBe(true);
  api.release(TYPE, { changedItemCount: 34 }, "PUT");

  await waitFor(() => expect(names(held)).toEqual(["Ads"]));
  expect(writes(api)).toHaveLength(3);
});

it("finishes what it started when the window closes halfway", async () => {
  const { api, held, picker } = await openFolders();
  const dialog = await makeAds(picker);
  api.hold(TYPE, "PUT");
  await add(dialog);
  await waitFor(() => expect(api.requestsTo(TYPE)).toHaveLength(1));
  cleanup();
  api.release(TYPE, { changedItemCount: 34 }, "PUT");
  await waitFor(() => expect(names(held)).toEqual(["Ads"]));
});

it("goes back to the row it came from on Escape", async () => {
  const { picker } = await openFolders();
  await makeAds(picker);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(
    picker.getByRole("button", { name: "Make a collection from Ads" }),
  );
});
