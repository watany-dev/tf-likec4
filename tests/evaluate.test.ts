import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import type { Json } from "../src/core/ir.js";
import { jsonOf } from "../src/core/ir.js";
import { evaluated, EXPRESSIONS, ordered } from "./expressions.js";

const VALUES = jsonOf(readFileSync("tests/terraform-values.json", "utf8")) as Record<string, Json>;

/** What the evaluator leaves open: names are not made with these, or only in part. */
const OPEN: ReadonlySet<string> = new Set([
  'format("%03d", -7)',
  'format("%5s|%-3d", "a", 7)',
  // The order of a set of collections, and what may be of another type
  'toset(["a"]) == ["a"]',
  "[1, 2] == tolist([1, 2])",
  "tomap({ a = 1 }) == { a = 1 }",
  'setproduct(toset(["b", "a"]), ["c"])',
  "[for key, each in toset([[2], [1]]) : each]",
  "tolist(toset([[2], [1]]))[0]",
  "element(tolist(toset([[2], [1]])), 0)",
  'join("", [for each in toset([{ a = "b" }, { a = "a" }]) : each.a])',
  'slice([for each in toset([{ a = "b" }, { a = "a" }]) : each.a], 0, 1)',
  'zipmap([for each in toset([{ a = "b" }, { a = "a" }]) : each.a], [1, 2])',
  'flatten([toset([{ a = "b" }, { a = "a" }])])',
  "jsonencode(true ? { a = 1 } : tomap({}))",
  "jsonencode(true ? [1] : compact([]))",
  'jsonencode(lookup(tomap({}), "b", 1))',
  'jsonencode(lookup(tomap({ a = [1] }), "b", ["2"]))',
  '{ a = 1, b = 2 } == { b = "2", a = 1 }',
  'contains([["a"]], tolist(["a"]))',
  'contains([toset(["a"])], ["a"])',
  'contains([1], "1")',
  '[for each in [{ a = [null, "1"] }] : each == { a = [null, 1] }]',
  "coalesce(1, null, true)",
  "coalesce(-1.5, null, false)",
  'try(coalesce(1, tostring(null), true), "no")',
  "contains(toset([[], [[1]]]), tolist([]))",
  'compact([""]) == tolist([])',
  "tomap({}) == tomap({})",
  'try("${["a"] ~} ", "no")',
  'jsonencode(coalesce(1, null, startswith(title("a"), "b")))',
  // Numbers that need more digits than JavaScript has
  "range(0.5, 1.10, 0.1)",
  'jsonencode(lookup(tomap({ a = 1 / 3 }), "b", "7"))',
  'tonumber("1p3")',
  'tonumber("-12.5p-10")',
  'try(tonumber("Inf") > 1, "no")',
  '"${1 / 3}"',
  '"${0.1 + 0.2}"',
  '"${1e21}"',
  '"${123456789012345678901}"',
  '"${-0}"',
  'upper("ᾳ")',
  'try("1" + 1, "no")',
  'try(title("a"), "no")',
  '"%{ if var.env == "prod" }live%{ else }test%{ endif }"',
  '"%{ for name in local.names }<${name}>%{ endfor }"',
  '1 == "1"',
  "can(local.tags.team)",
  'format("%q", "a")',
  'try(tolist([null, ["b"]]), "no")',
  'try(local.absent && true, "no")',
  'try(true ? [1, 2] : [local.tags.cost, ["x"]], "no")',
  'try(true ? var.service : tomap({}), "no")',
  'try(format("%d", "1.0"), "no")',
  'jsonencode(tolist([merge(tomap({ a = 1, b = 2 }), tomap({})), { a = "x", b = 3 }]))',
  "jsonencode(false ? local.tags.cost : 1)",
  'try(true ? 1 : ["a"], "no")',
  'try(true ? local.tags : local.sizes, "no")',
  'jsonencode(true ? 1 : lookup(tomap({ a = "x" }), "b", []))',
  'jsonencode(["7"] == ["8"] ? keys({ a = !local.absent }) : [1])',
  'jsonencode(true ? [1] : ["${lower(local.tags.cost)}"])',
  'try(true ? [1, 2] : [3, ["x"]], "no")',
  "true ? var.ports : tolist([jsonencode(tomap(var.service))])",
  'try(lookup(tomap({ a = ["x"] }), "b", ["y", 1]), "no")',
  'try(coalesce(null, 1, ["a"]), "no")',
  'try(format("%[1]s", "a"), "no")',
  'try(local.tags.cost == "x" || true, "no")',
  "jsonencode(concat(var.ports, compact([])))",
  "jsonencode(setunion(toset(var.ports), compact([])))",
  '"${2 + 0.1} ${1 - (2 + 0.1)} ${0.5 + 2.25} ${1 / 5}"',
  'false ? toset(var.ports) : ["7", "10"]',
  'true ? toset(["7", "10"]) : var.ports',
  'false ? tolist(["a"]) : toset(var.ports)',
  "length([for each in coalesce(null, var.ports, var.anything) : each])",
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
    if (value !== undefined) expect(ordered(value)).toEqual(ordered(VALUES[expression] as Json));
  });
});
