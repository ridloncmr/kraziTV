// Broadcast profile fixtures for tests; production code must never import this module.
import type { BroadcastProfile } from "@krazitv/signal";

/** Differs from the defaults in every field, so a dropped or stale field shows. */
export const savedProfileFixture = {
  sizeMode: "fixed",
  ceiling: 480,
  quality: "better",
  effort: "highest",
  deinterlace: "never",
  narrowAspect: "pillarbox",
  sound: "surround",
} as const satisfies BroadcastProfile;
