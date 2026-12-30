import { ADS_PER_HOUR_MS, type BreakSettings } from "@krazitv/krazi-brain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { ChannelRepository } from "../channels/repository/channel-repository.js";
import { sendChannelNotFound, sendInvalidRequest } from "../http/api-error.js";
import { idParams } from "../http/request-schemas.js";
import { configurationChange } from "../schedules/channel-input-change.js";
import type { ScheduleService } from "../schedules/schedule-service.js";
import type { BreakSettingsRepository } from "./break-settings-repository.js";

const adAmount = z.enum(["light", "normal", "heavy"]);

const settingsFields = z.strictObject({
  clockAlignment: z.enum(["every_couple_of_hours", "every_show", "never"]),
  commercialsAir: z.enum(["during_and_between_shows", "between_shows_only"]),
  // Kept whatever the clock is on, so it is back when the clock is on `never`.
  adsInShows: adAmount,
  adsInMovies: adAmount,
  movieBreaks: z.enum(["throughout", "before_and_after_only"]),
  longestBreakMinutes: z.number().int().min(1).max(10),
}) satisfies z.ZodType<BreakSettings>;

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
    return result.kind === "channel_not_found"
      ? sendChannelNotFound(reply, id)
      : toApiBreakSettings(result.settings);
  });
}

// Gives what each amount means with the settings, so the screen holds no copy.
function toApiBreakSettings(settings: BreakSettings) {
  return { settings, adsPerHourMs: ADS_PER_HOUR_MS };
}
