import { describe, expect, it } from "vitest";

import { contentKey } from "./content-key.js";

const NOTHING = {
  extra: null,
  series_tmdb_id: null,
  series_name: null,
  season_number: null,
  episode_number: null,
  last_episode_number: null,
  corrected_series_name: null,
  corrected_season_number: null,
  corrected_episode_number: null,
  movie_tmdb_id: null,
};
const EPISODE = {
  ...NOTHING,
  extra: 0,
  series_tmdb_id: 1437,
  series_name: "Firefly",
  season_number: 1,
  episode_number: 5,
  last_episode_number: 5,
};
const MOVIE = { ...NOTHING, extra: 0, movie_tmdb_id: 348 };

describe("contentKey", () => {
  it.each([
    [
      "an episode and one stored before last episodes were",
      EPISODE,
      { ...EPISODE, last_episode_number: null },
    ],
    [
      "an episode whose names expired",
      EPISODE,
      { ...EPISODE, series_name: null },
    ],
    [
      "an episode and one corrected to its number",
      EPISODE,
      {
        ...EPISODE,
        episode_number: 9,
        last_episode_number: 10,
        corrected_episode_number: 5,
      },
    ],
    [
      "a file of two episodes and the last of them",
      { ...EPISODE, episode_number: 4 },
      EPISODE,
    ],
    [
      "one series the owner named twice",
      { ...EPISODE, corrected_series_name: "Home  Videos" },
      {
        ...EPISODE,
        series_tmdb_id: null,
        corrected_series_name: "home videos ",
      },
    ],
  ])("is the same for %s", (_, one, other) => {
    expect(contentKey(one)).not.toBeNull();
    expect(contentKey(one)).toBe(contentKey(other));
  });

  it.each([
    [
      "two episodes",
      EPISODE,
      { ...EPISODE, episode_number: 6, last_episode_number: 6 },
    ],
    ["two seasons", EPISODE, { ...EPISODE, season_number: 2 }],
    [
      "a file of two episodes and the first of them",
      { ...EPISODE, last_episode_number: 6 },
      EPISODE,
    ],
    [
      "an episode the owner moved to another series",
      { ...EPISODE, corrected_series_name: "Serenity" },
      EPISODE,
    ],
    ["two movies", MOVIE, { ...MOVIE, movie_tmdb_id: 349 }],
  ])("differs for %s", (_, one, other) => {
    expect(contentKey(one)).not.toBe(contentKey(other));
  });

  it.each([
    ["a file with no facts", NOTHING],
    ["an extra", { ...EPISODE, extra: 1 }],
    ["an episode without a season", { ...EPISODE, season_number: null }],
  ])("is unknown for %s", (_, row) => {
    expect(contentKey(row)).toBeNull();
  });
});
