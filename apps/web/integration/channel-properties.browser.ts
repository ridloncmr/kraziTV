import { expect, test } from "@playwright/test";
import { createChannel, send } from "../../server/src/testing/api-requests.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../server/src/testing/test-environment.js";
import { vaapiEncoder } from "../src/testing/admin-fixtures.js";
import { declineTmdbReminder } from "../src/testing/declined-tmdb-reminder.js";
import {
  detachBrowserApi,
  injectBrowserApi,
} from "../src/testing/injected-api.js";

test.beforeEach(({ page }) => declineTmdbReminder(page));
test.afterEach(async ({ page }) => {
  await detachBrowserApi(page);
  await cleanUpTestEnvironment();
});

for (const { screen, viewport, scrolls } of [
  {
    screen: "a tall screen without scrolling",
    viewport: { width: 1920, height: 1200 },
    scrolls: false,
  },
  {
    screen: "a short screen by scrolling, inside the desktop",
    viewport: { width: 1280, height: 720 },
    scrolls: true,
  },
])
  test(`shows Channel Properties' OK, Cancel, and Apply whole on ${screen}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { server } = await startTestServer();
    const created = await createChannel(server, {
      number: "69",
      name: "Northwoods TV",
    });
    const { id } = created.json<{ id: string }>();
    const profile = `/channels/${id}/broadcast-profile`;
    const saved = await send(server, "GET", profile);
    await send(server, "PUT", profile, {
      ...(saved.body as object),
      ceiling: 1440,
    });
    await injectBrowserApi(page, server);
    // The Broadcast tab at its longest: a graphics chip encodes, but not at
    // the size this channel saved, and Highest, chosen below, warns.
    await page.route("http://127.0.0.1:3000/settings/video-encoder", (route) =>
      route.fulfill({
        headers: {
          "Access-Control-Allow-Origin": "http://127.0.0.1:5173",
          "Access-Control-Allow-Credentials": "true",
        },
        json: { ...vaapiEncoder, maxCeiling: 1080 },
      }),
    );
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
    await expect(
      properties.getByRole("tab", { name: "Lineup" }),
    ).toHaveAttribute("aria-selected", "true");

    const frame = await properties.boundingBox();
    const taskbar = await page.locator(".taskbar").boundingBox();
    expect(frame!.y).toBeGreaterThanOrEqual(0);
    expect(frame!.y + frame!.height).toBeLessThanOrEqual(taskbar!.y);

    for (const tab of ["General", "Broadcast"]) {
      await properties.getByRole("tab", { name: tab }).click();
      if (tab === "Broadcast") {
        await expect(
          properties.getByText(/^1440p: not available/),
        ).toBeVisible();
        await expect(
          properties.getByText(/^The graphics chip is encoding/),
        ).toBeVisible();
        await properties.getByLabel("Effort").selectOption("highest");
        await expect(
          properties.getByText(/^Highest needs a very fast processor/),
        ).toBeVisible();
      }
      for (const name of ["OK", "Cancel", "Apply"]) {
        const button = properties.getByRole("button", { name, exact: true });
        if (scrolls) await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport({ ratio: 1 });
      }
    }
  });
