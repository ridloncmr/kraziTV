// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProgramId } from "../../desktop/contracts.js";
import {
  adminFixtures,
  favoritesAssignment,
} from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../testing/bucket-api.js";
import {
  openChannelProperties,
  openChannelTab,
} from "../../testing/channel-tabs.js";
import { regainFocus } from "../../testing/regain-focus.js";
import { CHECK_THE_LIST, FINDING_BREAKS } from "./breaks-words.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BUCKETS = "/channels/one/buckets";
const COMMERCIALS = `${BUCKETS}/commercial`;

// Opens the Breaks tab over `filled`, on a channel with a show;
// `setup` replaces replies before the tab reads them. `held` is what
// the server stores, to change as another browser would.
async function openBreaks(
  filled: Parameters<typeof serveBuckets>[1] = {},
  setup: (api: BrowserApi) => void = () => undefined,
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  const held = serveBuckets(api, filled);
  setup(api);
  vi.stubGlobal("fetch", api.fetch);
  const openProgram = vi.fn<(id: ProgramId) => void>();
  const onCommercialsChanged = vi.fn<() => void>();
  const { unmount } = await openChannelTab(
    api,
    "Breaks",
    adminFixtures.channels[0],
    openProgram,
    onCommercialsChanged,
  );
  return { api, held, openProgram, onCommercialsChanged, unmount };
}

const bucket = (name: string) => screen.findByRole("group", { name });

