// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BroadcastProfile } from "../../http/contracts/channels.js";
import type { VideoEncoderReport } from "../../http/contracts/video-encoder.js";
import {
  adminFixtures,
  defaultBroadcastProfile,
  favoritesAssignment,
  uncheckedEncoder,
  vaapiEncoder,
} from "../../testing/admin-fixtures.js";
import { BrowserApi } from "../../testing/browser-api.js";
import { openChannelTab } from "../../testing/channel-tabs.js";
import { ChannelWindows } from "../../testing/channel-windows.js";
import { chooseOption, chosenOption } from "../../testing/choose-option.js";
import { clickWhenEnabled } from "../../testing/click-when-enabled.js";

const ENCODER = "/settings/video-encoder";
const PROFILE = "/channels/one/broadcast-profile";
const RESTART = "/channels/one/broadcast-restart";
const DISCONNECTS =
  "Viewers watching now are disconnected and must tune in again.";
const HIGHEST_WARNING =
  "Highest needs a very fast processor for 1080p. If playback stutters, choose Medium.";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const select = (label: string) =>
  screen.getByLabelText<HTMLSelectElement>(label);
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
// The help text a control is described by, as a screen reader would read it.
const described = (label: string) =>
  document.getElementById(select(label).getAttribute("aria-describedby") ?? "")
    ?.textContent;

// Opens the tab over a server that stores each profile it is sent.
async function openBroadcast(
  profile: BroadcastProfile = defaultBroadcastProfile,
  channel = adminFixtures.channels[0],
  encoder: VideoEncoderReport = uncheckedEncoder,
) {
  const api = new BrowserApi();
  api.reply(ENCODER, encoder);
  api.reply("/channels/one/programming-assignments", [
    favoritesAssignment("chronological"),
  ]);
  api.reply("/media-collections", adminFixtures.collections);
  api.reply(PROFILE, profile);
  api.handle(
    PROFILE,
    (request) => {
      api.reply(PROFILE, request.body);
      return api.response(request.body);
    },
    "PUT",
  );
  vi.stubGlobal("fetch", api.fetch);
  const view = await openChannelTab(api, "Broadcast", channel);
  await screen.findByLabelText("Picture size");
  const saves = () =>
    api
      .requestsTo(PROFILE)
      .filter((request) => request.method === "PUT")
      .map((request) => request.body);
  return { api, view, saves };
}

// A restart the server could not finish, as its route answers it.
const stopFailure = {
  error: {
    code: "channel_runtime_cleanup_failed",
    message: "The channel's broadcast did not finish stopping",
    channelId: "one",
    operation: "restart",
    retryable: true,
  },
};

// Asks for a restart whose stop does not finish, leaving the dialog open on it.
// My Channels hears of the failure in an effect after the dialog shows it, so
// both are awaited.
async function failRestart(api: BrowserApi) {
  api.reply(RESTART, stopFailure, "POST", 503);
  fireEvent.click(button("Restart channel now…"));
  fireEvent.click(button("Restart"));
  await screen.findByText(/^The channel could not be stopped.*Choose Restart/);
  await screen.findByText(/^Channel not restarted/);
}

it("shows a channel's defaults in the owner's words", async () => {
  await openBroadcast();

  expect(
    [
      "Picture size",
      "Size",
      "Picture quality",
      "Effort",
      "Interlacing",
      "4:3 shows",
      "Sound",
    ].map((label) => chosenOption(select(label))),
  ).toEqual([
    "Match each show, up to",
    "1080p",
    "Normal",
    "Medium",
    "Fix combing when found",
    "Keep their shape",
    "Stereo",
  ]);
  screen.getByText("Changes take effect the next time the channel starts.");
  expect(button("Apply").disabled).toBe(true);
});

