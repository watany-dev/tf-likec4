import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES } from "../fixtures/fixtures.js";
import { DEFAULT_CONFIG } from "../src/core/index.js";
import { appOf, render, styleOf } from "./apps.js";
import { explainViolations } from "./explain-contract.js";
import { inputsOf } from "./fixture-inputs.js";
import { planOf } from "./plans.js";

describe("explain and model.c4", () => {
  it.each(FIXTURE_NAMES)("INV-27: say the same of the fixture %s", async (name) => {
    const { inputs, config } = await inputsOf(name);
    expect(explainViolations(inputs, config)).toEqual([]);
  });
  it("INV-27: say the same of every app, and explain has each resource block once", () => {
    fc.assert(
      fc.property(
        appOf(5),
        styleOf(),
        fc.constantFrom("low", "medium", "high"),
        (app, style, minConfidence) => {
          const input = planOf({ modules: render(app, style) });
          expect(explainViolations([input], { ...DEFAULT_CONFIG, minConfidence })).toEqual([]);
        },
      ),
    );
  });
});
