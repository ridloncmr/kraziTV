import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  startTestServer,
  cleanUpTestEnvironment,
  createTemporaryDirectory,
} from "../../server/src/testing/test-environment.js";
import {
  rootFixture,
  titledItemFixture,
} from "../../server/src/testing/catalog-fixtures.js";
import { createChannel, send } from "../../server/src/testing/api-requests.js";
import { ControlledProber } from "../../server/src/testing/controlled-prober.js";
import { idleBreakScans } from "../../server/src/testing/idle-break-scans.js";
import { IdleMetadataRefresh } from "../../server/src/testing/idle-metadata-refresh.js";
import { PROBE_RESULT } from "../../server/src/testing/discovery-fixtures.js";
import { recordingLog } from "../../server/src/testing/recording-log.js";
import {
  SCAN_FIREFLY,
  SCRIPTED_TMDB_KEY,
  scriptedTmdb,
  withScriptedTmdb,
  withoutTmdbKey,
} from "../../server/src/testing/scan-metadata.js";
import { startScheduleScenarioServer } from "../../server/src/testing/schedule-server.js";
import {
  detachBrowserApi,
  injectBrowserApi,
} from "../src/testing/injected-api.js";
import { declineTmdbReminder } from "../src/testing/declined-tmdb-reminder.js";
import { CatalogScanner } from "../../server/src/catalog-scan/scanner/catalog-scanner.js";
import { findNewFiles } from "../../server/src/catalog-scan/new-files/find-new-files.js";
import { findStoredDetections } from "../../server/src/media-items/persistence/stored-detections.js";
import { SavedProbeRepository } from "../../server/src/catalog-scan/progress/saved-probe-repository.js";
import { CatalogScanWriter } from "../../server/src/catalog-scan/writer/catalog-scan-writer.js";
import { QuickLookService } from "../../server/src/quick-look/quick-look-service.js";
import { ManualTimers } from "../../server/src/testing/manual-timers.js";
import {
  createBarrier,
  type TestBarrier,
} from "../../server/src/testing/test-barrier.js";

let prober: ControlledProber | undefined;
let commit: TestBarrier | undefined;
let lookup: TestBarrier | undefined;
// The test servers set no TMDB key, so a root added or seeded would open the
// TMDB balloon by itself over the bottom-right of the screen, where clicks
// land; no scenario here is about that reminder. The first-run TMDB walk is
// about the reminders a saved key leads to, which keep their own stored
// choices: it clicks nothing between saving the key and their balloon.
test.beforeEach(({ page }) => declineTmdbReminder(page));
test.afterEach(async ({ page }) => {
  await detachBrowserApi(page);
  commit?.release();
  lookup?.release();
  prober?.resolveAll(PROBE_RESULT);
  await cleanUpTestEnvironment();
});

/**
 * Starts a real server whose scans probe through a `ControlledProber`, so
 * the test settles each probe. With `holdCommit`, a completed commit waits
 * in `committing` until the test releases `commit`. Without `tmdb` no key
 * can be saved and nothing is looked up; with it, Set up TMDB saves the key
 * that scripted TMDB accepts, and scans and lookups use it. With `now`,
 * scans and the daily look tell the time by it; the look's own timers never
 * fire, so only turning the setting on starts one.
 */
async function startScanServer(
  options: {
    holdCommit?: boolean;
    tmdb?: ReturnType<typeof scriptedTmdb>;
    now?: () => number;
  } = {},
) {
  const controlled = new ControlledProber();
  prober = controlled;
  const held = options.holdCommit ? (commit = createBarrier()) : undefined;
  const started = await startTestServer({
    plex: { publicBaseUrl: "http://northwoods.lan:3000" },
    overrides: (
      db,
      { mediaRoots, schedules, catalogRemovals, collectionMaintenance },
    ) => {
      const tmdb = options.tmdb && withScriptedTmdb(db, options.tmdb.client);
      const now = options.now ?? Date.now;
      const quickLook = new QuickLookService({
        db,
        roots: mediaRoots,
        findNewFiles: (root, options) => findNewFiles(root, { db, ...options }),
        isScanning: (rootId): boolean => scanner.isScanning(rootId),
        timers: new ManualTimers(),
        now,
        log: recordingLog(),
      });
      const scanner = new CatalogScanner({
        roots: mediaRoots,
        prober: controlled,
        findNewFiles: (root, options) => findNewFiles(root, { db, ...options }),
        findStoredDetections: (rootId) => findStoredDetections(db, rootId),
        savedProbes: new SavedProbeRepository(db),
        writer: new CatalogScanWriter(db),
        schedules: {
          ensureAllEnabled: async (log) => {
            await held?.wait();
            await schedules.ensureAllEnabled(log);
          },
        },
        removals: catalogRemovals,
        breakScans: idleBreakScans,
        metadataRefresh: new IdleMetadataRefresh(),
        quickLook,
        collections: collectionMaintenance,
        metadata: tmdb?.metadata ?? withoutTmdbKey(),
        log: recordingLog(),
        now,
      });
      return {
        ...(tmdb && { tmdbKeys: tmdb.tmdbKeys }),
        quickLook,
        scanner,
      };
    },
  });
  return { ...started, prober: controlled };
}

/**
 * Adds `directory` as a media root in the Media Library and accepts the scan
 * it offers. Returns the progress dialog and its status line, the first line
 * of the live region that also announces the outcome's sentences.
 */
