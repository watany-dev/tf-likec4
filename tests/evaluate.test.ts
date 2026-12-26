import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import type { Json } from "../src/core/ir.js";
import { jsonOf } from "../src/core/ir.js";
import { asText, evaluated, EXPRESSIONS } from "./expressions.js";

const VALUES = jsonOf(readFileSync("tests/terraform-values.json", "utf8")) as Record<string, Json>;

/** What the evaluator leaves open: names are not made with these, or only in part. */
const OPEN: ReadonlySet<string> = new Set([
  '"%{ if var.env == "prod" }live%{ else }test%{ endif }"',
  '"%{ for name in local.names }<${name}>%{ endfor }"',
  '1 == "1"',
  "can(local.tags.team)",
  'format("%q", "a")',
  'format("%s%%%5.1f", "a", 2)',
  "can(local.rows[9])",
  'title("hello world")',
  'trim("??a?", "?")',
  'replace("hello", "/l+/", "L")',
  "max(1, 3, 2)",
  "abs(-1)",
  'matchkeys(["a", "b"], ["x", "y"], ["y"])',
  "chunklist([1, 2, 3], 2)",
  'transpose({ a = ["x"] })',
  'base64encode("a")',
  'cidrsubnet("10.0.0.0/16", 8, 1)',
]);

describe("the evaluator says what Terraform says", () => {
  it.each(EXPRESSIONS)("%s", (expression) => {
    const value = evaluated(expression);
    expect(value === undefined).toBe(OPEN.has(expression));
    if (value !== undefined) expect(asText(value)).toEqual(asText(VALUES[expression] as Json));
  });
});
