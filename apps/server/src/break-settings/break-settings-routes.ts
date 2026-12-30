import { ADS_PER_HOUR_MS } from "@krazitv/krazi-brain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { ChannelRepository } from "../channels/repository/channel-repository.js";
import { sendChannelNotFound, sendInvalidRequest } from "../http/api-error.js";
import { idParams } from "../http/request-schemas.js";
import { configurationChange } from "../schedules/channel-input-change.js";
import type { ScheduleService } from "../schedules/schedule-service.js";
import type { BreakSettingsRepository } from "./break-settings-repository.js";
import type { ChannelBreakSettings } from "./contracts.js";

const adAmount = z.enum(["light", "normal", "heavy"]);

const settingsFields = z.strictObject({
  clockAlignment: z.enum(["every_couple_of_hours", "every_show", "never"]),
  commercialsAir: z.enum(["during_and_between_shows", "between_shows_only"]),
  // Kept whatever the clock is on, so it is back when the clock is on `never`.
  adsInShows: adAmount,
  adsInMovies: adAmount,
  movieBreaks: z.enum(["throughout", "before_and_after_only"]),
  longestBreakMinutes: z.number().int().min(1).max(10),
  // Only their shape: which minutes make a window depends on both, and a
  // change may name one, so the write decides with the other as saved.
  infomercialStartMinute: z.number(),
  infomercialEndMinute: z.number(),
  hideInfomercialTitles: z.boolean(),
}) satisfies z.ZodType<ChannelBreakSettings>;

const WINDOW_FIELDS = [
  "infomercialStartMinute",
  "infomercialEndMinute",
] as const;

const changesBody = settingsFields
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, {
    message: "name at least one setting to change",
  });

/**
 * Registers the routes that read a channel's break settings and change some of
 * them. Validation and status mapping live only here.
 */
export function registerBreakSettingsRoutes(
  server: FastifyInstance,
  breakSettings: BreakSettingsRepository,
  channels: ChannelRepository,
  schedules: ScheduleService,
): void {
  server.get("/channels/:id/break-settings", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    if ((await channels.findById(id)) === undefined) {
      return sendChannelNotFound(reply, id);
    }
    return toApiBreakSettings(await breakSettings.read(id));
  });

  // Takes effect after the airing program, which keeps the breaks it has.
  // Hiding titles changes only how the guide reads, so it regenerates nothing.
  server.patch("/channels/:id/break-settings", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = changesBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const result = await schedules.applyInputChange(
      request.log,
      "break_settings_changed",
      configurationChange(id, "saved", (trx, now) =>
        breakSettings.change(trx, id, body.data, now),
      ),
    );
    switch (result.kind) {
      case "channel_not_found":
        return sendChannelNotFound(reply, id);
      case "invalid_window":
        return sendInvalidRequest(
          reply,
          windowError(body.data, result.message),
        );
      default:
        return toApiBreakSettings(result.settings);
    }
  });
}

// Gives what each amount means with the settings, so the screen holds no copy.
function toApiBreakSettings(settings: ChannelBreakSettings) {
  return { settings, adsPerHourMs: ADS_PER_HOUR_MS };
}

// Blames the ends the change named, because the saved ones made a window.
function windowError(changes: Partial<ChannelBreakSettings>, message: string) {
  return new z.ZodError(
    WINDOW_FIELDS.filter((field) => changes[field] !== undefined).map(
      (field) => ({ code: "custom", path: [field], message, input: undefined }),
    ),
  );
}