async function scanNewRoot(page: Page, directory: string) {
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });
  await media.getByRole("button", { name: "Add a media root…" }).click();
  const addRoot = media.getByRole("dialog", { name: "Add media root" });
  await addRoot.getByLabel("Folder on the kraziTV server").fill(directory);
  await addRoot.getByRole("button", { name: "Add root", exact: true }).click();
  await addRoot.getByRole("button", { name: "Scan", exact: true }).click();
  await expect(addRoot).toBeHidden();
  const scanning = media.getByRole("dialog", { name: "Scanning media root" });
  await expect(scanning).toBeVisible();
  const statusLine = scanning.getByRole("status").locator("p").first();
  return { media, scanning, statusLine };
}

test("lays each airing choice's radio beside its label", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Channel 69 airs "Item 1" now, so removing it offers the airing choice.
  const { server } = await startScheduleScenarioServer();
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });
  await media.getByRole("checkbox", { name: "Select Item 1" }).check();
  await media
    .getByRole("group", { name: "Selected media" })
    .getByRole("button", { name: "Delete…", exact: true })
    .click();
  const dialog = media.getByRole("dialog", { name: "Delete media" });

  for (const label of [
    "Let it finish",
    "Stop it now and rebuild the schedule",
  ]) {
    const radio = await dialog
      .getByRole("radio", { name: new RegExp(label) })
      .boundingBox();
    const text = await dialog.getByText(label, { exact: true }).boundingBox();
    // Beside, not above: left of the label and level with its first line.
    expect(radio!.x + radio!.width).toBeLessThanOrEqual(text!.x);
    expect(radio!.y).toBeLessThan(text!.y + text!.height);
    expect(radio!.y + radio!.height).toBeGreaterThan(text!.y);
  }
});

test("removes selected media through the Media Library against real routes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server, db } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db
        .insertInto("media_items")
        .values([
          titledItemFixture("Northwoods"),
          titledItemFixture("Southwoods"),
        ])
        .execute();
    },
  });
  await injectBrowserApi(page, server);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });

  const remove = media
    .getByRole("group", { name: "Selected media" })
    .getByRole("button", { name: "Delete…", exact: true });
  await expect(remove).toBeDisabled();
  await media.getByRole("checkbox", { name: "Select Northwoods" }).check();
  await remove.click();
  const dialog = media.getByRole("dialog", { name: "Delete media" });
  await expect(
    dialog.getByText("1 selected media item will be deleted from the catalog."),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(media.getByText("Deleted 1 media item.")).toBeVisible();
  await expect(
    media.getByRole("checkbox", { name: "Select Northwoods" }),
  ).toHaveCount(0);
  await expect(
    media.getByRole("checkbox", { name: "Select Southwoods" }),
  ).not.toBeChecked();
  await expect(remove).toBeDisabled();
  // The row itself goes in a purge some seconds later.
  await expect(
    db
      .selectFrom("media_items")
      .select("title")
      .where("removed_at", "is", null)
      .execute(),
  ).resolves.toEqual([{ title: "Southwoods" }]);
  expect(errors).toEqual([]);
});

// jsdom lays nothing out, so only a real browser shows whether the path
// breaks inside its sentence or scrolls the dialog sideways.
test("breaks an unbroken folder name inside the Delete media root sentence", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // No space or hyphen, so the browser finds nowhere of its own to break.
  const folder =
    "Star.Trek.Deep.Space.Nine.Complete.Series.S01.S07.1080p.BluRay.x265.AAC.5.1";
  expect(folder).toHaveLength(75);
  const path = `/media/${folder}`;
  const { server } = await startTestServer({
    seed: async (db) => {
      await db
        .insertInto("media_roots")
        .values({ ...rootFixture, path, path_key: path })
        .execute();
    },
  });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });
  await media.getByRole("button", { name: `Actions for ${path}` }).click();
  // Only the top layer lies over the taskbar and a tray balloon, which no
  // z-index inside a window reaches.
  expect(
    await media
      .getByRole("menu")
      .evaluate((menu) => menu.matches(":popover-open")),
  ).toBe(true);
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = media.getByRole("dialog", { name: "Delete media root" });
  await expect(
    dialog.getByText(
      `${path} and its 0 media items will be deleted from the catalog.`,
    ),
  ).toBeVisible();

  expect(
    await dialog
      .locator(".window-dialog-body")
      .evaluate((body) => body.scrollWidth <= body.clientWidth),
  ).toBe(true);
});

// Each width gives the panels a different size: three across in a wide window,
// three across at their narrowest, and one across in a narrow window.
test("breaks an unbroken media root and tag inside their filter panels", async ({
  page,
}) => {
  const path =
    "/storage/Television_Commercials_1970_1989_Complete_Digitized_Collection";
  const tag = "SaturdayMorningCartoonCommercialsFromTheNineteenEighties";
  const { server } = await startTestServer({
    seed: async (db) => {
      await db
        .insertInto("media_roots")
        .values({ ...rootFixture, path, path_key: path })
        .execute();
      await db
        .insertInto("media_items")
        .values(titledItemFixture("Northwoods"))
        .execute();
      await db
        .insertInto("tags")
        .values({ id: "tag", name: tag, name_key: tag.toLowerCase() })
        .execute();
      await db
        .insertInto("media_item_tags")
        .values({ media_item_id: "Northwoods", tag_id: "tag", position: 0 })
        .execute();
    },
  });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });
  await media.getByRole("button", { name: "Filter…" }).click();
  const dialog = media.getByRole("dialog", { name: "Filter media" });

  for (const width of [1280, 560, 380]) {
    await page.setViewportSize({ width, height: 700 });
    for (const [legend, name] of [
      ["Media root", path],
      ["Tag", tag],
    ]) {
      const section = dialog.getByRole("group", { name: legend, exact: true });
      await expect(section.getByText(name)).toBeVisible();
      expect(
        await section
          .locator(".filter-options")
          .evaluate((list) => list.scrollWidth <= list.clientWidth),
        `${legend} at ${width}px`,
      ).toBe(true);
    }
  }
});

