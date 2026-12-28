import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const CLIP_URL =
  "http://127.0.0.1:3000/media-items/show/break-previews/clip?acrossMs=30000";

/**
 * The server sends a break preview whole, as a fragmented MP4 written to a
 * pipe, and answers no byte ranges. This keeps a plain `<video>` able to play
 * one. The browser test job has no FFmpeg, so the route answers with a clip
 * `BreakPreviewer` made across the middle of a one-minute test pattern.
 */
test("a plain video element plays a break preview to its end, twice", async ({
  page,
}) => {
  const body = await readFile(
    new URL("fixtures/break-preview.mp4", import.meta.url),
  );
  await page.route(CLIP_URL, (route) =>
    route.fulfill({ status: 200, contentType: "video/mp4", body }),
  );
  await page.setContent(`<video muted src="${CLIP_URL}"></video>`);

  const played = await page
    .locator("video")
    .evaluate(async (video: HTMLVideoElement) => {
      /** Plays from wherever the clip is, or its start once it has ended. */
      const playToEnd = async () => {
        const ended = new Promise((resolve, reject) => {
          video.addEventListener("ended", resolve, { once: true });
          video.addEventListener(
            "error",
            () => reject(new Error(video.error?.message)),
            { once: true },
          );
        });
        await video.play();
        await ended;
        return video.currentTime;
      };
      const first = await playToEnd();
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      return {
        ends: [first, await playToEnd()],
        frames,
        size: [video.videoWidth, video.videoHeight],
      };
    });

  expect(played.size).toEqual([160, 90]);
  expect(played.frames).toBeGreaterThan(100);
  // Five seconds either side of the break.
  for (const end of played.ends) {
    expect(Math.abs(end - 10)).toBeLessThan(0.2);
  }
});
