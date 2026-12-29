import { expect, it } from "vitest";
import { breakTime, parseBreakTime } from "./break-time.js";

it.each([
  [0, "0:00"],
  [754_000, "12:34"],
  [754_500, "12:34.5"],
  [3_754_000, "1:02:34"],
  // Rounds up into the next minute, never to 11:60.
  [719_960, "12:00"],
])("writes %d ms as %s", (ms, text) => {
  expect(breakTime(ms)).toBe(text);
});

it.each([
  ["12:34", 754_000],
  [" 1:02:34 ", 3_754_000],
  ["12:34.5", 754_500],
  ["12:34.05", 754_050],
  ["90:00", 5_400_000],
  ["754", undefined],
  ["12:60", undefined],
  ["1:75:00", undefined],
  ["twelve", undefined],
  ["-1:00", undefined],
  ["", undefined],
])("reads %j as %s", (text, ms) => {
  expect(parseBreakTime(text)).toBe(ms);
});
