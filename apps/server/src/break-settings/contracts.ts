import {
  DEFAULT_BREAK_SETTINGS,
  type BreakSettings,
} from "@krazitv/krazi-brain";

/**
 * Everything a channel's break settings store: kraziBrain's own, when its
 * infomercial window runs, and how the guide lists what that window airs
 * (breaks and branding spec 0005).
 */
export interface ChannelBreakSettings extends BreakSettings {
  /** **From**, in minutes after local midnight in the programming timezone. */
  infomercialStartMinute: number;
  /** **To**, never equal to **From**; an earlier one crosses midnight. */
  infomercialEndMinute: number;
  /** Lists infomercials as paid programming. It decides nothing that airs. */
  hideInfomercialTitles: boolean;
}

/** What a channel has until its owner chooses: infomercials from 2 AM to 5 AM, by title. */
export const DEFAULT_CHANNEL_BREAK_SETTINGS: ChannelBreakSettings = {
  ...DEFAULT_BREAK_SETTINGS,
  infomercialStartMinute: 2 * 60,
  infomercialEndMinute: 5 * 60,
  hideInfomercialTitles: false,
};
