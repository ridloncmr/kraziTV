import { sessionBacklogMs } from "../ffmpeg/packaging/arguments/ffmpeg-arguments.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type {
  CurrentEncoder,
  HardwareEncoder,
} from "../video-encoder/contracts.js";
import type { BroadcastProfile, Decision, VideoEncoding } from "./contracts.js";

// Each encoder's number for the quality choices on the Broadcast tab. x264's
// middle one is its own default. VAAPI's come closest to x264's similarity
// score at each step across several scenes on an AMD chip; NVENC's are
// untested starting points (broadcast profiles spec 0004).
const CRF = { better: 20, normal: 23, smaller: 26 } as const;
const VAAPI_QP = { better: 18, normal: 21, smaller: 24 } as const;
const NVENC_CQ = { better: 20, normal: 23, smaller: 26 } as const;

// Each encoder's preset for the effort choices. VAAPI has none, because its
// compression levels mean different things to different drivers.
const X264_PRESET = {
  low: "veryfast",
  medium: "medium",
  high: "slow",
  highest: "slower",
} as const;
const NVENC_PRESET = {
  low: "p2",
  medium: "p4",
  high: "p6",
  highest: "p7",
} as const;

/**
 * Picks the encoder and its settings. Only a program uses the graphics chip:
 * a card always encodes in software, so the one that covers a failure never
 * depends on what failed.
 */
export function planVideo(
  item: SignalPlayoutItem,
  profile: BroadcastProfile,
  encoder: CurrentEncoder,
  startsSession: boolean,
): Decision<VideoEncoding> {
  if (item.kind === "off_air") {
    return softwareVideo(item, profile, startsSession);
  }
  if (encoder.hardware !== null) {
    const video = hardwareVideo(encoder.hardware, profile);
    return {
      value: video.value,
      reasons: [
        { rule: "encoder", name: encoder.hardware.name, because: "hardware" },
        ...video.reasons,
      ],
    };
  }
  const video = softwareVideo(item, profile, startsSession);
  return {
    value: video.value,
    reasons: [
      { rule: "encoder", name: "libx264", because: encoder.because },
      ...video.reasons,
    ],
  };
}

/**
 * Expresses a profile's quality and effort in a hardware encoder's settings.
 * Also what the encoder check measures, so its speed is that of a program.
 */
export function hardwareVideo(
  encoder: HardwareEncoder,
  { quality, effort }: Pick<BroadcastProfile, "quality" | "effort">,
): Decision<VideoEncoding> {
  if (encoder.name === "h264_vaapi") {
    const qp = VAAPI_QP[quality];
    return {
      value: { encoder: "h264_vaapi", device: encoder.device, qp },
      reasons: [{ rule: "quality", qp }],
    };
  }
  const cq = NVENC_CQ[quality];
  const preset = NVENC_PRESET[effort];
  return {
    value: { encoder: "h264_nvenc", preset, cq },
    reasons: [
      { rule: "quality", cq },
      { rule: "effort", preset },
    ],
  };
}

/** Expresses a profile's quality and effort in x264's settings. */
function softwareVideo(
  item: SignalPlayoutItem,
  { quality, effort }: BroadcastProfile,
  startsSession: boolean,
): Decision<VideoEncoding> {
  const crf = CRF[quality];
  const speed = x264Preset(item, effort, startsSession);
  return {
    value: { encoder: "libx264", preset: speed.value, crf },
    reasons: [{ rule: "quality", crf }, ...speed.reasons],
  };
}

/**
 * Picks the x264 preset. A session's first process that bursts the join
 * backlog takes the fastest, because a viewer's tune waits on it (ADR 0018).
 */
function x264Preset(
  item: SignalPlayoutItem,
  effort: BroadcastProfile["effort"],
  startsSession: boolean,
): Decision<string> {
  if (startsSession && sessionBacklogMs(item) > 0) {
    return {
      value: "veryfast",
      reasons: [{ rule: "startup", preset: "veryfast" }],
    };
  }
  const preset = X264_PRESET[effort];
  return { value: preset, reasons: [{ rule: "effort", preset }] };
}
