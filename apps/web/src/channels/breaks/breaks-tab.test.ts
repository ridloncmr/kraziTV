// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { favoritesAssignment } from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import {
  bucketCollection,
  bucketFile,
  serveBuckets,
} from "../../testing/bucket-api.js";
import { openChannelTab } from "../../testing/channel-tabs.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BUCKETS = "/channels/one/buckets";
const COMMERCIALS = `${BUCKETS}/commercial`;

// Opens the Breaks tab over `filled`, on a channel with a show unless told
// otherwise; `setup` replaces replies before the tab reads them.
async function openBreaks(
  filled: Parameters<typeof serveBuckets>[1] = {},
  setup: (api: BrowserApi) => void = () => undefined,
) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  serveBuckets(api, filled);
  setup(api);
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "Breaks");
  return api;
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

const writes = (api: BrowserApi) =>
  api.requests.filter(({ method }) => method === "PUT");

it("shows the six buckets in order, each reading Nothing yet, for a channel with no shows", async () => {
  await openBreaks({}, (api) =>
    api.reply("/channels/one/programming-assignments", []),
  );

  // The sheet moves to Lineup once it reads that the channel has no shows.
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
  expect(within(commercials).getByText("About 60 different ads.")).toBeTruthy();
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
  const api = await openBreaks({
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
        members: [
          { source: { kind: "collection", mediaCollectionId: "retro" }, hours },
        ],
      },
    },
  ]);

  fireEvent.click(await removeItem("90s ads"));
  const commercials = await bucket("Commercials");
  await within(commercials).findByText("Nothing yet");
  expect(writes(api)[1]?.body).toEqual({ members: [] });
  // The row that had the focus is gone, so the bucket holds it.
  expect(commercials.contains(document.activeElement)).toBe(true);
});

it("keeps the member and shows the error in its bucket when a removal fails", async () => {
  await openBreaks({ commercial: [bucketFile("cola", "Cola spot")] }, (api) =>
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
  expect(within(commercials).getByText("Cola spot")).toBeTruthy();
  expect((await removeItem("Cola spot")).disabled).toBe(false);
});

it("offers no removal from a list that is out of date, which would bring back what just left", async () => {
  const retro = bucketCollection("retro", "90s ads");
  const api = await openBreaks({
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
