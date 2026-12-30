// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  adminFixtures,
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
const LATE = { startMinute: 1320, endMinute: 240 };
const MORNING = { startMinute: 360, endMinute: 540 };
const GAP =
  "Everything here airs only from 10 PM to 4 AM, so there are no commercials during the day.";

const cola = bucketFile("cola", "Cola spot");
const retro = bucketCollection("retro", "90s ads");

// Opens the Breaks tab over `members` in Commercials, and Hours… on the first.
async function openHours(members = [retro]) {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("episode"),
  ]);
  api.reply("/programming-timezone", {
    programmingTimezone: "America/New_York",
  });
  const held = serveBuckets(api, { commercial: members });
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "Breaks", adminFixtures.channels[0]);
  const name = members[0]?.name ?? "";
  const opener = await screen.findByRole("button", {
    name: `Actions for ${name} in Commercials`,
  });
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("menuitem", { name: "Hours…" }));
  const dialog = within(
    screen.getByRole("dialog", { name: `Hours for ${name}` }),
  );
  const group = within(screen.getByRole("group", { name: "Commercials" }));
  return { api, held, dialog, group, opener };
}

type Dialog = Awaited<ReturnType<typeof openHours>>["dialog"];

const choose = (dialog: Dialog, name: string) =>
  fireEvent.click(dialog.getByRole("radio", { name }));

const setTime = (dialog: Dialog, label: string, value: string) =>
  fireEvent.change(dialog.getByLabelText(label), { target: { value } });

// Chooses hours as the owner would, from any time or from other hours.
function setHours(dialog: Dialog, from: string, to: string) {
  choose(dialog, "Only during certain hours");
  setTime(dialog, "From", from);
  setTime(dialog, "To", to);
}

const ok = (dialog: Dialog) =>
  dialog.getByRole<HTMLButtonElement>("button", { name: "OK" });

const hoursHeld = (held: Awaited<ReturnType<typeof openHours>>["held"]) =>
  held.get("commercial")?.map(({ name, hours }) => [name, hours]);

const writes = (api: BrowserApi) => api.requestsTo(COMMERCIALS);

it("sends both minutes for one member, leaves the others alone, and shows the hours on its row", async () => {
  const { api, dialog, group, opener } = await openHours([
    retro,
    { ...cola, hours: MORNING },
  ]);
  expect(
    dialog.getByRole<HTMLInputElement>("radio", { name: "Any time" }).checked,
  ).toBe(true);
  expect(dialog.queryByLabelText("From")).toBeNull();
  expect(group.queryByText(/PM–/)).toBeNull();

  setHours(dialog, "22:00", "04:00");
  await dialog.findByText(/programming timezone, America\/New_York/);
  await clickWhenEnabled(ok(dialog));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(writes(api).map(({ body }) => body)).toEqual([
    {
      fingerprint: expect.any(String) as string,
      members: [
        {
          source: { kind: "collection", mediaCollectionId: "retro" },
          hours: LATE,
        },
        {
          source: { kind: "media_item", mediaItemId: "cola" },
          hours: MORNING,
        },
      ],
    },
  ]);
  await group.findByRole("cell", { name: "90s ads 10 PM–4 AM" });
  expect(group.getByRole("cell", { name: "Cola spot 6 AM–9 AM" })).toBeTruthy();
  expect(document.activeElement).toBe(opener);
});

it("sends no minutes for Any time, and the bucket stops naming the hours it lacked", async () => {
  const { api, dialog, group } = await openHours([{ ...retro, hours: LATE }]);
  expect(group.getByText(GAP)).toBeTruthy();
  expect(dialog.getByLabelText<HTMLInputElement>("From").value).toBe("22:00");
  expect(dialog.getByLabelText<HTMLInputElement>("To").value).toBe("04:00");

  choose(dialog, "Any time");
  await clickWhenEnabled(ok(dialog));

  await waitFor(() => expect(writes(api)).toHaveLength(1));
  expect(writes(api)[0]?.body).toMatchObject({ members: [{ hours: null }] });
  await waitFor(() => expect(group.queryByText(GAP)).toBeNull());
  expect(group.getByRole("cell", { name: "90s ads" })).toBeTruthy();
});

it("refuses equal times in place, and sends nothing until they differ", async () => {
  const { api, dialog } = await openHours();
  setHours(dialog, "22:00", "22:00");
  expect(dialog.getByRole("alert").textContent).toBe(
    "From and To are the same time. Pick two different times, or choose Any time.",
  );
  expect(ok(dialog).disabled).toBe(true);
  const form = ok(dialog).closest("form");
  if (form) fireEvent.submit(form);
  expect(writes(api)).toHaveLength(0);

  setTime(dialog, "To", "04:00");
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(ok(dialog).disabled).toBe(false);
  // Any time needs no times at all, whatever was typed before.
  setTime(dialog, "To", "22:00");
  choose(dialog, "Any time");
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(ok(dialog).disabled).toBe(false);
});

it("sends nothing while a time is missing", async () => {
  const { api, dialog } = await openHours();
  choose(dialog, "Only during certain hours");
  setTime(dialog, "From", "22:00");
  fireEvent.click(ok(dialog));
  expect(writes(api)).toHaveLength(0);
});

it("keeps the choice and the focus over a refused save, then sets the hours in the bucket as it is now", async () => {
  const { held, dialog } = await openHours();
  setHours(dialog, "22:00", "04:00");
  held.set("commercial", [cola, retro]);
  ok(dialog).focus();
  fireEvent.click(ok(dialog));
  const waiting = document.activeElement;
  expect(waiting?.matches("button, input, body")).toBe(false);

  const alert = await dialog.findByRole("alert");
  expect(alert.textContent).toBe(
    "This list was changed somewhere else, so nothing was saved.",
  );
  expect(waiting?.contains(alert)).toBe(true);
  expect(document.activeElement).toBe(waiting);
  // Below the hours, the reason could otherwise appear out of sight.
  expect(scrollIntoView.mock.contexts).toEqual([waiting]);
  expect(dialog.getByLabelText<HTMLInputElement>("From").value).toBe("22:00");

  await clickWhenEnabled(ok(dialog));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(hoursHeld(held)).toEqual([
    ["Cola spot", null],
    ["90s ads", LATE],
  ]);
});

it("does not bring back a member that was removed elsewhere", async () => {
  const { api, held, dialog } = await openHours([retro, cola]);
  setHours(dialog, "22:00", "04:00");
  held.set("commercial", [cola]);
  fireEvent.click(ok(dialog));

  await dialog.findByText(/^90s ads is no longer in Commercials/);
  await waitFor(() => expect(api.readAfterLastWrite(BUCKETS)).toBe(true));
  expect(ok(dialog).disabled).toBe(true);
  expect(dialog.queryByText(/Click OK to try again/)).toBeNull();
  expect(hoursHeld(held)).toEqual([["Cola spot", null]]);
});

it("holds OK back while the bucket could not be read again, and keeps the choice", async () => {
  const { api, dialog } = await openHours();
  setHours(dialog, "22:00", "04:00");
  const failure = { error: { code: "internal_error", message: "no" } };
  api.reply(COMMERCIALS, failure, "PUT", 500);
  api.reply(BUCKETS, failure, "GET", 500);
  fireEvent.click(ok(dialog));

  await dialog.findByText(
    "You can save once kraziTV has read Commercials again.",
  );
  expect(ok(dialog).disabled).toBe(true);
  expect(dialog.getByRole("alert")).toBeTruthy();
  expect(dialog.getByLabelText<HTMLInputElement>("To").value).toBe("04:00");
});
