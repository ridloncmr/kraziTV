import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../server/src/testing/catalog-fixtures.js";
import { send } from "../../server/src/testing/api-requests.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../server/src/testing/test-environment.js";
import { declineTmdbReminder } from "../src/testing/declined-tmdb-reminder.js";
import {
  detachBrowserApi,
  injectBrowserApi,
} from "../src/testing/injected-api.js";

const MINUTE = 60_000;
/** What the test server's detector says is on the disk, cataloged and checked alike, so no file reads as changed. */
const STAMP = { probed_file_size: 700, probed_file_modified_at: 1_600 };
const LONG_NAME =
  "The.Adventures.of.Brisco.County.Jr.S01E01E02.The.Pilot.1080p.BluRay.REMUX.AVC.DTS-HD.MA.2.0";

test.beforeEach(({ page }) => declineTmdbReminder(page));
test.afterEach(async ({ page }) => {
  await detachBrowserApi(page);
  await cleanUpTestEnvironment();
});

/**
 * Opens Break Finder over a real server that has checked `checkedCount` files,
 * the first with a silent fade found in it, and given up on one. Its detector is
 * a fake whose checks never end, one at a time.
 */
async function openBreakFinder(page: Page, checkedCount: number) {
  const checked = Array.from({ length: checkedCount }, (_, index) =>
    index === 0 ? LONG_NAME : `Episode ${index}`,
  );
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      for (const title of [...checked, "Broken"])
        await db
          .insertInto("media_items")
          .values(titledItemFixture(title, STAMP))
          .execute();
      const scan = { rules_version: 1, ...STAMP };
      for (const [index, title] of checked.entries())
        await db
          .insertInto("media_break_scans")
          .values({
            ...scan,
            media_item_id: title,
            state: "checked",
            finished_at: FIXTURE_TIME - index * MINUTE,
            took_ms: MINUTE,
          })
          .execute();
      await db
        .insertInto("media_break_scans")
        .values({
          ...scan,
          media_item_id: "Broken",
          state: "failed",
          tries: 2,
          failure_reason: "FFmpeg exited with code 183",
          finished_at: FIXTURE_TIME,
        })
        .execute();
      await db
        .insertInto("media_break_candidates")
        .values({
          media_item_id: LONG_NAME,
          position: 0,
          instant_ms: 20 * MINUTE,
          black_ms: 600,
          silence_ms: 900,
        })
        .execute();
    },
  });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Break Finder", exact: true })
    .click();
  return {
    server,
    finder: page.getByRole("region", { name: "Break Finder", exact: true }),
  };
}

test("lists files by what is happening to them, and checks one again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { finder } = await openBreakFinder(page, 3);
  const row = (title: string) =>
    finder.getByRole("row").filter({ hasText: title });

  await finder.getByRole("tab", { name: "Checked (3)" }).click();
  await expect(row(LONG_NAME).getByRole("cell").nth(1)).toHaveText("1");
  await expect(row("Episode 1").getByRole("cell").nth(1)).toHaveText(
    "None found",
  );
  await finder.getByLabel("Show").selectOption("Has breaks");
  await expect(row("Episode 1")).toHaveCount(0);
  await expect(row(LONG_NAME)).toBeVisible();
  await finder.getByLabel("Show").selectOption("All checked files");
  await finder.getByLabel("Find a file").fill("episode 2");
  await expect(row("Episode 1")).toHaveCount(0);

  await finder.getByRole("button", { name: "Check again: Episode 2" }).click();
  await finder.getByRole("tab", { name: "Checking now (1)" }).click();
  await expect(row("Episode 2")).toBeVisible();

  await finder.getByRole("tab", { name: "Couldn't be checked (1)" }).click();
  await expect(row("Broken")).toContainText("It may be damaged.");
  await finder.getByRole("button", { name: "Try again: Broken" }).click();
  await finder.getByRole("tab", { name: "Up next (1)" }).click();
  await expect(row("Broken")).toContainText("Not scheduled");
  await finder.getByRole("button", { name: "Check next: Broken" }).click();
  await expect(finder.getByText("“Broken” moved up in line.")).toBeVisible();
});

// jsdom lays nothing out, so only a real browser shows whether a name with no
// space pushes the buttons out, or a row leaving above moves what is being read.
test("keeps a long name inside the window and the page where it was scrolled", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 700 });
  const { server, finder } = await openBreakFinder(page, 120);
  await finder.getByRole("tab", { name: "Checked (120)" }).click();
  const button = finder.getByRole("button", {
    name: `Check again: ${LONG_NAME}`,
  });
  const box = (await button.boundingBox())!;
  const frame = (await finder.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);

  const later = finder.getByRole("button", {
    name: "Check again: Episode 30",
    exact: true,
  });
  await later.scrollIntoViewIfNeeded();
  const before = (await later.boundingBox())!.y;
  await send(server, "POST", "/media-items/Episode%205/breaks/check");
  await expect(
    finder.getByRole("tab", { name: "Checked (119)" }),
  ).toBeVisible();
  await expect(
    finder.getByRole("button", { name: "Check again: Episode 5", exact: true }),
  ).toHaveCount(0);
  const after = (await later.boundingBox())!.y;
  // A row is some 40 pixels high.
  expect(Math.abs(after - before)).toBeLessThan(5);
});