it.each([
  ["Picture size", ["Match each show, up to", "Always"]],
  ["Size", ["1080p", "720p", "480p"]],
  [
    "Picture quality",
    [
      "Normal",
      "Sharper, uses more bandwidth",
      "Lighter, smaller and a little softer",
    ],
  ],
  [
    "Effort",
    [
      "Medium",
      "Low, easiest on your computer",
      "High",
      "Highest, needs a very fast processor",
    ],
  ],
  ["Interlacing", ["Fix combing when found", "Leave as is", "Always fix"]],
  ["4:3 shows", ["Keep their shape", "Fit a widescreen picture"]],
  [
    "Sound",
    ["Stereo", "Surround (5.1), experimental, for Plex and a receiver"],
  ],
])(
  "lists the choices of %s in order, default first",
  async (label, choices) => {
    await openBroadcast();

    expect([...select(label).options].map((option) => option.text)).toEqual(
      choices,
    );
  },
);

it("explains Effort, Interlacing, 4:3 shows, and Sound under each control", async () => {
  await openBroadcast();

  expect(described("Effort")).toBe(
    "Low uses about a third of the processor time of Medium at 1080p. The first program after a channel starts uses Low when it is joined in progress, because a viewer is waiting for it.",
  );
  expect(described("Interlacing")).toBe(
    "Interlaced video from DVDs and old broadcasts shows comb-like stripes on movement. kraziTV fixes it when it knows a file needs it. Always fix treats every file, which softens video that has no stripes.",
  );
  expect(described("4:3 shows")).toBe(
    "Keep their shape airs a 4:3 picture and lets the player add its own side bars. Fit a widescreen picture draws the bars in.",
  );
  expect(described("Sound")).toBe(
    "Surround sends 5.1 sound to Plex. Files with stereo sound play through the front speakers. In the browser, TV plays surround channels folded down to stereo. This is experimental: if a player has no sound, choose Stereo.",
  );

  chooseOption(select("Picture size"), "Always");
  expect(described("4:3 shows")).toBe(
    "Always draws side bars beside 4:3 shows.",
  );
});

it("shows for a channel whose lineup is empty", async () => {
  const api = new BrowserApi();
  api.reply("/channels/one/programming-assignments", []);
  api.reply(PROFILE, defaultBroadcastProfile);
  vi.stubGlobal("fetch", api.fetch);
  await openChannelTab(api, "General");
  // The empty lineup moves the sheet to Lineup once it reads, before or after
  // the click above, so go there and wait for it before leaving.
  fireEvent.click(screen.getByRole("tab", { name: "Lineup" }));
  await screen.findByText(/^No shows yet/);

  fireEvent.click(screen.getByRole("tab", { name: "Broadcast" }));

  await screen.findByLabelText("Picture size");
});

it.each<[string, string, Partial<BroadcastProfile>]>([
  ["Picture size", "Always", { sizeMode: "fixed" }],
  ["Size", "720p", { ceiling: 720 }],
  ["Picture quality", "Sharper, uses more bandwidth", { quality: "better" }],
  [
    "Picture quality",
    "Lighter, smaller and a little softer",
    { quality: "smaller" },
  ],
  ["Effort", "Low, easiest on your computer", { effort: "low" }],
  ["Effort", "High", { effort: "high" }],
  ["Effort", "Highest, needs a very fast processor", { effort: "highest" }],
  ["Interlacing", "Leave as is", { deinterlace: "never" }],
  ["Interlacing", "Always fix", { deinterlace: "always" }],
  ["4:3 shows", "Fit a widescreen picture", { narrowAspect: "pillarbox" }],
  [
    "Sound",
    "Surround (5.1), experimental, for Plex and a receiver",
    { sound: "surround" },
  ],
])("saves %s as %s with Apply", async (label, choice, change) => {
  const { saves } = await openBroadcast();

  chooseOption(select(label), choice);
  fireEvent.click(button("Apply"));

  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()).toEqual([{ ...defaultBroadcastProfile, ...change }]);
  // Apply leaves the tab open on what it saved, with nothing left to save.
  await waitFor(() => expect(button("OK").disabled).toBe(false));
  expect(button("Apply").disabled).toBe(true);
  expect(chosenOption(select(label))).toBe(choice);
});

