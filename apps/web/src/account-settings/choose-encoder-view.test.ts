// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { VideoEncoderReport } from "../http/contracts/video-encoder.js";
import { uncheckedEncoder, vaapiEncoder } from "../testing/admin-fixtures.js";
import { openFromShortcut } from "../testing/auth-fixtures.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PATH = "/settings/video-encoder";
const TEST_PATH = `${PATH}/test`;
const VAAPI_WORDS = "uses the graphics chip (VAAPI), found on this computer";
const NONE_WORDS =
  "no graphics chip found that can encode, so it uses the processor";
const SLOW_WORDS =
  "the graphics chip found is too slow, so it uses the processor";
const FAILED_WORDS =
  "the graphics chip kept failing, so it uses the processor until you test it again";
const CHECKING_WORDS =
  "checking for a graphics chip; uses the processor until then";

const nvencFailed = {
  name: "h264_nvenc",
  status: "failed",
  detail: "Conversion failed!",
} as const;
const nothingFound: VideoEncoderReport = {
  ...uncheckedEncoder,
  candidates: [nvencFailed],
};

const tooSlow: VideoEncoderReport = {
  ...uncheckedEncoder,
  candidates: [
    { name: "h264_vaapi", status: "too_slow", detail: "0.9 times" },
    nvencFailed,
  ],
};
const turnedOff: VideoEncoderReport = {
  ...vaapiEncoder,
  active: null,
  maxCeiling: 1080,
  disabledAfterFailure: true,
};

/** Opens Account Settings' **Choose video encoder** task over what the server reports. */
async function openEncoderTask(report: VideoEncoderReport) {
  const { api, window } = await openFromShortcut();
  api.reply(PATH, report);
  fireEvent.click(
    within(window).getByRole("button", { name: "Choose video encoder" }),
  );
  await within(window).findByRole("radio", { name: "Automatic" });
  return { api, window };
}

/** One of the two choices, by its label. */
function choice(window: HTMLElement, name: string) {
  return within(window).getByRole<HTMLInputElement>("radio", { name });
}

/** The text beside a choice, which is read as its description. */
function besideChoice(window: HTMLElement, name: string) {
  const id = choice(window, name).getAttribute("aria-describedby")!;
  return document.getElementById(id)?.textContent;
}

/** One of the task's buttons. */
function button(window: HTMLElement, name: string) {
  return within(window).getByRole<HTMLButtonElement>("button", { name });
}

it.each<[string, VideoEncoderReport, string]>([
  ["a VAAPI chip", vaapiEncoder, VAAPI_WORDS],
  [
    "an NVIDIA card after a VAAPI chip that failed",
    {
      ...uncheckedEncoder,
      active: "h264_nvenc",
      candidates: [
        { name: "h264_vaapi", status: "failed", detail: "No such device" },
        { ...nvencFailed, status: "works" },
      ],
    },
    "uses the NVIDIA graphics card (experimental), found on this computer",
  ],
  ["nothing that works", nothingFound, NONE_WORDS],
  ["only a chip that is too slow", tooSlow, SLOW_WORDS],
  [
    "only a chip too slow to finish its test in time",
    {
      ...uncheckedEncoder,
      candidates: [
        { name: "h264_vaapi", status: "timed_out", detail: "5 seconds" },
        nvencFailed,
      ],
    },
    SLOW_WORDS,
  ],
  [
    "a chip that works after one that is too slow",
    {
      ...vaapiEncoder,
      candidates: [...tooSlow.candidates, ...vaapiEncoder.candidates],
    },
    VAAPI_WORDS,
  ],
  ["a chip turned off after failing", turnedOff, FAILED_WORDS],
  [
    "a chip turned off after failing, while it is checked again",
    { ...turnedOff, checking: true },
    FAILED_WORDS,
  ],
  [
    "a chip that is too slow, while it is checked again",
    { ...tooSlow, checking: true },
    SLOW_WORDS,
  ],
  [
    "a chip that works, while it is checked again",
    { ...vaapiEncoder, checking: true },
    VAAPI_WORDS,
  ],
  [
    "a first check still running",
    { ...uncheckedEncoder, checking: true },
    CHECKING_WORDS,
  ],
  ["no check running or finished", uncheckedEncoder, "uses the processor"],
])("says beside Automatic what it does with %s", async (_, report, words) => {
  const { window } = await openEncoderTask(report);

  expect(besideChoice(window, "Automatic")).toBe(words);
  expect(besideChoice(window, "Software only")).toBe("uses the processor");
  expect(choice(window, "Automatic").checked).toBe(true);
  // FFmpeg's own line is for logs.
  for (const { detail } of report.candidates)
    expect(window.textContent).not.toContain(detail);
});

