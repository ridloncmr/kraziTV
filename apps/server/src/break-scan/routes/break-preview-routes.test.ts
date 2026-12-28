import { afterEach, describe, expect, it, vi } from "vitest";

import { captureLogLines } from "../../testing/captured-log-lines.js";
import {
  itemFixture,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { ControlledBreakPreviewer } from "../../testing/controlled-break-previewer.js";
import { expectRefusal } from "../../testing/refusal-details.js";
import {
  listenOnLoopback,
  startStreamRequest,
} from "../../testing/stream-client.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const PREVIEWS_URL = `/media-items/${itemFixture.id}/break-previews`;
const DURATION_MS = Number(itemFixture.duration_ms);

/** Starts a server whose previews the test settles, over one good file and one missing. */
async function setup() {
  const previewer = new ControlledBreakPreviewer();
  const { lines: logs, stream } = captureLogLines();
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db
        .insertInto("media_items")
        .values([itemFixture, titledItemFixture("gone", { status: "missing" })])
        .execute();
    },
    overrides: () => ({ breakPreviews: previewer }),
    logger: { level: "info", stream },
  });
  const nextPreview = async () => {
    await vi.waitFor(() => expect(previewer.started).not.toEqual([]));
    return previewer.started[0];
  };
  return { server, previewer, nextPreview, logs };
}

describe("break preview routes", () => {
  it.each([
    { url: "frame?atMs=2400000", asked: 2_400_000, type: "image/jpeg" },
    {
      url: "clip?fromMs=60000&lengthMs=20000",
      asked: { startMs: 60_000, endMs: 80_000 },
      type: "video/mp4",
    },
    {
      url: "clip?acrossMs=2400000",
      asked: { startMs: 2_395_000, endMs: 2_405_000 },
      type: "video/mp4",
    },
    {
      url: "clip?acrossMs=2000",
      asked: { startMs: 0, endMs: 7_000 },
      type: "video/mp4",
    },
  ])("answers $url with what was made", async ({ url, asked, type }) => {
    const { server, nextPreview } = await setup();

    const answer = server.inject(`${PREVIEWS_URL}/${url}`);
    const preview = await nextPreview();
    expect(preview).toMatchObject({ path: itemFixture.path, asked });
    preview.resolve(Buffer.from("made"));

    const { statusCode, headers, body } = await answer;
    expect(statusCode).toBe(200);
    expect(headers["content-type"]).toBe(type);
    expect(body).toBe("made");
  });

  it.each([
    "frame",
    "frame?atMs=-1",
    `frame?atMs=${DURATION_MS}`,
    "clip",
    "clip?fromMs=0&lengthMs=30001",
    "clip?fromMs=0&lengthMs=0",
    `clip?acrossMs=${DURATION_MS}`,
    "clip?fromMs=0&lengthMs=5000&acrossMs=5000",
  ])("refuses %s", async (url) => {
    const { server, previewer } = await setup();

    const { statusCode, body } = await server.inject(`${PREVIEWS_URL}/${url}`);

    expect(statusCode).toBe(400);
    expectRefusal(JSON.parse(body), "invalid_request", {});
    expect(previewer.started).toEqual([]);
  });

  it("refuses an unknown file and one the last scan could not read", async () => {
    const { server, previewer } = await setup();

    for (const [id, status, code] of [
      ["unknown", 404, "media_item_not_found"],
      ["gone", 409, "media_item_unavailable"],
    ] as const) {
      const { statusCode, body } = await server.inject(
        `/media-items/${id}/break-previews/frame?atMs=0`,
      );
      expect(statusCode).toBe(status);
      expectRefusal(JSON.parse(body), code, { mediaItemId: id });
    }
    expect(previewer.started).toEqual([]);
  });

  it("answers a preview that could not be made without saying where the file is", async () => {
    const { server, nextPreview, logs } = await setup();

    const answer = server.inject(`${PREVIEWS_URL}/frame?atMs=0`);
    (await nextPreview()).reject(new Error(`${itemFixture.path}: broken`));

    const { statusCode, body } = await answer;
    expect(statusCode).toBe(500);
    expectRefusal(JSON.parse(body), "preview_failed", {
      mediaItemId: itemFixture.id,
    });
    expect(body).not.toContain(itemFixture.path);
    expect(logs).toContainEqual(
      expect.objectContaining({ msg: "Making a break preview failed" }),
    );
  });

  it("stops making a preview when the browser leaves, and logs no failure", async () => {
    const { server, nextPreview, logs } = await setup();
    const baseUrl = await listenOnLoopback(server);

    const request = startStreamRequest(
      `${baseUrl}${PREVIEWS_URL}/clip?acrossMs=2400000`,
    );
    const preview = await nextPreview();
    expect(preview.signal.aborted).toBe(false);
    request.destroy();

    await vi.waitFor(() => expect(preview.signal.aborted).toBe(true));
    await server.close();
    expect(logs.filter((line) => line.level >= 40)).toEqual([]);
  });

  it("stops the previews under way when the server shuts down", async () => {
    const { server, nextPreview } = await setup();
    const answer = server.inject(`${PREVIEWS_URL}/frame?atMs=0`);
    await nextPreview();

    await server.close();

    expect((await answer).statusCode).toBe(500);
  });
});