// A narrow desktop window, not a phone: phone width is not a supported
// layout, but an owner may drag the browser window small on a desktop.
test("picks a media root by browsing real server folders in a narrow desktop window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { server, db } = await startTestServer();
  await injectBrowserApi(page, server);
  const directory = await createTemporaryDirectory();
  await mkdir(join(directory, "Shows"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", {
    name: "Media Library",
    exact: true,
  });
  await media.getByRole("button", { name: "Add a media root…" }).click();
  const addRoot = media.getByRole("dialog", { name: "Add media root" });
  await addRoot.getByLabel("Folder on the kraziTV server").fill(directory);

  await addRoot.getByRole("button", { name: "Browse…" }).click();
  const browser = addRoot.getByRole("group", { name: "Server folders" });
  await browser.getByRole("button", { name: "Shows", exact: true }).click();
  await expect(browser.getByText("No folders here.")).toBeVisible();
  await expect(addRoot.getByLabel("Folder on the kraziTV server")).toHaveValue(
    join(directory, "Shows"),
  );
  // The whole dialog, Add root included, stays inside the narrow desktop window.
  await expect(
    addRoot.getByRole("button", { name: "Add root", exact: true }),
  ).toBeInViewport();
  await addRoot.getByRole("button", { name: "Add root", exact: true }).click();
  // The scan offer stays inside the window too; declining keeps the root.
  await expect(
    addRoot.getByRole("button", { name: "Not now", exact: true }),
  ).toBeInViewport();
  await addRoot.getByRole("button", { name: "Not now", exact: true }).click();

  await expect(addRoot).toBeHidden();
  await expect(
    db.selectFrom("media_roots").select("path").execute(),
  ).resolves.toEqual([{ path: join(directory, "Shows") }]);
  expect(errors).toEqual([]);
});

test("operates title-bar controls on an inactive window with one click", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server } = await startTestServer();
  await injectBrowserApi(page, server);
  await page.goto("/");
  const shortcuts = page.getByLabel("Desktop programs");
  /** Opens a program and moves it to the bottom-right so earlier windows' controls stay uncovered. */
  async function openAside(name: string) {
    await shortcuts.getByRole("button", { name, exact: true }).click();
    const title = page.getByLabel(new RegExp(`${name} window`));
    for (let step = 0; step < 20; step++) {
      await title.press("ArrowDown");
      await title.press("ArrowRight");
    }
    return page.getByRole("region", { name, exact: true });
  }
  await shortcuts
    .getByRole("button", { name: "Media Library", exact: true })
    .click();
  const media = page.getByRole("region", { name: "Media Library" });
  const collections = await openAside("Collections");

  await expect(media).toHaveClass(/inactive/);
  await media.getByRole("button", { name: "Maximize Media Library" }).click();
  await expect(media).toHaveClass(/maximized/);
  await media.getByRole("button", { name: "Restore Media Library" }).click();

  await expect(collections).toHaveClass(/inactive/);
  await collections.getByRole("button", { name: "Close Collections" }).click();
  await expect(collections).toHaveCount(0);

  await openAside("Program Guide");
  await expect(media).toHaveClass(/inactive/);
  await media.getByRole("button", { name: "Minimize Media Library" }).click();
  await expect(media).toBeHidden();
});

// jsdom has no layout, so it can neither slide the desktop nor cut off a tip.
test("keeps the desktop still and its tips whole in a narrow browser window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 380, height: 700 });
  const { server } = await startTestServer();
  await injectBrowserApi(page, server);
  await page.goto("/");
  const shell = page.locator(".desktop-shell");
  // A hidden tip sticks out nowhere, so there is nothing to slide to.
  expect(
    await shell.evaluate((element) => element.scrollWidth),
  ).toBeLessThanOrEqual(380);

  // The longest tip, on the icon nearest the right edge.
  const shortcuts = page.getByLabel("Desktop programs");
  await shortcuts
    .getByRole("button", { name: "My Channels", exact: true })
    .press("End");
  const tip = page.locator('.tooltip[data-shown="true"]');
  await expect(tip).toBeInViewport({ ratio: 1 });

  await shortcuts
    .getByRole("button", { name: "My Channels", exact: true })
    .press("Enter");
  await page.getByRole("button", { name: "New channel…" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New channel" });
  await expect(dialog.getByRole("textbox").first()).toBeFocused();
  // Focus given to something past both edges moves nothing either.
  expect(
    await shell.evaluate((element) => {
      const field = element.appendChild(document.createElement("input"));
      field.style.cssText = "position: absolute; left: 900px; top: 2000px";
      field.focus();
      const moved = [element.scrollLeft, element.scrollTop];
      field.remove();
      return moved;
    }),
  ).toEqual([0, 0]);
});

test("keeps a dialog's close button inside it beside a long title without spaces", async ({
  page,
}) => {
  const { server } = await startTestServer();
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "My Channels", exact: true })
    .click();
  await page.getByRole("button", { name: "New channel…" }).first().click();
  const bar = page.locator(".window-dialog-title");
  // Written over a plain title: the dialogs that take one from the library
  // need a scanned file or a filled bucket, and all share this title bar.
  await bar
    .locator("span")
    .evaluate((title) => (title.textContent = "A_long_name_".repeat(10)));
  const outer = await bar.boundingBox();
  const close = await bar.getByRole("button").boundingBox();
  expect(close!.x + close!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
});