it("keeps a surround channel's sound when another setting is saved", async () => {
  const surround = { ...defaultBroadcastProfile, sound: "surround" } as const;
  const { saves } = await openBroadcast(surround);
  expect(chosenOption(select("Sound"))).toMatch(/^Surround/);

  chooseOption(select("Size"), "720p");
  fireEvent.click(button("Apply"));

  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()).toEqual([{ ...surround, ceiling: 720 }]);
});

it("saves with OK and closes the window", async () => {
  const { saves } = await openBroadcast();
  chooseOption(select("Size"), "480p");

  fireEvent.click(button("OK"));

  await waitFor(() =>
    expect(screen.queryByRole("region", { name: /Properties$/ })).toBeNull(),
  );
  expect(saves()).toEqual([{ ...defaultBroadcastProfile, ceiling: 480 }]);
});

it("keeps the edits and says why when a save fails", async () => {
  const { api } = await openBroadcast();
  api.reply(
    PROFILE,
    { error: { code: "internal_error", message: "boom" } },
    "PUT",
    500,
  );
  chooseOption(select("Size"), "480p");

  fireEvent.click(button("Apply"));

  await screen.findByText(/hit a problem it could not recover from/);
  expect(chosenOption(select("Size"))).toBe("480p");
  expect(button("Apply").disabled).toBe(false);
});

it("warns only while Highest is chosen, and never blocks saving it", async () => {
  await openBroadcast();
  for (const effort of ["Low, easiest on your computer", "High", "Medium"]) {
    chooseOption(select("Effort"), effort);
    expect(screen.queryByText(HIGHEST_WARNING)).toBeNull();
  }

  chooseOption(select("Effort"), "Highest, needs a very fast processor");

  screen.getByText(HIGHEST_WARNING);
  expect(button("Apply").disabled).toBe(false);
  chooseOption(select("Effort"), "Medium");
  expect(screen.queryByText(HIGHEST_WARNING)).toBeNull();
});

it("disables 4:3 shows under Always, and keeps its choice for Match each show", async () => {
  await openBroadcast({
    ...defaultBroadcastProfile,
    narrowAspect: "pillarbox",
  });
  expect(select("4:3 shows").disabled).toBe(false);

  chooseOption(select("Picture size"), "Always");
  expect(select("4:3 shows").disabled).toBe(true);
  screen.getByText(/when a player misbehaves/);

  chooseOption(select("Picture size"), "Match each show, up to");
  expect(select("4:3 shows").disabled).toBe(false);
  expect(chosenOption(select("4:3 shows"))).toBe("Fit a widescreen picture");
});

it("describes both picture size fields by the help text they share", async () => {
  await openBroadcast();

  for (const [mode, words] of [
    ["Match each show, up to", /^Each show airs at its own size/],
    ["Always", /^Every show is fitted to one widescreen picture/],
  ] as const) {
    chooseOption(select("Picture size"), mode);
    expect(described("Picture size")).toMatch(words);
    expect(described("Size")).toMatch(words);
  }
});

it("asks before Cancel discards an edit, and saves nothing", async () => {
  const { saves } = await openBroadcast();
  chooseOption(select("Size"), "720p");

  fireEvent.click(button("Cancel"));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Unsaved changes" })).getByRole(
      "button",
      { name: "Keep editing" },
    ),
  );
  expect(chosenOption(select("Size"))).toBe("720p");

  fireEvent.click(button("Cancel"));
  fireEvent.click(button("Discard changes"));
  expect(screen.queryByRole("region", { name: /Properties$/ })).toBeNull();
  expect(saves()).toEqual([]);
});

