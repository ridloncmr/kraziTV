import { describe, expect, it } from "vitest";

import { fitLine } from "./fit-line.js";

const ROOM = { maxWidth: 1_728, fontSize: 88, smallestFontSize: 40 };

describe("fitLine", () => {
  it("leaves a line that has the room at its full size", () => {
    expect(fitLine("We'll be right back", ROOM)).toEqual({
      text: "We'll be right back",
      fontSize: 88,
    });
  });

  it("shrinks a longer line only as far as it must", () => {
    expect(fitLine("a".repeat(40), ROOM)).toEqual({
      text: "a".repeat(40),
      fontSize: 60,
    });
  });

  it("cuts a line still too long at the smallest size, with an ellipsis", () => {
    const { text, fontSize } = fitLine("word ".repeat(40), ROOM);

    expect(fontSize).toBe(40);
    expect(text).toMatch(/^(word ){8,}(w|wo|wor|word)?…$/);
  });

  it("leaves no space before the ellipsis", () => {
    const { text } = fitLine("word ".repeat(40), { ...ROOM, maxWidth: 230 });

    expect(text).toBe("word…");
  });

  it("gives wide letters more room than narrow ones", () => {
    const sizeOf = (text: string) => fitLine(text, ROOM).fontSize;

    expect(sizeOf("W".repeat(30))).toBeLessThan(sizeOf("E".repeat(30)));
    expect(sizeOf("E".repeat(30))).toBeLessThan(sizeOf("e".repeat(30)));
    expect(sizeOf("界".repeat(30))).toBe(sizeOf("W".repeat(30)));
    expect(sizeOf("한".repeat(30))).toBe(sizeOf("W".repeat(30)));
  });

  it.each([
    ["per mille signs", "‰", 1.44],
    ["per ten thousand signs", "‱", 1.89],
    ["capital Cyrillic letters", "Щ", 1.33],
    ["Arabic letters", "ض", 1.42],
    ["emoji", "😴", 1.6],
    ["Tamil letters", "ஔ", 2.4],
    ["three-em dashes", "⸻", 2.84],
    ["whole Arabic phrases", "﷽", 7.88],
    ["cuneiform signs", "𒐫", 4.64],
  ])("keeps a line of %s inside its room", (_label, character, widest) => {
    const { text, fontSize } = fitLine(character.repeat(60), ROOM);
    const drawn = [...text].filter((letter) => letter === character).length;

    expect(drawn).toBeGreaterThan(0);
    // The widest each is in any of the fonts the widths come from.
    expect(drawn * widest * fontSize).toBeLessThanOrEqual(ROOM.maxWidth);
  });

  it("takes an accented letter as its plain one, however it was typed", () => {
    const plain = fitLine("e".repeat(40), ROOM);

    expect(fitLine("é".repeat(40), ROOM).fontSize).toBe(plain.fontSize);
    expect(fitLine("e\u0301".repeat(40), ROOM)).toEqual({
      text: "é".repeat(40),
      fontSize: plain.fontSize,
    });
  });

  it("never cuts an emoji in two", () => {
    const family = "👨‍👩‍👧";
    const { text } = fitLine(family.repeat(40), ROOM);

    expect(text.length).toBeGreaterThan(family.length);
    expect(text.replaceAll(family, "")).toBe("…");
  });

  it.each([
    ["a line break", "one\r\ntwo", "one two"],
    ["a tab and spaces around it", " one \t two ", "one two"],
    ["a control character", "one\u0000\u001btwo", "one two"],
    ["a paragraph separator", "one\u2029two", "one two"],
    ["nothing but spaces", " \n ", ""],
    ["nothing", "", ""],
  ])("makes one plain line of %s", (_label, words, text) => {
    expect(fitLine(words, ROOM)).toEqual({ text, fontSize: 88 });
  });
});
