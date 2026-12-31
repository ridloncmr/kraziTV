// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adminFixtures, midBreakNow } from "../testing/admin-fixtures.js";
import { BrowserApi } from "../testing/browser-api.js";
import { elapse } from "../testing/fake-time.js";
import { useChannelNow } from "./use-channel-now.js";

const NOW = "/channels/one/now";
const POLL_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The clip of `midBreakNow`, as a server answers it `leftMs` before its end. */
const clipWithLeft = (leftMs: number) => ({
  ...midBreakNow,
  evaluatedAt: new Date(
    Date.parse(midBreakNow.currentItem.endsAt) - leftMs,
  ).toISOString(),
});

/** Watches the channel while the server gives `state`, and counts its reads. */
async function watch(state: unknown) {
  const api = new BrowserApi();
  api.reply(NOW, state);
  vi.stubGlobal("fetch", api.fetch);
  const view = renderHook(
    ({ visible }) => useChannelNow("one", visible, POLL_MS),
    { initialProps: { visible: true } },
  );
  await elapse(0);
  return { api, view, reads: () => api.requestsTo(NOW).length };
}

// The browser's clock is years from the server's in each of these.
it.each(["2020-01-01T00:00:00.000Z", "2035-01-01T00:00:00.000Z"])(
  "reads again as the item on the air ends, with the browser's clock at %s",
  async (browserTime) => {
    vi.setSystemTime(browserTime);
    const { api, view, reads } = await watch(clipWithLeft(15_000));
    api.reply(NOW, adminFixtures.now);

    await elapse(14_999);
    expect(reads()).toBe(1);
    await elapse(1);

    expect(reads()).toBe(2);
    expect(view.result.current.data?.currentItem?.type).toBe("program");
  },
);

it("waits a second at least when the server answers from just before the end", async () => {
  const { reads } = await watch(clipWithLeft(1));

  for (let second = 1; second <= 5; second += 1) {
    await elapse(999);
    expect(reads()).toBe(second);
    await elapse(1);
    expect(reads()).toBe(second + 1);
  }
});

it.each([
  ["has already ended", clipWithLeft(0)],
  ["ended long ago", clipWithLeft(-3_600_000)],
  ["ends after the next poll", adminFixtures.now],
  ["is missing", adminFixtures.offAir],
])("leaves it to the poll when the item %s", async (_case, state) => {
  const { reads } = await watch(state);

  await elapse(POLL_MS - 1);
  expect(reads()).toBe(1);
  await elapse(1);
  expect(reads()).toBe(2);
});

it("reads nothing while hidden", async () => {
  const { view, reads } = await watch(clipWithLeft(15_000));

  view.rerender({ visible: false });
  await elapse(5 * POLL_MS);

  expect(reads()).toBe(1);
});