it("restarts only with saved settings, after saying viewers are disconnected", async () => {
  const { api } = await openBroadcast();
  api.reply(RESTART, undefined, "POST", 204);
  chooseOption(select("Size"), "720p");
  expect(button("Restart channel now…").disabled).toBe(true);
  screen.getByText("Apply your changes before restarting.");
  fireEvent.click(button("Apply"));

  await clickWhenEnabled(button("Restart channel now…"));
  const dialog = screen.getByRole("dialog", { name: "Restart channel" });
  within(dialog).getByText(DISCONNECTS);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(api.requestsTo(RESTART)).toEqual([]);

  fireEvent.click(button("Restart channel now…"));
  fireEvent.click(button("Restart"));

  await screen.findByText(
    "The channel starts with your saved settings the next time someone tunes in.",
  );
  expect(api.requestsTo(RESTART)).toHaveLength(1);
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers no restart for a disabled channel, which is not on the air", async () => {
  await openBroadcast(defaultBroadcastProfile, {
    ...adminFixtures.channels[0],
    enabled: false,
  });

  expect(button("Restart channel now…").disabled).toBe(true);
  screen.getByText("This channel is disabled, so it is not on the air.");
});

it("settles a failed restart by trying again in the dialog", async () => {
  const { api } = await openBroadcast();
  await failRestart(api);

  // The server's message is for logs.
  expect(screen.queryByText(/did not finish stopping/)).toBeNull();
  screen.getByText("Channel not restarted. Its broadcast settings are saved.");

  api.reply(RESTART, undefined, "POST", 204);
  fireEvent.click(button("Restart"));

  await screen.findByText(/^The channel starts with your saved settings/);
  expect(screen.queryByText(/^Channel not restarted/)).toBeNull();
});

it("keeps a failed restart on My Channels after the window closes, without blocking Disable", async () => {
  const { api, view } = await openBroadcast();
  await failRestart(api);
  view.unmount();

  render(createElement(ChannelWindows));
  screen.getByText("Channel not restarted. Its broadcast settings are saved.");
  fireEvent.click(await screen.findByRole("button", { name: "Northwoods TV" }));
  expect(button("Disable").disabled).toBe(false);

  // A retry that fails again keeps the notice; one that succeeds clears it.
  fireEvent.click(button("Retry stopping the broadcast"));
  await waitFor(() => expect(api.requestsTo(RESTART)).toHaveLength(2));
  api.reply(RESTART, undefined, "POST", 204);
  await clickWhenEnabled(button("Retry stopping the broadcast"));

  await waitFor(() =>
    expect(screen.queryByText(/^Channel not restarted/)).toBeNull(),
  );
  expect(api.requestsTo(RESTART)).toHaveLength(3);
});

it("clears a failed restart once disabling the channel stops it", async () => {
  const { api } = await openBroadcast();
  await failRestart(api);
  fireEvent.click(button("Close Restart channel"));
  api.reply(
    "/channels/one",
    { ...adminFixtures.channels[0], enabled: false },
    "PATCH",
  );

  fireEvent.click(button("Disable"));

  await waitFor(() =>
    expect(screen.queryByText(/^Channel not restarted/)).toBeNull(),
  );
});

it("lets a channel with a failed restart be deleted, which clears the failure", async () => {
  const { api } = await openBroadcast();
  await failRestart(api);
  fireEvent.click(button("Close Restart channel"));
  expect(button("Delete…").disabled).toBe(false);
  fireEvent.click(button("Delete…"));
  // Opening the confirmation deletes nothing, so the failure still stands.
  screen.getByText(/^Channel not restarted/);
  api.reply("/channels", []);
  api.reply("/channels/one", undefined, "DELETE", 204);

  fireEvent.click(button("Delete channel permanently"));

  await waitFor(() =>
    expect(screen.queryByText(/^Channel not restarted/)).toBeNull(),
  );
  expect(
    api.requestsTo("/channels/one").filter(({ method }) => method === "DELETE"),
  ).toHaveLength(1);
});

