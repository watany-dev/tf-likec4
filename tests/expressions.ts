import { Evaluator } from "../src/core/evaluate.js";
import type { Json } from "../src/core/ir.js";
import { readPlan } from "../src/core/plan.js";
import { overlayOf } from "../src/core/source.js";
import { toJson } from "../src/core/value.js";
import { planOf } from "./plans.js";

/** What the expressions of these tests refer to. */
export const NAMES = String.raw`
variable "env" {
  default = "prod"
}
variable "zones" {
  default = ["a", "c", "d"]
}
variable "roles" {
  type    = set(string)
  default = ["web", "api", "web", 7]
}
variable "ports" {
  type    = list(number)
  default = ["80", 443]
}
variable "labels" {
  type    = map(string)
  default = { cost = 12, live = true }
}
variable "service" {
  type = object({
    name  = string
    port  = optional(number, "8080")
    owner = optional(string)
    rules = optional(list(object({ to = string, on = optional(bool, true) })), [])
  })
  default = { name = 5, rules = [{ to = 1 }, { to = "b", on = "false" }], other = 1 }
}
variable "pair" {
  type    = tuple([string, bool])
  default = [1, "true"]
}
variable "anything" {
  type    = any
  default = [1, "a"]
}
variable "same" {
  type    = list(any)
  default = [1, "a"]
}
locals {
  names  = ["queue", "table", "queue"]
  tags   = { team = "web", app = "shop" }
  sizes  = { b = { cpu = 2, spot = true }, a = { cpu = 4, spot = false } }
  rows   = [{ id = "x", ports = [80, 443] }, { id = "y", ports = [] }]
  absent = null
  text   = "Shop.Orders"
}
`;

/**
 * Expressions of values that Terraform itself knows, one for each rule of the language and function
 * that the evaluator reads. `npm run terraform-values:update` asks Terraform what each is.
 */