test("keeps My Channels' buttons in view over nine channels and ends a long caption in an ellipsis", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server } = await startTestServer();
  const longName =
    "The Northwoods Late Night Classic Movie and Saturday Cartoon Network";
  // The long name sorts first, so its row is in view without scrolling.
  for (let number = 1; number <= 9; number++)
    await createChannel(server, {
      number: String(number),
      name: number === 1 ? longName : `Channel ${number}`,
    });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "My Channels", exact: true })
    .click();
  const channels = page.getByRole("region", {
    name: "My Channels",
    exact: true,
  });
  await expect(channels.getByRole("row")).toHaveCount(10);
  // A shorter window, so nine rows overflow it.
  const title = page.getByLabel(/My Channels window/);
  for (let step = 0; step < 12; step++) await title.press("Shift+ArrowUp");

  const content = channels.locator(".window-content");
  expect(
    await content.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  const bar = channels.locator(".sticky-list-actions");
  const shown = await content.boundingBox();
  const stuck = await bar.boundingBox();
  expect(stuck!.y + stuck!.height).toBeLessThanOrEqual(
    shown!.y + shown!.height + 1,
  );
  await page.screenshot({ path: "../../data/web-my-channels-nine.png" });

  await channels.getByRole("button", { name: longName, exact: true }).click();
  await channels
    .getByRole("button", { name: "Properties", exact: true })
    .click();
  const properties = page.getByRole("region", {
    name: `${longName} Properties`,
    exact: true,
  });
  // Narrowed to its minimum width, so the caption overflows whichever
  // fallback font the machine has.
  const propertiesTitle = properties.getByLabel(/ Properties window\./);
  for (let step = 0; step < 16; step++)
    await propertiesTitle.press("Shift+ArrowLeft");
  const caption = properties.locator(".window-title");
  expect(
    await caption.evaluate((element) => ({
      overflows: element.scrollWidth > element.clientWidth,
      textOverflow: getComputedStyle(element).textOverflow,
    })),
  ).toEqual({ overflows: true, textOverflow: "ellipsis" });
  // The caption gives way; the close button stays inside the window.
  const frame = await properties.boundingBox();
  const close = await properties
    .getByRole("button", { name: `Close ${longName} Properties` })
    .boundingBox();
  expect(close!.x + close!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  await properties.locator(".title-bar").screenshot({
    path: "../../data/web-long-caption.png",
  });
});

// jsdom never turns Enter in a field into a click on the form's first
// submit button, so only a real browser can show Enter pressing OK.
test("presses OK with Enter in a property sheet, closing it unchanged or saving its change", async ({
  page,
}) => {
  const { server } = await startTestServer();
  await createChannel(server, { number: "69", name: "Northwoods TV" });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "My Channels", exact: true })
    .click();
  const channels = page.getByRole("region", {
    name: "My Channels",
    exact: true,
  });
  const anyProperties = page.getByRole("region", { name: / Properties$/ });
  // Opens the channel's General tab and returns its Name field.
  const openGeneral = async (channelName: string) => {
    await channels
      .getByRole("button", { name: channelName, exact: true })
      .click();
    await channels
      .getByRole("button", { name: "Properties", exact: true })
      .click();
    const properties = page.getByRole("region", {
      name: `${channelName} Properties`,
      exact: true,
    });
    // A channel with no shows moves to Lineup once its lineup reads; wait
    // for that, or the General click can land first and be undone.
    await expect(
      properties.getByRole("tab", { name: "Lineup" }),
    ).toHaveAttribute("aria-selected", "true");
    await properties.getByRole("tab", { name: "General" }).click();
    return properties.getByLabel("Name", { exact: true });
  };

  // Unchanged, Enter closes the sheet at once, through OK's no-change path.
  await (await openGeneral("Northwoods TV")).press("Enter");
  await expect(anyProperties).toHaveCount(0);

  // Changed, Enter saves it and closes, as OK does.
  const name = await openGeneral("Northwoods TV");
  await name.fill("Lakeside TV");
  await name.press("Enter");
  await expect(anyProperties).toHaveCount(0);
  const listed = await send(server, "GET", "/channels");
  expect(listed.body).toMatchObject([{ number: "69", name: "Lakeside TV" }]);
});

