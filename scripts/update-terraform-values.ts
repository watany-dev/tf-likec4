import { writeFileSync } from "node:fs";
import { EXPRESSIONS } from "../tests/expressions.js";
import { terraformValues } from "./terraform-values.js";

// Asks the real Terraform what each expression of the tests is. No provider and no credentials.
const OUT = "tests/terraform-values.json";
const values = terraformValues(EXPRESSIONS);
const failed = EXPRESSIONS.filter((_, index) => values[index] === undefined);
if (failed.length > 0) throw new Error(`Terraform cannot evaluate:\n${failed.join("\n")}`);
writeFileSync(
  OUT,
  `${JSON.stringify(Object.fromEntries(EXPRESSIONS.map((each, index) => [each, values[index]])), null, 2)}\n`,
);
console.log(`Wrote ${OUT} (${values.length} expressions)`);