export const EXPRESSIONS: readonly string[] = [
  // Literals and templates
  "1.5",
  "1e3",
  "-3",
  "true",
  "null",
  `"plain"`,
  `""`,
  '"tab\\tquote\\" slash\\\\ line\\n \\u00e9 \\U0001F600 $${literal} %%{literal}"',
  '"${var.env}-orders"',
  '"${var.env}"',
  '"${1}${true}"',
  '"a ${ "b ${ "c" }" }"',
  '"x${~ " y " ~}  z"',
  '"left   ${~ var.env ~}   right"',
  '"%{ if var.env == "prod" }live%{ else }test%{ endif }"',
  '"%{ for name in local.names }<${name}>%{ endfor }"',
  "<<EOT\nhello ${var.env}\n  world\nEOT",
  "<<-EOT\n    one\n      two ${var.env}\n    three\n    EOT",
  "<<-EOT\n    ${var.env} first\n  second\n    EOT",
  "<<-EOT\n\n      a\n    b\n    EOT",
  // Operators
  "1 + 2 * 3 - 4 / 2",
  "(1 + 2) * 3",
  "7 % 4",
  "10 - 3 - 2",
  "1 < 2 && 2 <= 2 && 3 > 2 && 3 >= 3",
  "[1 < 1, 1 <= 1, 2 <= 1, 1 > 1, 1 >= 1, 1 >= 2, 2 < 1, 1 > 2]",
  "!true || false",
  "true || false && false",
  '1 == 1 && "a" != "b"',
  '1 == "1"',
  "[1, 2] == [1, 2]",
  "local.absent == null",
  'var.env == "prod" ? "large" : "small"',
  'false ? 1 : true ? "two" : "three"',
  "-(-2)",
  // Letters with marks of their own become one letter
  '"e\\u0301" == "\\u00e9"',
  'split("", "e\\u0301")',
  '"${"e"}${"\\u0301"}" == "é"',
  '{ "e\\u0301" = 1 }["é"]',
  // Collections
  "[]",
  "{}",
  "[1, 2, 3,]",
  '{ a = 1, "b" = 2, (var.env) = 3, c : 4 }',
  '{ "${var.env}-key" = 1 }',
  "{\n  a = 1 # one\n  b = 2 // two\n  /* three */ c = 3\n}",
  "[\n  1,\n  2 # two\n]",
  "(\n  1 +\n  2\n)",
  "local.tags.team",
  'local.tags["app"]',
  "local.names[1]",
  "local.names.0",
  "local.rows[0].ports[1]",
  "local.rows[*].id",
  "local.rows.*.id",
  "local.rows[*].ports",
  "local.sizes.a[*].cpu",
  "local.absent[*]",
  "local.text[*]",
  // for
  "[for name in local.names : upper(name)]",
  '[for index, name in local.names : "${index}:${name}"]',
  '[for key, size in local.sizes : "${key}=${size.cpu}"]',
  "[for size in local.sizes : size.cpu]",
  "[for key, size in local.sizes : key if size.spot]",
  "{ for name in toset(local.names) : name => length(name) }",
  "{ for index, name in local.names : name => index... }",
  "{ for key, value in local.tags : upper(key) => value }",
  "[for row in local.rows : [for port in row.ports : port + 1]]",
  '[for name in local.names : name if name != "queue"]',
  // Types: what Terraform converts, and the keys and the order of a set
  '[for key, each in toset(["b", "a"]) : key]',
  '{ for key, each in toset(["a"]) : key => each }',
  'toset(["a"]) == ["a"]',
  "[1, 2] == tolist([1, 2])",
  "[] == []",
  "{ a = 1 } == { a = 1 }",
  "tomap({ a = 1 }) == { a = 1 }",
  "[local.absent] == null",
  // The keys of an object have no order of their own
  "{ a = 1, b = 2 } == { b = 2, a = 1 }",
  "[{ a = { b = 1, c = 2 } }] != [{ a = { c = 2, b = 1 } }]",
  "tomap({ a = 1, b = 2 }) == tomap({ b = 2, a = 1 })",
  "contains([{ a = 1, b = 2 }], { b = 2, a = 1 })",
  "length(distinct([{ a = 1, b = 2 }, { b = 2, a = 1 }]))",
  "length(toset([{ a = 1, b = 2 }, { b = 2, a = 1 }]))",
  '{ a = 1, b = 2 } == { b = "2", a = 1 }',
  '[for key, each in setunion(["a"], ["b"]) : key]',
  '[for key, each in setproduct(toset(["a"]), ["b"]) : key]',
  'setproduct(toset(["b", "a"]), ["c"])',
  '[for key, each in (true ? toset(["b", "a"]) : []) : key]',
  '[for key, each in (true ? ["b", "a"] : toset([])) : key]',
  '[for key, each in (true ? tolist(["b", "a"]) : toset(["c"])) : key]',
  '[for key, each in toset(["b", "a"])[*] : key]',
  "[for key, each in toset([[2], [1]]) : each]",
  'length(toset([1, "1"]))',
  "tolist(toset([[2], [1]]))[0]",
  "element(tolist(toset([[2], [1]])), 0)",
  'join("", [for each in toset([{ a = "b" }, { a = "a" }]) : each.a])',
  'slice([for each in toset([{ a = "b" }, { a = "a" }]) : each.a], 0, 1)',
  'zipmap([for each in toset([{ a = "b" }, { a = "a" }]) : each.a], [1, 2])',
  'flatten([toset([{ a = "b" }, { a = "a" }])])',
  'sort([for each in toset([{ a = "b" }, { a = "a" }]) : each.a])',
  'jsonencode(tolist([1, "a", null, true]))',
  'jsonencode(tolist([[1], ["a"]]))',
  'jsonencode(tolist([[1], ["a", "b"]]))',
  'jsonencode(tolist([[1, "a"], [2, "b"]]))',
  'jsonencode(tolist([{ a = 1 }, { a = "x" }]))',
  'jsonencode(tolist([{ a = 1 }, { b = "x" }]))',
  'jsonencode(tolist([{ a = 1, b = "x" }, { a = 2, b = "y" }]))',
  'jsonencode(toset([1, "a"]))',
  'jsonencode(tomap({ a = 1, b = "x" }))',
  'jsonencode(true ? 1 : "a")',
  "jsonencode(true ? 1 : null)",
  'jsonencode(true ? [1] : ["a"])',
  'jsonencode(true ? [1, "a"] : [])',
  'jsonencode(true ? [1, "a"] : [2, "b"])',
  'jsonencode(true ? [1, "a"] : tolist([2, 3]))',
  'jsonencode(true ? { a = 1 } : { b = "x" })',
  'jsonencode(true ? { a = 1, b = "x" } : { a = 2, b = "y" })',
  'jsonencode(true ? { a = { x = 1 }, b = { x = "y" } } : {})',
  "jsonencode(false ? local.tags.cost : 1)",
  "jsonencode(true ? { a = 1 } : tomap({}))",
  "jsonencode(true ? [1] : compact([]))",
  'jsonencode(distinct([1, "1"]))',
  'jsonencode(setunion([1], ["a"]))',
  'jsonencode(coalesce(null, 2, "a"))',
  "jsonencode(sort([3, 10]))",
  'jsonencode(compact([1, null, ""]))',
  'jsonencode(concat(tolist(["a"]), tolist([1])))',
  'jsonencode(concat(tolist(["a"]), [1]))',
  'jsonencode(merge(tomap({ a = 1 }), { b = "x" }))',
  'jsonencode(merge(tomap({ a = 1 }), tomap({ b = "x" })))',
  'jsonencode(zipmap(["a", "b"], tolist([1, "x"])))',
  'jsonencode(setproduct([1, "a"], [2]))',
  'jsonencode(lookup(tomap({ a = "x" }), "b", 1))',
  'jsonencode(lookup({ a = "x" }, "b", 1))',
  'jsonencode(lookup(tomap({}), "b", 1))',
  'jsonencode(values(tomap({ a = 1, b = "x" })))',
  'jsonencode(reverse([1, "a"]))',
  'jsonencode(slice([1, "a"], 0, 1))',
  'contains(tolist([1, "a"]), "1")',
  // An item is equal only in the type that it has
  'contains([["a"]], tolist(["a"]))',
  'contains([toset(["a"])], ["a"])',
  'contains([["a"]], ["a"])',
  'contains([1], "1")',
  'contains([null, "a"], "a")',
  "var.roles",
  "[for key, role in var.roles : key]",
  "jsonencode(var.ports)",
  "[for index, port in var.ports : index]",
  "jsonencode(var.labels)",
  "jsonencode(var.service)",
  "jsonencode(var.pair)",
  "jsonencode(var.anything)",
  "jsonencode(var.same)",
  "try(var.service.other, 1)",
  // Numbers of Terraform have more digits, and letters of Unicode have simple forms
  '"${1 / 3}"',
  '"${0.1 + 0.2}"',
  '"${5 / 2} ${5.5 % 2} ${0.1}"',
  '"${1e21}"',
  '"${123456789012345678901}"',
  '"${9007199254740991}"',
  '"${-0}"',
  'upper("ß ﬁ ŉ ı é")',
  'upper("ᾳ")',
  'lower("İ ΑΣ")',
  // What fails
  'try("1" + 1, "no")',
  'try(title("a"), "no")',
  'try(upper(local.tags.cost), "no")',
  'try("${local.tags.cost}", "no")',
  'try(tolist(["a", ["b"]]), "no")',
  'try(tolist([null, ["b"]]), "no")',
  'try(tolist([null, "b"]), "no")',
  'try(tolist([{}, ["b"]]), "no")',
  'try(tolist([["a", 1], ["b", ["c"]]]), "no")',
  'try(tolist([["a", ["b"]], ["c", ["d"]]]), "no")',
  'try(tolist([["a"], ["b", ["c"]]]), "no")',
  'try(toset([1, true]), "no")',
  'try(toset([1, "a", true]), "no")',
  'try(tomap({ a = 1, b = ["x"] }), "no")',
  'try(tomap({ a = { x = 1 }, b = { x = ["y"] } }), "no")',
  'try(tomap({ a = {}, b = tomap({}) }), "no")',
  'try(setunion([1], [true]), "no")',
  'try(distinct([1, true]), "no")',
  'try(coalesce(1, true), "no")',
  'try(concat(toset(["a"]), ["b"]), "no")',
  'try(true ? 1 : ["a"], "no")',
  'try(true ? local.tags : local.sizes, "no")',
  'try(true ? local.tags : tomap({}), "no")',
  'try(true ? var.service : tomap({}), "no")',
  'try(format("%d", 0.5), "no")',
  'try(format("%d", "1.0"), "no")',
  'try(format("%s", "a", "b"), "no")',
  'try(format("%s"), "no")',
  'try(format("%[1]s", "a"), "no")',
  'try(formatlist("%s-%s", ["a"], ["b", "c"]), "no")',
  'try(local.tags.cost == "x" || true, "no")',
  'try(!local.absent, "no")',
  'try(!!local.absent, "no")',
  'try(-local.tags.cost, "no")',
  'try(keys({ a = " ${!!local.absent}" }), "no")',
  'try(!"true", "no")',
  'try({ a = 1, a = 2 }, "no")',
  'try({ a = local.tags.cost, a = 2 }, "no")',
  'try({ for x in [1, 1] : "a" => x }, "no")',
  'jsonencode(true ? 1 : lookup(tomap({ a = "x" }), "b", []))',
  'try(local.absent && true, "no")',
  'try("a" || true, "no")',
  'try("x" ? 1 : 2, "no")',
  'jsonencode(["7"] == ["8"] ? keys({ a = !local.absent }) : [1])',
  'jsonencode(true ? [1] : ["${lower(local.tags.cost)}"])',
  'try(true ? [1, 2] : [local.tags.cost, ["x"]], "no")',
  'try(true ? [1, 2] : [3, ["x"]], "no")',
  'try((local.absent.x == 1) || (var.env == "x"), "no")',
  'try((local.absent.x ? 1 : 2) == 1, "no")',
  "toset([concat(var.service.rules, var.same)])",
  'try(true && local.tags.cost == "x", "no")',
  "true ? var.ports : tolist([jsonencode(tomap(var.service))])",
  "jsonencode(concat(var.ports, keys(local.sizes)))",
  "jsonencode(concat(var.ports, keys(var.labels)))",
  "jsonencode(concat(var.ports, compact([])))",
  "jsonencode(setunion(toset(var.ports), compact([])))",
  '"${2 + 0.1} ${1 - (2 + 0.1)} ${0.5 + 2.25} ${1 / 5}"',
  "jsonencode(concat(tolist([1]), tolist([2])))",
  "jsonencode(concat([1], tolist([])))",
  "jsonencode(setunion([1], [2]))",
  'jsonencode(concat(var.ports, values({ a = "x" })))',
  'jsonencode(concat(var.ports, values(tomap({ a = "x" }))))',
  'jsonencode(concat(var.ports, reverse(["a"])))',
  'jsonencode(concat(var.ports, reverse(compact(["a"]))))',
  'jsonencode(concat(var.ports, reverse(toset(["a", "b"]))))',
  'jsonencode(concat(var.ports, slice(["a", "b"], 0, 1)))',
  'jsonencode(concat(var.ports, slice(compact(["a", "b"]), 0, 1)))',
  'jsonencode(tolist([merge({ a = 1, b = 2 }, {}), { a = "x", b = 3 }]))',
  'jsonencode(tolist([merge(tomap({ a = 1, b = 2 }), {}), { a = "x", b = 3 }]))',
  'jsonencode(tolist([merge(tomap({ a = 1, b = 2 }), tomap({})), { a = "x", b = 3 }]))',
  'jsonencode(tolist([zipmap(["a", "b"], [1, 2]), { a = "x", b = 3 }]))',
  'jsonencode(tolist([zipmap(["a", "b"], tolist([1, 2])), { a = "x", b = 3 }]))',
  'jsonencode(lookup(tomap({ a = 1 }), "b", 2))',
  'jsonencode(lookup(tomap({ a = 1 }), "b", "5"))',
  'jsonencode(lookup(tomap({ a = true }), "b", "true"))',
  'jsonencode(lookup(tomap({ a = "x" }), "b", null))',
  'try(lookup(tomap({ a = 1 }), "b", "x"), "no")',
  'try(lookup(tomap({ a = 1 }), "b", true), "no")',
  'try(lookup(tomap({ a = "x" }), "b", ["y"]), "no")',
  'try(lookup(tomap({ a = ["x"] }), "b", ["y", 1]), "no")',

  'try(coalesce(null, 1, ["a"]), "no")',
  'substr("orders", -3, 3)',
  // A set beside another list: Terraform takes the type of one of the two
  'false ? toset(var.ports) : ["7", "10"]',
  'true ? toset(["7", "10"]) : var.ports',
  'false ? tolist(["a"]) : toset(var.ports)',
  'false ? toset(["a"]) : ["b", "a"]',
  "[for each in var.anything : each if each != local.absent]",
  "length([for each in coalesce(null, var.ports, var.anything) : each])",
  'try(local.tags.cost == null, "no")',
  'try(length([local.tags.cost]), "no")',
  'try(local.absent.x, "no")',
  'try(local.absent["x"], "no")',
  'try(local.text.x, "no")',
  // Functions
  "jsonencode({ b = [1, true, null], a = local.text })",
  String.raw`jsondecode("{\"a\": [1, {\"b\": null}]}")`,
  'jsondecode(jsonencode({ a = "${var.env}-x" })).a',
  "nonsensitive(sensitive(1))",
  "tomap({ a = 1 })",
  "tostring(1)",
  'tonumber("12")',
  'tobool("true")',
  "tostring(null)",
  'tostring(1) == "1"',
  'tonumber("12") == 12',
  'tobool("true") == true',
  'startswith("abc", "ab") == true',
  '1 != "2"',
  'merge(local.tags, { team = "ops" }, null)',
  "merge()",
  "merge([local.tags, { b = 1 }]...)",
  "concat([1], [2, 3], [])",
  "tolist(local.names)",
  "toset(local.names)",
  'tolist(toset(["b", "a", "B", "a"]))',
  "toset([10, 9])",
  "flatten([[1, [2]], [], [[3]], 4])",
  "distinct(local.names)",
  'compact(["a", "", null, "b"])',
  "keys(local.sizes)",
  "values(local.tags)",
  "values(local.sizes)[0].cpu",
  "one([])",
  "one([1])",
  "one(toset([2]))",
  "length(local.names)",
  "length(local.tags)",
  'length("héllo")',
  'length("e\\u0301x")',
  'length("👩‍👩‍👧 ok")',
  "length([])",
  'lookup(local.tags, "team", "none")',
  'lookup(local.tags, "cost", "none")',
  "element(local.names, 1)",
  "element(local.names, 4)",
  "element(local.names, -1)",
  'coalesce(null, "", "a", "b")',
  "coalesce(local.absent, 2)",
  "try(local.tags.cost, local.tags.team)",
  "try(local.tags.team)",
  'try(local.rows[5].id, "none")',
  "try(local.absent, 1)",
  "can(local.tags.team)",
  'contains(local.names, "table")',
  'contains(local.names, "topic")',
  'contains(keys(local.tags), "app")',
  'zipmap(["a", "b"], [1, 2])',
  'setproduct(["a", "b"], [1, 2])',
  "setproduct([], [1])",
  "setunion([2, 1], [3, 1])",
  "range(3)",
  "range(5, 5)",
  "length(range(1024))",
  "range(1, 4)",
  "range(1, 8, 3)",
  "range(3, 0)",
  "range(4, 0, -2)",
  "range(0)",
  'format("%s-%d%%", "a", 5)',
  'format("%v/%v", true, 1.5)',
  'format("%s", local.absent == null)',
  'format("%03d", 7)',
  'format("%010d", 42)',
  'format("%03d", 12345)',
  'format("%03d", -7)',
  'format("%5s|%-3d", "a", 7)',
  'format("%q", "a")',
  'format("%s%%%5.1f", "a", 2)',
  'formatlist("%s-%s", ["a", "b"], "x")',
  'substr("orders", -3, 2)',
  'substr("abc", -5, 2)',
  'substr("007", -8, 5)',
  'substr("abc", -5, -1)',
  'substr("abc", -1, 0)',
  'substr("abc", -5, 0)',
  'substr("abc", 5, 1)',
  'substr("e\\u0301xy", 1, 1)',
  'substr("orders", 2, -1)',
  'substr("orders", 2, 100)',
  'substr("orders", 0, 2)',
  'substr("orders", 2, 0)',
  'endswith("abc", "bc")',
  'jsonencode("<a> & \\u2028")',
  "can(local.rows[9])",
  "sort([3, 10])",
  // In the order of the code points, which UTF-16 does not have
  'sort(["😀", "ａ", "\\ud7ff", "a", "ab", ""])',
  'keys({ "ａ" = 1, "😀" = 2 })',
  'values({ "😀" = 1, "ａ" = 2 })',
  'toset(["😀", "ａ"])',
  '[for key, each in { "😀" = 1, "ａ" = 2 } : each]',
  'jsonencode({ "😀" = 1, "ａ" = 2 })',
  'formatlist("%s-x", ["a", "b"])',
  'join(",", local.names)',
  'join("-", [])',
  'join("-", ["a"], ["b", "c"])',
  'split(".", local.text)',
  'split(",", "")',
  "lower(local.text)",
  "upper(local.text)",
  'title("hello world")',
  'trimspace("  a b  ")',
  'trimspace("\\u0085\\u00a0a\\u3000\\u0085")',
  'trimspace("\\ufeffa\\ufeff")',
  'trimspace(" \\t ")',
  'trimprefix("shop-orders", "shop-")',
  'trimprefix("shop-orders", "x")',
  'trimsuffix("orders.fifo", ".fifo")',
  'trimsuffix("orders", "")',
  'trim("??a?", "?")',
  'replace("a.b.c", ".", "-")',
  'replace("a$&b", "$&", "$$")',
  'replace("hello", "/l+/", "L")',
  'replace("a/b/c", "a/b/", "x")',
  'replace("a/b/c", "/b/c", "x")',
  'replace("abc", "", "-")',
  'substr("orders", 1, 3)',
  "max(1, 3, 2)",
  'core::upper("a")',
  'startswith("abc", "ab")',
  "reverse([1, 2, 3])",
  "slice(local.names, 0, 2)",
  "sort(local.names)",
  "abs(-1)",
  'matchkeys(["a", "b"], ["x", "y"], ["y"])',
  "chunklist([1, 2, 3], 2)",
  'transpose({ a = ["x"] })',
  'base64encode("a")',
  'cidrsubnet("10.0.0.0/16", 8, 1)',
];

/** What the evaluator says of an expression, or undefined where it leaves it open. */
export function evaluated(expression: string, names = NAMES): Json | undefined {
  const { plan, file, root, sources } = planOf({
    modules: { "": `${names}\noutput "result" {\n  value = ${expression}\n}\n` },
  });
  const read = readPlan(plan, file, root, overlayOf(sources));
  const evaluator = new Evaluator([read]);
  return toJson(evaluator.output(evaluator.root(read), "result"));
}

/** JSON with the keys of every object in order. */
export function ordered(json: Json): Json {
  if (Array.isArray(json)) return json.map(ordered);
  if (typeof json !== "object" || json === null) return json;
  return Object.fromEntries(
    Object.entries(json)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, each]) => [key, ordered(each)]),
  );
}