// Nor does jsdom scroll, so it cannot show an answer above the view or a page
// that follows the row it moved.
test("answers a button far down a list in view, without moving the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server, finder } = await openBreakFinder(page, 60);
  // The detector's one check never ends, so the rest stay in line. Asked for
  // together, since a file asked for by itself stays ahead of a moved one.
  await send(server, "POST", "/break-scan/requests", {
    kind: "items",
    mediaItemIds: Array.from({ length: 59 }, (_, i) => `Episode ${i + 1}`),
  });
  await finder.getByRole("tab", { name: "Up next (58)" }).click();
  const content = finder.locator(".window-content");
  // Hidden while empty, it would be new to a screen reader once it has words.
  await expect(finder.locator(".break-answer [aria-live]")).toHaveCSS(
    "display",
    "block",
  );
  const checkNext = (title: string) =>
    finder.getByRole("button", { name: `Check next: ${title}`, exact: true });
  const expectInView = async (words: string) => {
    const answer = finder.getByText(words);
    await expect(answer).toBeVisible();
    const box = (await answer.boundingBox())!;
    const view = (await content.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(view.y - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height + 1);
  };
  const rows = finder.locator("tbody tr");
  const pressed = rows.nth(31);
  const title = (await pressed.locator("td").first().innerText()).split(
    "\n",
  )[0];
  const neighbor = rows.nth(32);
  const neighborName = await neighbor.innerText();
  await checkNext(title).scrollIntoViewIfNeeded();
  const before = (await neighbor.boundingBox())!.y;

  await checkNext(title).click();
  await expectInView(`“${title}” moved up in line.`);
  await expect(rows.first()).toContainText(title);
  // The rows below the one that left stay where they were.
  await expect(neighbor).toHaveText(neighborName, { useInnerText: true });
  expect(Math.abs((await neighbor.boundingBox())!.y - before)).toBeLessThan(5);

  // Refused because the file left the line between two reads of the list.
  await page.route("**/check-next", (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: "break_check_not_waiting", message: "refused" } },
    }),
  );
  const refused = (await neighbor.locator("td").first().innerText()).split(
    "\n",
  )[0];
  await checkNext(refused).click();
  await expectInView(`“${refused}” is no longer in line.`);
});

/**
 * Answers every preview without FFmpeg, which the browser test job has not:
 * clips with one `BreakPreviewer` made, and frames with a plain picture.
 */
async function answerPreviews(page: Page) {
  const clip = await readFile(
    new URL("fixtures/break-preview.mp4", import.meta.url),
  );
  await page.route("**/break-previews/clip?**", (route) =>
    route.fulfill({ contentType: "video/mp4", body: clip }),
  );
  await page.route("**/break-previews/frame?**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="gray"/></svg>',
    }),
  );
}

test("shows a file's breaks, plays one, and adds, moves, and removes them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server, finder } = await openBreakFinder(page, 2);
  await answerPreviews(page);
  await finder.getByRole("tab", { name: "Checked (2)" }).click();
  await finder.getByRole("button", { name: LONG_NAME, exact: true }).click();
  const dialog = finder.getByRole("dialog", { name: "Breaks", exact: true });
  const breakRow = (time: string) =>
    dialog
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: time, exact: true }) });
  await expect(breakRow("20:00")).toContainText("Found");
  await expect(breakRow("20:00").getByRole("img")).toHaveCount(2);

  await dialog.getByRole("button", { name: "Play this break: 20:00" }).click();
  await expect
    .poll(() =>
      dialog
        .locator("video")
        .evaluate((video: HTMLVideoElement) => video.currentTime),
    )
    .toBeGreaterThan(0.5);

  await dialog.getByRole("button", { name: "Add at time…" }).click();
  await finder.getByLabel("Time in the file").fill("40:00");
  await finder.getByRole("button", { name: "OK", exact: true }).click();
  await expect(breakRow("40:00")).toContainText("Yours");

  const marker = dialog.getByRole("slider", { name: "Break at 40:00, Yours" });
  await marker.scrollIntoViewIfNeeded();
  const box = (await marker.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 5 });
  await page.mouse.up();
  await expect(breakRow("40:00")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Remove: 20:00" }).click();
  await expect(breakRow("20:00")).toHaveCount(0);
  const { body } = await send(
    server,
    "GET",
    `/media-items/${encodeURIComponent(LONG_NAME)}/breaks`,
  );
  const { breakPoints } = body as {
    breakPoints: { instantMs: number; origin: string }[];
  };
  expect(breakPoints.map(({ origin }) => origin)).toEqual(["owner"]);
  expect(breakPoints[0].instantMs).toBeGreaterThan(41 * MINUTE);

  await dialog.getByRole("button", { name: "Next file" }).click();
  await expect(dialog).toContainText("Episode 1");
  await expect(dialog).toContainText("No breaks were found.");
});

// jsdom lays nothing out, so only a real browser shows whether the timeline and
// the buttons of a row fit a narrow window.
test("fits the breaks of a file with a long name into a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 700 });
  const { finder } = await openBreakFinder(page, 1);
  await answerPreviews(page);
  await finder.getByRole("tab", { name: "Checked (1)", exact: true }).click();
  await finder.getByRole("button", { name: LONG_NAME, exact: true }).click();
  const remove = finder.getByRole("button", { name: "Remove: 20:00" });
  await remove.scrollIntoViewIfNeeded();
  const button = (await remove.boundingBox())!;
  // The list hides what runs past its edge, so the dialog would not show it.
  const list = (await finder.locator(".break-list").boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(list.x + list.width);
});
