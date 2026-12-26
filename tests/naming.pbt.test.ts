import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { RESERVED_IDS, toId } from "../src/core/naming.js";

describe("toId", () => {
  it("INV-4: gives an id that LikeC4 reads, with no account id in it", () => {
    const word = fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 6 }),
      fc.constantFrom("view", "1", "123456789012", "1234", "56789012", "_", "-", "API"),
    );
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 5 }), (words) => {
        const text = words.join("");
        fc.pre(/[A-Za-z]/.test(text));
        const id = toId(text);
        expect(id).toMatch(/^[A-Za-z_][A-Za-z0-9]*$/);
        expect(id).not.toMatch(/[0-9]{12}/);
        expect(RESERVED_IDS.has(id)).toBe(false);
      }),
    );
  });
});