test("saves a channel's broadcast profile and restarts it against real routes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { server } = await startTestServer();
  const created = await createChannel(server, {
    number: "69",
    name: "Northwoods TV",
  });
  const { id } = created.json<{ id: string }>();
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "My Channels", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Northwoods TV", exact: true })
    .dblclick();
  const properties = page.getByRole("region", {
    name: "Northwoods TV Properties",
    exact: true,
  });
  // The empty lineup moves the sheet to Lineup once it reads.
  await expect(properties.getByRole("tab", { name: "Lineup" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await properties.getByRole("tab", { name: "Broadcast" }).click();

  await properties
    .getByRole("combobox", { name: "Size", exact: true })
    .selectOption("720p");
  await properties
    .getByRole("combobox", { name: "Effort" })
    .selectOption("Highest, needs a very fast processor");
  await expect(
    properties.getByText(/^Highest needs a very fast processor/),
  ).toBeVisible();
  const restart = properties.getByRole("button", {
    name: "Restart channel now…",
  });
  await expect(restart).toBeDisabled();
  await page.screenshot({ path: "../../data/web-broadcast-tab.png" });
  await properties.getByRole("button", { name: "Apply" }).click();
  await expect(restart).toBeEnabled();
  const stored = await send(server, "GET", `/channels/${id}/broadcast-profile`);
  expect(stored.body).toMatchObject({
    sizeMode: "auto",
    ceiling: 720,
    effort: "highest",
  });

  await restart.click();
  await page.screenshot({ path: "../../data/web-broadcast-restart.png" });
  await properties
    .getByRole("button", { name: "Restart", exact: true })
    .click();
  await expect(
    properties.getByText(/^The channel starts with your saved settings/),
  ).toBeVisible();
});

test("operates the real catalog-to-Plex loop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { server, prober: controlled } = await startScanServer();
  await injectBrowserApi(page, server);
  const directory = await createTemporaryDirectory();
  await writeFile(
    join(directory, "Northwoods.mp4"),
    "test media; probing is controlled",
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "start", exact: true }),
  ).toBeVisible();

  const { media, scanning, statusLine } = await scanNewRoot(page, directory);
  await controlled.waitForStarted(1);
  await expect(statusLine).toHaveText("Reading media files…");
  const bar = scanning.getByRole("progressbar");
  await expect(bar).toHaveAttribute("aria-valuemax", "1");
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  await expect(scanning.getByText("0 of 1 files")).toBeVisible();
  const close = scanning.getByRole("button", {
    name: "Close Scanning media root",
  });
  await expect(close).toBeDisabled();
  const busyClose = await closeButtonLook(close);
  await expect(media.locator(".window-content")).toHaveAttribute("inert", "");
  await expect(
    page
      .getByLabel("Desktop programs")
      .getByRole("button", { name: "Collections", exact: true }),
  ).toBeEnabled();
  controlled.resolveAll({ ...PROBE_RESULT, durationMs: 1_200_000 });
  await expect(statusLine).toHaveText("Scan completed.");
  await expect(close).toBeEnabled();
  // A disabled close button must not look like the one that works.
  expect(await closeButtonLook(close)).not.toEqual(busyClose);
  await expect(
    scanning.locator(".facts dt", { hasText: "Files found" }).locator("+ dd"),
  ).toHaveText("1");
  await scanning.getByRole("button", { name: "OK", exact: true }).click();
  await expect(scanning).toBeHidden();
  await expect(media.getByRole("cell", { name: /^Northwoods / })).toBeVisible();
  await media.getByRole("button", { name: "Minimize Media Library" }).click();

  await page.getByRole("button", { name: "start", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Start programs" })
    .getByRole("button", { name: /Collections/ })
    .click();
  const collections = page.getByRole("region", {
    name: "Collections",
    exact: true,
  });
  await collections.getByRole("button", { name: "New collection…" }).click();
  const newCollection = collections.getByRole("dialog", {
    name: "New collection",
  });
  // Long enough to run to two lines in the Lineup's Show column, so the
  // Lineup row check below measures columns competing for width.
  const showName = "Northwoods Saturday Morning Cartoons and Late Night Movies";
  await newCollection.getByLabel("Collection name").fill(showName);
  await newCollection
    .getByRole("button", { name: "Create collection" })
    .click();
  await expect(newCollection).toBeHidden();
  // The new collection opens in its own properties window.
  const collection = page.getByRole("region", {
    name: `${showName} Properties`,
    exact: true,
  });
  await collection
    .getByRole("checkbox", { name: /^Select Northwoods/ })
    .check();
  await collection
    .getByRole("button", { name: "Add selected (1)", exact: true })
    .click();
  await collection.getByRole("button", { name: "Save changes" }).click();
  await expect(
    collection.getByText("1 of 1 can air", { exact: true }),
  ).toBeVisible();
  await collection
    .getByRole("button", { name: `Close ${showName} Properties` })
    .click();
  await collections.getByRole("button", { name: "Close Collections" }).click();

  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "My Channels", exact: true })
    .click();
  const channels = page.getByRole("region", {
    name: "My Channels",
    exact: true,
  });
  await channels.getByRole("button", { name: "New channel…" }).click();
  const newChannel = channels.getByRole("dialog", { name: "New channel" });
  await newChannel.getByLabel("Channel number", { exact: true }).fill("69");
  await newChannel
    .getByLabel("Channel name", { exact: true })
    .fill("Northwoods TV");
  await newChannel
    .getByRole("button", { name: "Create channel", exact: true })
    .click();
  await expect(newChannel).toBeHidden();
  // The new channel opens in its own properties window.
  const properties = page.getByRole("region", {
    name: "Northwoods TV Properties",
    exact: true,
  });
  await properties.getByRole("tab", { name: "Lineup" }).click();
  await properties.getByRole("button", { name: "Add shows…" }).click();
  const addShows = properties.getByRole("dialog", { name: "Add shows" });
  await addShows
    .getByRole("checkbox", { name: new RegExp(`^${showName}`) })
    .check();
  // The footer is on screen before anything scrolls, so a first-time owner
  // sees how to continue.
  await expectFooterButtonShown(addShows, "Next (1)");
  await addShows.getByRole("button", { name: "Next (1)" }).click();
  // One unmatched file suggests no per sitting, so the owner chooses.
  // Until then Add is disabled and says why.
  const perSitting = addShows.getByLabel("Plays at a time");
  const add = addShows.getByRole("button", { name: "Add (1)" });
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription(
    `Choose how much plays at a time for ${showName}.`,
  );
  // A custom range with one end missing adds nothing either, even by
  // Enter, which a disabled Add never submits.
  await perSitting.selectOption({ label: "Custom…" });
  await addShows
    .getByLabel("Turn length")
    .selectOption({ label: "A time within a range" });
  await addShows.getByLabel("At least minutes").fill("30");
  await expect(add).toBeDisabled();
  await addShows.getByLabel("At least minutes").press("Enter");
  await expect(addShows).toBeVisible();
  await expect(properties.getByRole("table", { name: "Shows" })).toHaveCount(0);
  await perSitting.selectOption({ label: "1 program" });
  await addShows.getByRole("button", { name: "Add (1)" }).click();
  await expect(addShows).toBeHidden();
  // The server already generated the schedule, and nothing was airing on
  // the new channel, so the first show asks no rebuild question.
  await expect(
    properties
      .getByRole("table", { name: "Shows" })
      .getByRole("button", { name: showName, exact: true }),
  ).toBeVisible();
  await expect(properties.getByRole("dialog")).toHaveCount(0);
  // At the size Channel Properties opens at, Play order and At a time stay
  // on one line and the Show column gives, so no show's row runs to more
  // than two lines of text in any cell. Only a name that wraps puts the
  // columns under pressure; a short one fits whatever the column classes.
  const [showLines, playOrderLines, atATimeLines, ...otherLines] =
    await properties
      .getByRole("table", { name: "Shows" })
      .locator("tbody tr")
      .evaluate((row: HTMLTableRowElement) =>
        [...row.cells].map((cell) => {
          const tops: number[] = [];
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(text);
            for (const box of range.getClientRects())
              if (box.width > 0) tops.push(box.top);
          }
          tops.sort((a, b) => a - b);
          return tops.filter(
            (top, index) => index === 0 || top - tops[index - 1] > 2,
          ).length;
        }),
      );
  expect(showLines).toBe(2);
  expect([playOrderLines, atATimeLines]).toEqual([1, 1]);
  for (const lines of otherLines) expect(lines).toBeLessThanOrEqual(2);
  // Show Properties opens on General with OK in view the same way; OK on
  // the unchanged sheet closes it without a save.
  await properties.getByRole("button", { name: showName, exact: true }).click();
  await properties
    .getByRole("button", { name: "Properties", exact: true })
    .click();
  const showProperties = properties.getByRole("dialog", {
    name: showName,
  });
  await expectFooterButtonShown(showProperties, "OK");
  await showProperties.getByRole("button", { name: "OK", exact: true }).click();
  await expect(showProperties).toBeHidden();
  await properties.getByRole("tab", { name: "Preview" }).click();
  await expect(
    properties.getByRole("list", { name: "Upcoming shows" }),
  ).toContainText(showName);
  await properties
    .getByRole("button", { name: "Close Northwoods TV Properties" })
    .click();
  await channels.getByRole("button", { name: "Maximize My Channels" }).click();
  await expect(channels).toHaveClass(/maximized/);
  await channels.getByRole("button", { name: "Restore My Channels" }).click();
  await channels.getByRole("button", { name: "Close My Channels" }).click();

  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Program Guide", exact: true })
    .click();
  const guide = page.getByRole("region", {
    name: "Program Guide",
    exact: true,
  });
  const programs = guide.getByRole("list", {
    name: "Programs on Northwoods TV",
  });
  await expect(
    programs.getByRole("listitem").filter({ hasText: "Northwoods" }).first(),
  ).toBeVisible();
  // The channel went on air when its lineup was saved, so a block is airing.
  await expect(programs.locator(".guide-block.airing")).toHaveCount(1);
  await expect(
    guide.getByRole("button", { name: "Now", exact: true }),
  ).toBeVisible();
  const title = guide.getByLabel(/Program Guide window/);
  const before = await guide.boundingBox();
  await title.hover();
  await page.mouse.down();
  await page.mouse.move((before?.x ?? 0) + 200, (before?.y ?? 0) + 90);
  await page.mouse.up();
  const after = await guide.boundingBox();
  expect(after?.x).not.toBe(before?.x);
  await page.screenshot({
    path: "../../data/web-guide-1280.png",
  });
  // The first run ends watching the channel in TV. The browser job has no
  // FFmpeg, so the stream answers with the committed test pattern; this
  // route is registered after the API route, so it answers first.
  const pattern = await readFile(
    new URL("fixtures/test-pattern.mpegts", import.meta.url),
  );
  await page.route("http://127.0.0.1:3000/channels/*/stream", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "video/MP2T",
        "Access-Control-Allow-Origin": "http://127.0.0.1:5173",
      },
      body: pattern,
    }),
  );
  await guide
    .getByRole("button", { name: "Watch 69 Northwoods TV on TV" })
    .click();
  const tv = page.getByRole("region", { name: "TV", exact: true });
  await expect
    .poll(() =>
      tv
        .getByLabel("69 Northwoods TV")
        .evaluate((video: HTMLVideoElement) => video.currentTime),
    )
    .toBeGreaterThan(1);
  await tv.getByRole("button", { name: "Close TV" }).click();
  await guide.getByRole("button", { name: "Close Program Guide" }).click();

  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Plex Setup", exact: true })
    .click();
  const plex = page.getByRole("region", { name: "Plex Setup", exact: true });
  await expect(plex.getByLabel("Tuner base URL", { exact: true })).toHaveValue(
    "http://northwoods.lan:3000",
  );
  await expect(plex.getByLabel("XMLTV guide URL", { exact: true })).toHaveValue(
    "http://northwoods.lan:3000/plex/xmltv.xml",
  );
  await plex.getByRole("button", { name: "Close Plex Setup" }).click();
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Live Monitor", exact: true })
    .click();
  const monitor = page.getByRole("region", {
    name: "Live Monitor",
    exact: true,
  });
  await expect(
    monitor.getByText("kraziTV is running", { exact: true }),
  ).toBeVisible();
  await monitor
    .getByRole("combobox", { name: "Channel", exact: true })
    .selectOption({ label: "69 · Northwoods TV" });
  await expect(monitor.getByText("Position", { exact: true })).toBeVisible();
  await monitor.getByRole("button", { name: "Close Live Monitor" }).click();
  await page.screenshot({
    path: "../../data/web-desktop-1280.png",
  });
  expect(errors).toEqual([]);
  // The taskbar sits on the bottom edge of the 800px-tall desktop.
  const tray = await page.locator(".taskbar").boundingBox();
  expect(tray?.y).toBe(800 - 32);
});