const sizes = () =>
  [...select("Size").options].map((option) => option.textContent);

/** Opens the tab on a channel saved at `ceiling`, over what the encoder can do. */
function openAtSize(
  ceiling: BroadcastProfile["ceiling"],
  encoder: VideoEncoderReport,
) {
  return openBroadcast(
    { ...defaultBroadcastProfile, ceiling },
    adminFixtures.channels[0],
    encoder,
  );
}

it.each<[VideoEncoderReport["maxCeiling"], string[]]>([
  [1080, ["1080p", "720p", "480p"]],
  [1440, ["1440p", "1080p", "720p", "480p"]],
  [2160, ["4K", "1440p", "1080p", "720p", "480p"]],
])(
  "offers the sizes an encoder that keeps up with %i can air",
  async (maxCeiling, offered) => {
    await openAtSize(1080, { ...vaapiEncoder, maxCeiling });

    await waitFor(() => expect(sizes()).toEqual(offered));
    expect(chosenOption(select("Size"))).toBe("1080p");
    expect(screen.queryByText(/not available now/)).toBeNull();
  },
);

it("saves a larger size the encoder keeps up with", async () => {
  const { saves } = await openAtSize(1080, vaapiEncoder);
  await waitFor(() => expect(sizes()).toContain("1440p"));

  chooseOption(select("Size"), "1440p");
  fireEvent.click(button("Apply"));

  await waitFor(() =>
    expect(saves()).toEqual([{ ...defaultBroadcastProfile, ceiling: 1440 }]),
  );
});

it("keeps a saved size that is not available now, and says what airs instead", async () => {
  const { saves } = await openAtSize(2160, vaapiEncoder);

  await screen.findByText("4K: not available now, airing at 1080p.");
  expect(sizes()).toEqual(["4K", "1440p", "1080p", "720p", "480p"]);
  expect(chosenOption(select("Size"))).toBe("4K");

  // Until another size is saved, the owner can still go back to it.
  chooseOption(select("Size"), "1440p");
  expect(screen.queryByText(/not available now/)).toBeNull();
  expect(sizes()).toContain("4K");
  fireEvent.click(button("Apply"));
  await waitFor(() => expect(saves()).toHaveLength(1));
  await waitFor(() => expect(sizes()).not.toContain("4K"));
});

it("shows a saved larger size without calling it unavailable while the encoder is unknown", async () => {
  const { api } = await openAtSize(1080, vaapiEncoder);
  cleanup();
  api.reply(PROFILE, { ...defaultBroadcastProfile, ceiling: 1440 });
  api.hold(ENCODER);
  await openChannelTab(api, "Broadcast");

  expect(chosenOption(await screen.findByLabelText("Size"))).toBe("1440p");
  expect(screen.queryByText(/not available now/)).toBeNull();

  api.release(ENCODER, uncheckedEncoder);
  await screen.findByText("1440p: not available now, airing at 1080p.");
});

const CHIP_ENCODES =
  /^The graphics chip is encoding, so Effort only applies when the processor takes over\. Low uses about a third/;

it("says Effort waits for the processor while the VAAPI chip is encoding", async () => {
  await openAtSize(1080, vaapiEncoder);

  await screen.findByText(CHIP_ENCODES);
});

it.each<[string, VideoEncoderReport]>([
  [
    "NVENC, which has efforts of its own",
    { ...vaapiEncoder, active: "h264_nvenc" },
  ],
  [
    "Software only on a computer with a chip",
    { ...vaapiEncoder, choice: "software", active: null, maxCeiling: 1080 },
  ],
])(
  "says nothing of the graphics chip under Effort with %s",
  async (_, encoder) => {
    // Saved at 4K, so its notice shows when the encoder has been read.
    await openAtSize(2160, encoder);
    await screen.findByText(/^4K: not available now/);

    expect(screen.queryByText(CHIP_ENCODES)).toBeNull();
    screen.getByText(/^Low uses about a third/);
  },
);