it("still says what was found while Software only is saved", async () => {
  const { window } = await openEncoderTask({
    ...vaapiEncoder,
    choice: "software",
    active: null,
    maxCeiling: 1080,
  });

  expect(choice(window, "Software only").checked).toBe(true);
  expect(besideChoice(window, "Automatic")).toBe(VAAPI_WORDS);
});

it("follows a check already running until it ends", async () => {
  const { api, window } = await openEncoderTask({
    ...uncheckedEncoder,
    checking: true,
  });
  expect(besideChoice(window, "Automatic")).toBe(CHECKING_WORDS);
  within(window).getByText("Working… Please wait.");
  expect(button(window, "Test encoder").disabled).toBe(true);

  api.reply(PATH, vaapiEncoder);

  await waitFor(
    () => expect(besideChoice(window, "Automatic")).toBe(VAAPI_WORDS),
    { timeout: 3_000 },
  );
  expect(within(window).queryByText("Working… Please wait.")).toBeNull();
  expect(button(window, "Test encoder").disabled).toBe(false);
});

it("saves the choice and returns home, having said when it applies", async () => {
  const { api, window } = await openEncoderTask(vaapiEncoder);
  api.reply(PATH, { ...vaapiEncoder, choice: "software" }, "PUT");
  within(window).getByText(
    "A changed choice applies from the next program on each channel.",
  );

  fireEvent.click(choice(window, "Software only"));
  fireEvent.click(button(window, "Save"));

  await within(window).findByRole("button", { name: "Choose video encoder" });
  expect(
    api
      .requestsTo(PATH)
      .filter((request) => request.method === "PUT")
      .map((request) => request.body),
  ).toEqual([{ choice: "software" }]);
});

it("keeps the pick and says why when a save fails", async () => {
  const { api, window } = await openEncoderTask(vaapiEncoder);
  api.reply(
    PATH,
    { error: { code: "internal_error", message: "boom" } },
    "PUT",
    500,
  );

  fireEvent.click(choice(window, "Software only"));
  fireEvent.click(button(window, "Save"));

  expect((await within(window).findByRole("alert")).textContent).toMatch(
    /^kraziTV hit a problem/,
  );
  expect(choice(window, "Software only").checked).toBe(true);
});

it("saves nothing on Cancel", async () => {
  const { api, window } = await openEncoderTask(vaapiEncoder);

  fireEvent.click(choice(window, "Software only"));
  fireEvent.click(button(window, "Cancel"));

  expect(button(window, "Choose video encoder")).toBeTruthy();
  expect(
    api.requestsTo(PATH).filter((request) => request.method !== "GET"),
  ).toEqual([]);
});

it("tests again, reports what it found, and leaves an unsaved pick alone", async () => {
  const { api, window } = await openEncoderTask(nothingFound);
  fireEvent.click(choice(window, "Software only"));
  api.hold(TEST_PATH, "POST");

  fireEvent.click(button(window, "Test encoder"));

  await within(window).findByText("Working… Please wait.");
  expect(button(window, "Test encoder").disabled).toBe(true);
  // A test never holds up the rest of the task.
  expect(button(window, "Save").matches(":disabled")).toBe(false);
  expect(button(window, "Cancel").matches(":disabled")).toBe(false);

  api.reply(PATH, vaapiEncoder);
  api.release(TEST_PATH, vaapiEncoder, "POST");

  await within(window).findByText(`Test finished: ${VAAPI_WORDS}.`);
  await waitFor(() =>
    expect(besideChoice(window, "Automatic")).toBe(VAAPI_WORDS),
  );
  expect(choice(window, "Software only").checked).toBe(true);
});

it("says how to free the encoder when a channel is running, then tests", async () => {
  const { api, window } = await openEncoderTask(nothingFound);
  api.reply(
    TEST_PATH,
    { error: { code: "channels_airing", message: "for logs" } },
    "POST",
    409,
  );

  fireEvent.click(button(window, "Test encoder"));

  expect((await within(window).findByRole("alert")).textContent).toBe(
    "A channel is still running. Stop watching every channel, wait a few seconds, then test the encoder again.",
  );

  api.reply(TEST_PATH, nothingFound, "POST");
  fireEvent.click(button(window, "Test encoder"));

  await within(window).findByText(`Test finished: ${NONE_WORDS}.`);
  expect(within(window).queryByRole("alert")).toBeNull();
});

it("cannot save before the setting is read, and says why it could not be", async () => {
  const { api, window } = await openFromShortcut();
  api.reply(
    PATH,
    { error: { code: "internal_error", message: "boom" } },
    "GET",
    500,
  );
  fireEvent.click(button(window, "Choose video encoder"));

  expect((await screen.findByRole("alert")).textContent).toMatch(
    /^kraziTV hit a problem/,
  );
  expect(button(window, "Save").disabled).toBe(true);
  expect(within(window).queryByRole("radio")).toBeNull();
});
