import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { compare } from "../src/core/compare.js";

describe("compare", () => {
  it("orders strings as their bytes of UTF-8, which is what Terraform does", () => {
    const text = fc.string({
      unit: fc.constantFrom("a", "b", "\ud7ff", "\ue000", "\uffff", "\u{10000}", "\u{10ffff}"),
      maxLength: 4,
    });
    fc.assert(
      fc.property(text, text, (a, b) => {
        expect(compare(a, b)).toBe(Math.sign(Buffer.compare(Buffer.from(a), Buffer.from(b))) + 0);
      }),
      { numRuns: 1000 },
    );
  });
});
