import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { FIXTURE_NAMES } from "../fixtures/fixtures.js";
import { DEFAULT_CONFIG, explainPlans } from "../src/core/index.js";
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
  it("INV-27: takes the address of an instance, alone and at either end of an arrow, whatever its key holds", () => {
    const main = `
resource "aws_sqs_queue" "dead" { for_each = var.keys }
resource "aws_sqs_queue" "main" {
  for_each       = var.keys
  redrive_policy = jsonencode({ deadLetterTargetArn = aws_sqs_queue.dead[each.key].arn })
}`;
    const input = planOf({ modules: { "": main } });
    const explain = (query: string) => explainPlans([input], [query]);
    const unit = fc.oneof(
      fc.constantFrom("->", "-[", "]->", '["', '"]', " ", "\\", '"', "\n"),
      fc.string({ minLength: 1, maxLength: 1 }),
    );
    const key = fc.string({ unit, maxLength: 5 }).map((each) => `[${JSON.stringify(each)}]`);
    const arrow = fc.constantFrom("->", " -> ", " -[publish]-> ");
    fc.assert(
      fc.property(key, key, arrow, (one, two, between) => {
        const [from, to] = ["aws_sqs_queue.main", "aws_sqs_queue.dead"];
        expect(explain(`${from}${one}`)).toEqual(explain(from));
        expect(explain(`${from}${one}${between}${to}${two}`)).toEqual(explain(`${from} -> ${to}`));
      }),
    );
  });
});
