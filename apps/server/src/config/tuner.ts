import { parseIntegerSetting } from "./integer-setting.js";

interface TunerConfig {
  deviceId: string;
  tunerName: string;
  tunerCount: number;
}

// "KZTV" in ASCII hex. Fixed so Plex keeps recognizing the same tuner across
// restarts; a second install on one Plex server overrides it.
const DEFAULT_DEVICE_ID = "4B5A5456";
const DEFAULT_TUNER_NAME = "kraziTV";
const DEFAULT_TUNER_COUNT = 2;
// A generous bound; real HDHomeRun devices advertise single digits.
const MAX_TUNER_COUNT = 64;
// Characters that read the same in JSON and XML without escaping, short
// enough to fit Plex's tuner list.
const TUNER_NAME = /^[A-Za-z0-9 _.()-]{1,40}$/;

/**
 * Resolves the tuner identity Plex sees once at startup. The device ID is
 * uppercased so a case-only change never makes Plex treat it as a new tuner.
 * The tuner name tells two installs on one Plex server apart, such as a
 * development copy beside the real one. The tuner count advertises capacity
 * so Plex limits concurrent channel use.
 */
export function parseTunerConfig(
  env: Readonly<Record<string, string | undefined>>,
): TunerConfig {
  return {
    deviceId: parseDeviceId(env.KRAZITV_DEVICE_ID),
    tunerName: parseTunerName(env.KRAZITV_TUNER_NAME),
    tunerCount: parseIntegerSetting(
      "KRAZITV_TUNER_COUNT",
      env.KRAZITV_TUNER_COUNT,
      DEFAULT_TUNER_COUNT,
      MAX_TUNER_COUNT,
    ),
  };
}

// Accepts exactly 8 hex digits, the HDHomeRun device ID shape.
function parseDeviceId(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    return DEFAULT_DEVICE_ID;
  }
  if (!/^[0-9a-f]{8}$/i.test(trimmed)) {
    throw new Error(
      `KRAZITV_DEVICE_ID must be 8 hexadecimal digits; received "${value}"`,
    );
  }
  return trimmed.toUpperCase();
}

// Trimmed, so stray spaces in .env never show in Plex.
function parseTunerName(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    return DEFAULT_TUNER_NAME;
  }
  if (!TUNER_NAME.test(trimmed)) {
    throw new Error(
      `KRAZITV_TUNER_NAME must be 1 to 40 letters, digits, spaces, or _ . ( ) -; received "${value}"`,
    );
  }
  return trimmed;
}
