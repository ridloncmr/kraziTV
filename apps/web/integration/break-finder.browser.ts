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
/** What the test server's detector says is on the disk, so no file reads as changed. */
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
      const scan = {
        rules_version: 1,
        checked_file_size: STAMP.probed_file_size,
        checked_file_modified_at: STAMP.probed_file_modified_at,
      };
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
