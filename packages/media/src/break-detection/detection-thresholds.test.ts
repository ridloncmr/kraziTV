import { expect, it } from "vitest";

import * as rules from "./detection-thresholds.js";

// Fails on any tuning, as a reminder: raise the version, then update the rest.
it("raises the rules version with every change to a rule's numbers", () => {
  expect(rules).toMatchInlineSnapshot(`
    {
      "BLACK_LEVEL": 0.05,
      "BLACK_PICTURE_SHARE": 0.98,
      "BREAK_RULES_VERSION": 7,
      "CROWDED_MS": 60000,
      "DEEPEST_SILENCES": 10,
      "DEEP_SILENCE_DB": -60,
      "ENOUGH_BLACK_SILENCES": 2,
      "EVEN_GAP_TOLERANCE_MS": 2100,
      "LONG_BLACK_MS": 500,
      "LONG_FILE_MS": 1800000,
      "MIN_ALIKE_GAPS": 3,
      "MIN_ALIKE_TIME_SHARE": 0.3333333333333333,
      "MIN_BLACK_MS": 100,
      "MIN_DEEP_SILENCE_MS": 100,
      "MIN_EVEN_MARKS": 3,
      "MIN_KEYFRAME_BLACK_MS": 500,
      "MIN_SILENCE_MS": 300,
      "MOVIE_IGNORED_EDGE_MS": 900000,
      "NEAR_MS": 3000,
      "PICTURE_MARGIN_MS": 1500,
      "SHOW_IGNORED_EDGE_MS": 180000,
      "SILENCE_DB": -45,
      "VERDICTS": {
        "blackAlone": {
          "movie": "possible",
          "show": "possible",
        },
        "chapterAlone": {
          "movie": "trusted",
          "show": "trusted",
        },
        "chapterWithBlackOrSilence": {
          "movie": "trusted",
          "show": "trusted",
        },
        "longBlackWithSilence": {
          "movie": "trusted",
          "show": "trusted",
        },
        "shortBlackWithSilence": {
          "movie": "possible",
          "show": "possible",
        },
        "silenceAlone": {
          "movie": "dropped",
          "show": "dropped",
        },
      },
    }
  `);
});
