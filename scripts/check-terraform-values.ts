import * as fc from "fast-check";
import type { Json } from "../src/core/ir.js";
import { evaluated, ordered } from "../tests/expressions.js";
import { expressionArb } from "../tests/random-expressions.js";
import { terraformValues } from "./terraform-values.js";

// Compares what the evaluator says of random expressions with what the real Terraform says. The evaluator
// may leave an expression open, but never say something else.
const seed = Number(process.env.FC_SEED ?? Date.now() % 2 ** 31);
const count = Number(process.argv[2] ?? 2000);
const LONGEST = 600;
const expressions = [...new Set(fc.sample(expressionArb, { seed, numRuns: count }))].filter(
  (each) => each.length <= LONGEST,
);
const values = terraformValues(expressions);

const show = (json: Json) => JSON.stringify(ordered(json));
const wrong: string[] = [];
let same = 0;
let open = 0;
for (const [index, expression] of expressions.entries()) {
  const expected = values[index];
  if (expected === undefined) continue;
  const own = evaluated(expression);
  if (own === undefined && evaluated(`try(${expression}\n, "fails")`) === "fails")
    wrong.push(`${expression}\n  tf-likec4: fails\n  terraform: ${show(expected)}`);
  else if (own === undefined) open++;
  else if (show(own) === show(expected)) same++;
  else wrong.push(`${expression}\n  tf-likec4: ${show(own)}\n  terraform: ${show(expected)}`);
}
console.log(
  `seed ${seed}: ${same} the same, ${open} left open, ${wrong.length} different, ` +
    `${expressions.length - same - open - wrong.length} that Terraform cannot evaluate`,
);
if (wrong.length > 0) {
  console.error(
    wrong
      .sort((a, b) => a.length - b.length)
      .slice(0, 10)
      .join("\n"),
  );
  process.exit(1);
}