// Opens a member's menu in a bucket and returns its Remove.
async function removeItem(member: string, bucketName = "Commercials") {
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Actions for ${member} in ${bucketName}`,
    }),
  );
  return screen.getByRole<HTMLButtonElement>("menuitem", { name: "Remove" });
}

// Names what the server stores in Commercials.
const names = (held: Awaited<ReturnType<typeof openBreaks>>["held"]) =>
  held.get("commercial")?.map(({ name }) => name);

const writes = (api: BrowserApi) =>
  api.requests.filter(({ method }) => method === "PUT");

it("shows the six buckets in order, each reading Nothing yet, for a channel with no shows", async () => {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", []);
  serveBuckets(api, {});
  vi.stubGlobal("fetch", api.fetch);
  await openChannelProperties(api);
  // Only the sheet's own move to Lineup shows this, so it is over by the click.
  await screen.findByText(/No shows yet/);
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));
  await bucket("Commercials");
  expect(
    screen
      .getAllByRole("group")
      .map((group) => [
        group.querySelector("legend")?.textContent,
        within(group).getByText("Nothing yet").textContent,
      ]),
  ).toEqual(
    [
      "Commercials",
      "Filler",
      "Promos",
      "Bumpers",
      "Station IDs",
      "Infomercials",
    ].map((name) => [name, "Nothing yet"]),
  );
});

it("lists each member with what it is and how much of it can air, and counts the bucket", async () => {
  await openBreaks({
    commercial: [
      bucketCollection("retro", "90s ads", { itemCount: 60, clipCount: 59 }),
      bucketFile("cola", "Cola spot"),
    ],
  });

  const commercials = await bucket("Commercials");
  expect(
    within(commercials)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        [...(row as HTMLTableRowElement).cells]
          .slice(0, 3)
          .map((cell) => cell.textContent),
      ),
  ).toEqual([
    ["90s ads", "Collection", "59 files"],
    ["Cola spot", "File", "1 file"],
  ]);
  expect(
    within(commercials).getByText("About 60 different ads, 30:00 total."),
  ).toBeTruthy();
  expect(within(commercials).queryByText("Nothing yet")).toBeNull();
  // Only a bucket that holds something is counted.
  expect(within(await bucket("Filler")).queryByText(/can air/)).toBeNull();
});

it("says in place why each member gives nothing, or fewer than it holds", async () => {
  await openBreaks({
    station_id: [
      bucketCollection("empty", "Empty", { itemCount: 0, clipCount: 0 }),
      bucketCollection("gone", "Gone", { itemCount: 4, clipCount: 0 }),
      bucketCollection("blips", "Blips", {
        itemCount: 3,
        clipCount: 0,
        tooShortCount: 3,
      }),
      bucketCollection("mixed", "Mixed", { itemCount: 14, tooShortCount: 2 }),
      bucketCollection("fine", "Fine"),
    ],
  });

  const rows = within(await bucket("Station IDs"))
    .getAllByRole("row")
    .slice(1);
  expect(
    rows.map((row) => row.querySelector(".warning-label")?.textContent),
  ).toEqual([
    "Nothing in it yet",
    "None of its 4 files can be played right now",
    "3 files are shorter than 3 seconds, too short to air",
    "2 files are shorter than 3 seconds, too short to air",
    undefined,
  ]);
});

it("removes a member by saving the bucket without it, and the last removal leaves Nothing yet", async () => {
  const hours = { startMinute: 1320, endMinute: 240 };
  const { api } = await openBreaks({
    commercial: [
      bucketCollection("retro", "90s ads", { hours }),
      bucketFile("cola", "Cola spot"),
    ],
  });

  fireEvent.click(await removeItem("Cola spot"));
  await waitFor(() => expect(screen.queryByText("Cola spot")).toBeNull());
  expect(writes(api).map(({ path, body }) => ({ path, body }))).toEqual([
    {
      path: COMMERCIALS,
      body: {
        fingerprint: expect.any(String) as string,
        members: [
          { source: { kind: "collection", mediaCollectionId: "retro" }, hours },
        ],
      },
    },
  ]);

  fireEvent.click(await removeItem("90s ads"));
  const commercials = await bucket("Commercials");
  await within(commercials).findByText("Nothing yet");
  expect(writes(api)[1]?.body).toMatchObject({ members: [] });
  // The row that had the focus is gone, so the bucket holds it.
  expect(commercials.contains(document.activeElement)).toBe(true);
});

it("keeps the member and shows the error in its bucket when a removal fails", async () => {
  const { api } = await openBreaks(
    { commercial: [bucketFile("cola", "Cola spot")] },
    (api) =>
      api.reply(
        COMMERCIALS,
        { error: { code: "schedule_busy", message: "busy" } },
        "PUT",
        503,
      ),
  );

  fireEvent.click(await removeItem("Cola spot"));

  const commercials = await bucket("Commercials");
  expect((await within(commercials).findByRole("alert")).textContent).toMatch(
    /busy saving another change/,
  );
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));
  expect(within(commercials).getByText("Cola spot")).toBeTruthy();
  const remove = await removeItem("Cola spot");
  await waitFor(() => expect(remove.disabled).toBe(false));
});

it("reads the list again when a removal is never answered, so the next one cannot bring it back", async () => {
  const { api, held } = await openBreaks({
    commercial: ["A", "B", "C"].map((name) => bucketFile(name, name)),
  });
  // The write lands, and the connection drops before its answer.
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const answer = await api.fetch(...sent);
    if (sent[1]?.method === "PUT") throw new TypeError("Failed to fetch");
    return answer;
  });

  fireEvent.click(await removeItem("A"));

  const commercials = await bucket("Commercials");
  await waitFor(() =>
    expect(within(commercials).queryByText("A", { exact: true })).toBeNull(),
  );
  // The re-read does not take the failure off the screen.
  expect(within(commercials).getByRole("alert")).toBeTruthy();
  expect(within(commercials).getByText(CHECK_THE_LIST)).toBeTruthy();

  vi.stubGlobal("fetch", api.fetch);
  fireEvent.click(await removeItem("B"));
  await waitFor(() => expect(names(held)).toEqual(["C"]));
  await waitFor(() =>
    expect(within(commercials).queryByRole("alert")).toBeNull(),
  );
});

it("saves nothing over a bucket changed in another browser, and shows what it holds now", async () => {
  const { api, held } = await openBreaks({
    commercial: ["A", "B"].map((name) => bucketFile(name, name)),
  });
  const remove = await removeItem("A");
  held.set("commercial", [bucketFile("A", "A"), bucketFile("N", "N")]);

  fireEvent.click(remove);

  const commercials = await bucket("Commercials");
  await within(commercials).findByText("N");
  expect(within(commercials).queryByText("B")).toBeNull();
  expect(within(commercials).getByRole("alert").textContent).toBe(
    "This list was changed somewhere else, so nothing was saved.",
  );
  expect(names(held)).toEqual(["A", "N"]);

  // From the list as it is now, the same removal goes through.
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));
  fireEvent.click(await removeItem("A"));
  await waitFor(() => expect(names(held)).toEqual(["N"]));
});

it("offers no removal from a list that is out of date, which would bring back what just left", async () => {
  const retro = bucketCollection("retro", "90s ads");
  const { api } = await openBreaks({
    commercial: [retro, bucketFile("cola", "Cola spot")],
  });
  const remove = await removeItem("Cola spot");
  // The write lands, and the read after it hangs and then fails.
  api.hold(BUCKETS);
  fireEvent.click(remove);
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));

  expect((await removeItem("90s ads")).disabled).toBe(true);
  api.release(
    BUCKETS,
    { error: { code: "internal_error", message: "no" } },
    "GET",
    500,
  );
  await screen.findByRole("alert");

  expect(
    screen.getByRole<HTMLButtonElement>("menuitem", { name: "Remove" })
      .disabled,
  ).toBe(true);
  expect(writes(api)).toHaveLength(1);
});

it("still says that a removal failed when the owner was on another tab", async () => {
  const { api } = await openBreaks({
    commercial: ["A", "B"].map((name) => bucketFile(name, name)),
  });
  api.hold(COMMERCIALS, "PUT");
  fireEvent.click(await removeItem("A"));
  await waitFor(() => expect(writes(api)).toHaveLength(1));

  fireEvent.click(screen.getByRole("tab", { name: "Lineup" }));
  expect(screen.queryByRole("group", { name: "Commercials" })).toBeNull();
  api.release(
    COMMERCIALS,
    { error: { code: "schedule_busy", message: "busy" } },
    "PUT",
    503,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));

  const commercials = await bucket("Commercials");
  expect((await within(commercials).findByRole("alert")).textContent).toMatch(
    /busy saving another change/,
  );
  expect(within(commercials).getByText("A")).toBeTruthy();
});

it("offers no second removal between a write and the read after it", async () => {
  const { api, held } = await openBreaks({
    commercial: ["A", "B", "C"].map((name) => bucketFile(name, name)),
  });
  // Keeps the first answer back until the second menu is open.
  let answer = () => {};
  const opened = new Promise<void>((resolve) => (answer = resolve));
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const response = await api.fetch(...sent);
    if (sent[1]?.method === "PUT") await opened;
    return response;
  });
  fireEvent.click(await removeItem("A"));
  const second = await removeItem("B");
  expect(second.disabled).toBe(true);
  // Sees every render, so an offer of a few milliseconds counts too.
  const offeredOver: boolean[] = [];
  const observer = new MutationObserver(() => {
    if (!second.disabled) offeredOver.push(screen.queryByText("A") !== null);
  });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    childList: true,
  });

  answer();
  await waitFor(() => expect(screen.queryByText("A")).toBeNull());
  await waitFor(() => expect(second.disabled).toBe(false));
  observer.disconnect();
  // It was offered only once A had left the list.
  expect(offeredOver).not.toHaveLength(0);
  expect(offeredOver).not.toContain(true);

  fireEvent.click(second);
  await waitFor(() => expect(names(held)).toEqual(["C"]));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers no removal from the old list when the browser regained focus while the tab was hidden", async () => {
  const { api, held } = await openBreaks({
    commercial: ["A", "B"].map((name) => bucketFile(name, name)),
  });
  // The removal is stored, and answered once the owner is on another tab.
  let answer = () => {};
  const left = new Promise<void>((resolve) => (answer = resolve));
  vi.stubGlobal("fetch", async (...sent: Parameters<BrowserApi["fetch"]>) => {
    const response = await api.fetch(...sent);
    if (sent[1]?.method === "PUT") await left;
    return response;
  });
  fireEvent.click(await removeItem("A"));
  await waitFor(() => expect(names(held)).toEqual(["B"]));
  fireEvent.click(screen.getByRole("tab", { name: "Lineup" }));
  const reads = api.requestsTo(BUCKETS).length;
  await act(async () => {
    answer();
    await new Promise(setImmediate);
  });
  fireEvent.blur(window);
  fireEvent.focus(window);
  expect(api.requestsTo(BUCKETS)).toHaveLength(reads);

  // The read this starts has not answered, so the list still shows A.
  api.hold(BUCKETS);
  fireEvent.click(screen.getByRole("tab", { name: "Breaks" }));
  const remove = await removeItem("B");
  expect(api.requestsTo(BUCKETS)).toHaveLength(reads + 1);
  expect(screen.getByText("A")).toBeTruthy();
  expect(remove.disabled).toBe(true);
});

// Fills Commercials as another browser would, and has this one read it.
function fill(held: Awaited<ReturnType<typeof openBreaks>>["held"]) {
  held.set("commercial", [bucketFile("cola", "Cola spot")]);
  regainFocus();
}

it("says what a channel's first commercials start, with a way to Break Finder", async () => {
  const { held, openProgram } = await openBreaks({
    filler: [bucketFile("gag", "Gag reel")],
  });
  const commercials = await bucket("Commercials");
  expect(screen.queryByText(FINDING_BREAKS)).toBeNull();

  fill(held);
  await within(commercials).findByText(FINDING_BREAKS);
  fireEvent.click(
    within(commercials).getByRole("button", { name: "Break Finder" }),
  );
  expect(openProgram).toHaveBeenCalledWith("break-finder");

  // Emptied, nothing is looked for any more.
  fireEvent.click(await removeItem("Cola spot"));
  await within(commercials).findByText("Nothing yet");
  expect(screen.queryByText(FINDING_BREAKS)).toBeNull();
});

it("says nothing of finding breaks for commercials that were there before, until they are the first again", async () => {
  const { held } = await openBreaks({
    commercial: [bucketFile("cola", "Cola spot")],
  });
  fireEvent.click(await removeItem("Cola spot"));
  expect(screen.queryByText(FINDING_BREAKS)).toBeNull();
  await within(await bucket("Commercials")).findByText("Nothing yet");

  fill(held);
  await screen.findByText(FINDING_BREAKS);
});

it("has the tray follow a change to Commercials, and to no other bucket", async () => {
  const { api, onCommercialsChanged } = await openBreaks({
    commercial: [bucketFile("cola", "Cola spot")],
    filler: [bucketFile("gag", "Gag reel")],
  });
  fireEvent.click(await removeItem("Gag reel", "Filler"));
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));
  expect(onCommercialsChanged).not.toHaveBeenCalled();

  fireEvent.click(await removeItem("Cola spot"));
  await waitFor(() => expect(onCommercialsChanged).toHaveBeenCalledOnce());
});

it("finishes a change to Commercials whose window closed, and has the tray follow only then", async () => {
  const { api, onCommercialsChanged, unmount } = await openBreaks({
    commercial: [bucketFile("cola", "Cola spot")],
  });
  api.hold(COMMERCIALS, "PUT");
  fireEvent.click(await removeItem("Cola spot"));
  await waitFor(() => expect(writes(api)).toHaveLength(1));

  unmount();
  await new Promise(setImmediate);
  expect(writes(api)[0]?.signal?.aborted).toBe(false);
  expect(onCommercialsChanged).not.toHaveBeenCalled();

  api.release(COMMERCIALS, { bucket: "commercial", members: [] }, "PUT");
  await waitFor(() => expect(onCommercialsChanged).toHaveBeenCalledOnce());
});