// Spec 0006: the step a first-time owner stalled on. A scan made before TMDB
// was set up leaves every file not looked up; saving a key looks them up,
// the tray counts them while they run, and once a poll sees them end it
// offers what they found. The balloon is the walk's last step, since it
// opens by itself over the bottom-right of the screen.
test("looks up a first scan once TMDB is set up, then offers its collections from the tray", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const tmdb = scriptedTmdb();
  tmdb.tmdb.series.push(SCAN_FIREFLY);
  // Holds the series search, so the tray is read while the lookups run.
  const search = (lookup = createBarrier());
  tmdb.tmdb.holds.set("/3/search/tv", search);
  const { server, prober: controlled } = await startScanServer({ tmdb });
  await injectBrowserApi(page, server);
  const directory = await createTemporaryDirectory();
  const season = join(directory, "Firefly", "Season 1");
  await mkdir(season, { recursive: true });
  for (const file of ["s01e01.mp4", "s01e02.mp4"])
    await writeFile(join(season, file), "test media; probing is controlled");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");

  const { media, scanning, statusLine } = await scanNewRoot(page, directory);
  await controlled.waitForStarted(2);
  controlled.resolveAll(PROBE_RESULT);
  await expect(statusLine).toHaveText("Scan completed.");
  await scanning.getByRole("button", { name: "OK", exact: true }).click();
  // With no key nothing was looked up, and the root says how much.
  await expect(
    media.getByText("2 not looked up", { exact: true }),
  ).toBeVisible();
  await media.getByRole("button", { name: "Close Media Library" }).click();

  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Account Settings", exact: true })
    .click();
  const settings = page.getByRole("region", {
    name: "Account Settings",
    exact: true,
  });
  await settings
    .getByRole("button", { name: "Set up TMDB", exact: true })
    .click();
  await settings.getByLabel("API Read Access Token").fill(SCRIPTED_TMDB_KEY);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    settings.getByText(
      "kraziTV is looking up 2 files on TMDB. Keep working; the tray will tell you when it's done.",
      { exact: true },
    ),
  ).toBeVisible();
  // The tray icon carries the running count; no balloon opens for it.
  await expect(
    page.getByRole("button", {
      name: "Looking up files on TMDB: 0 of 2",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".tray-balloon")).toHaveCount(0);

  search.release();
  // The shell polls the roots every few seconds while a job runs, so the
  // balloon waits for the poll that sees the lookups end.
  const balloon = page.getByRole("dialog", {
    name: "kraziTV found 1 show",
    exact: true,
  });
  await expect(balloon).toBeVisible({ timeout: 15_000 });
  await expect(balloon).toHaveAccessibleDescription(
    "Make it into a collection, then put it on a channel.",
  );
  await expect(balloon.getByRole("img", { name: "Gregg" })).toBeVisible();
  const make = balloon.getByRole("button", {
    name: "Make collections",
    exact: true,
  });
  // A balloon that opened by itself leaves the focus where it was.
  await expect(make).not.toBeFocused();
  await make.click();
  await expect(balloon).toBeHidden();
  const discover = page
    .getByRole("region", { name: "Collections", exact: true })
    .getByRole("dialog", { name: "Discover collections" });
  await expect(discover).toBeVisible();
  await expect(
    discover.getByText("2 cataloged episodes of the TV series Firefly", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    discover.getByRole("button", {
      name: "Create automatic collection from Firefly",
    }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

// Spec 0013: a file added after a scan is noticed, announced once by Media
// Library and Gregg, and added in one click that reads that file alone.
test("notices a new file, then scans only that file from Gregg's balloon", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Past the 15 minutes a file just written is left alone for.
  const { server, prober: controlled } = await startScanServer({
    now: () => Date.now() + 20 * 60_000,
  });
  await injectBrowserApi(page, server);
  const directory = join(await createTemporaryDirectory(), "TV Shows");
  await mkdir(directory);
  const alpha = join(directory, "Alpha.mp4");
  await writeFile(alpha, "test media");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");

  const { media, scanning, statusLine } = await scanNewRoot(page, directory);
  await controlled.waitForStarted(1);
  // With its real size and time stored, the look finds this file unchanged.
  const { size, mtimeMs } = await stat(alpha);
  controlled.resolveAll({
    ...PROBE_RESULT,
    fileSize: size,
    fileModifiedAt: Math.trunc(mtimeMs),
  });
  await expect(statusLine).toHaveText("Scan completed.");
  await scanning.getByRole("button", { name: "OK", exact: true }).click();
  const bravo = join(directory, "Bravo.mp4");
  await writeFile(bravo, "test media");

  // Turning the daily look back on looks right away, so nothing waits a day.
  // Media Library covers the desktop shortcut, so this opens from Start.
  await page.getByRole("button", { name: "start", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Start programs" })
    .getByRole("button", { name: /^Account Settings/ })
    .click();
  const settings = page.getByRole("region", {
    name: "Account Settings",
    exact: true,
  });
  for (const checked of [false, true]) {
    await settings
      .getByRole("button", { name: "Look for new files", exact: true })
      .click();
    await settings
      .getByLabel("Look for new files every day")
      .setChecked(checked);
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      settings.getByRole("button", { name: "Save", exact: true }),
    ).toBeHidden();
  }

  // The shell polls the look until it ends; nothing here reloads the page.
  const balloon = page.getByRole("dialog", {
    name: "1 new file found",
    exact: true,
  });
  await expect(balloon).toBeVisible({ timeout: 15_000 });
  await expect(balloon).toHaveAccessibleDescription(
    "It was added to TV Shows since your last scan. kraziTV will read only this one.",
  );
  const count = media.getByText("1 new file", { exact: true });
  await expect(count).toBeVisible();

  await balloon
    .getByRole("button", { name: "Scan new files", exact: true })
    .click();
  await controlled.waitForStarted(2);
  controlled.resolveAll(PROBE_RESULT);
  await expect(count).toBeHidden({ timeout: 15_000 });
  await expect(balloon).toBeHidden();
  await expect(
    page.getByRole("button", { name: "1 new file found", exact: true }),
  ).toHaveCount(0);
  await expect(media.getByRole("cell", { name: /^Bravo / })).toBeVisible();
  expect(controlled.started.map(({ path }) => path)).toEqual([alpha, bravo]);
  expect(errors).toEqual([]);
});

/**
 * Asserts a dialog's footer button lies inside the dialog's visible box
 * while the body is still unscrolled, so the owner sees it without being
 * told to scroll. Playwright would scroll it into view before a click, so
 * the click alone proves nothing.
 */
async function expectFooterButtonShown(dialog: Locator, name: string) {
  const body = dialog.locator(".window-dialog-body");
  expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
  const frame = await dialog.boundingBox();
  const button = await dialog
    .getByRole("button", { name, exact: true })
    .boundingBox();
  expect(button!.y).toBeGreaterThanOrEqual(frame!.y);
  expect(button!.y + button!.height).toBeLessThanOrEqual(
    frame!.y + frame!.height,
  );
}

/** The computed styles that tell a disabled title-bar button from an enabled one. */
function closeButtonLook(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundImage + style.backgroundColor,
      filter: style.filter,
      opacity: style.opacity,
    };
  });
}

/** The CSS animations running on an element; the stylesheet is the dialog's only motion. */
function runningAnimations(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.getAnimations().length);
}

for (const pass of [
  { name: "wide", viewport: { width: 1280, height: 800 }, reduced: false },
  {
    name: "reduced-motion",
    viewport: { width: 1280, height: 800 },
    reduced: true,
  },
]) {
  test(`draws the scan progress visuals in the ${pass.name} pass`, async ({
    page,
  }) => {
    await page.setViewportSize(pass.viewport);
    await page.emulateMedia({
      reducedMotion: pass.reduced ? "reduce" : "no-preference",
    });
    const { server, prober: controlled } = await startScanServer({
      holdCommit: true,
    });
    await injectBrowserApi(page, server);
    const directory = await createTemporaryDirectory();
    const files = ["Alpha.mp4", "Beta.mp4", "Gamma.mp4"];
    for (const file of files)
      await writeFile(
        join(directory, file),
        "test media; probing is controlled",
      );
    await page.goto("/");
    const { scanning, statusLine } = await scanNewRoot(page, directory);
    const bar = scanning.getByRole("progressbar");
    const fill = bar.locator(".segmented-progress-fill");
    const paper = scanning.locator(".scan-paper-x");

    await controlled.waitForStarted(files.length);
    controlled.started[0].resolve(PROBE_RESULT);
    await expect(scanning.getByText("1 of 3 files")).toBeVisible();
    await expect(bar).toHaveAttribute("aria-valuenow", "1");
    // The fill snaps down to whole blocks of the track's content width.
    const { filled, track } = await fill.evaluate((element) => ({
      filled: element.getBoundingClientRect().width,
      track: element.parentElement?.clientWidth ?? 0,
    }));
    expect(filled).toBe(Math.floor((track - 4) / 3 / 12) * 12);
    expect(
      await scanning.evaluate(
        (dialog) => dialog.scrollWidth <= dialog.clientWidth,
      ),
    ).toBe(true);
    expect(await runningAnimations(paper)).toBe(pass.reduced ? 0 : 1);
    if (pass.name === "wide")
      await scanning.screenshot({ path: "../../data/web-scan-probing.png" });

    controlled.resolveAll(PROBE_RESULT);
    await expect(statusLine).toHaveText("Saving to the catalog…");
    await expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(await runningAnimations(paper)).toBe(0);
    expect(await runningAnimations(fill)).toBe(pass.reduced ? 0 : 1);
    expect((await fill.boundingBox())?.width).toBeGreaterThan(0);
    if (pass.name === "wide")
      await scanning.screenshot({ path: "../../data/web-scan-committing.png" });

    commit?.release();
    await expect(statusLine).toHaveText("Scan completed.");
    await expect(scanning.locator(".scan-animation")).toBeVisible();
    expect(await runningAnimations(paper)).toBe(0);
    await scanning.getByRole("button", { name: "OK", exact: true }).click();
    await expect(scanning).toBeHidden();
  });
}
