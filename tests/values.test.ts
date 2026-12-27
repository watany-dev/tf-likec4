import { describe, expect, it } from "vite-plus/test";
import { Evaluator } from "../src/core/evaluate.js";
import { readPlan } from "../src/core/plan.js";
import { overlayOf } from "../src/core/source.js";
import { attributesOf, mentionsOf, unplacedAt, valuesAt } from "../src/core/value.js";
import type { Value } from "../src/core/value.js";
import { planOf } from "./plans.js";
import type { TestPlan } from "./plans.js";

/** A value in short: `aws_sqs_queue.a["x"].arn`, `some(…)`, `text(…)`, and JSON for what is known. */
function shown(value: Value): string {
  const all = (items: readonly Value[]) => items.map(shown).join(", ");
  switch (value.type) {
    case "known":
      return JSON.stringify(value.value);
    case "ref": {
      const key = value.key === undefined ? "" : `[${JSON.stringify(value.key)}]`;
      const at = value.at.keys.some((each) => each !== undefined)
        ? `${JSON.stringify(value.at.keys)}:`
        : "";
      return [`${at}${value.block.address}${key}`, ...value.path].join(".");
    }
    case "module":
      return `module ${value.at.module.path.join(".")}${JSON.stringify(value.at.keys)}`;
    case "text":
      return `text(${all(value.parts)})`;
    case "list":
      return `[${all(value.items)}]`;
    case "object":
      return `{${[...value.entries].map(([key, each]) => `${key}: ${shown(each)}`).join(", ")}}`;
    case "json":
      return `json(${shown(value.of)})`;
    case "some":
      return `some(${all(value.of)})`;
    case "unknown":
      return value.local === undefined ? (value.depends === true ? "?!" : "?") : `?${value.local}`;
  }
}

function valueOf(given: TestPlan): Value {
  const { plan, file, root, sources } = planOf(given);
  const read = readPlan(plan, file, root, overlayOf(sources));
  const evaluator = new Evaluator([read]);
  return evaluator.output(evaluator.root(read), "result");
}

const BLOCKS = `
resource "aws_sqs_queue" "a" {}
resource "aws_sqs_queue" "b" {}
resource "aws_sqs_queue" "each" {
  for_each = { x = 1, y = 2 }
}
resource "aws_sqs_queue" "count" {
  count = 2
}
resource "aws_sqs_queue" "none" {
  count = 0
}
data "aws_region" "now" {}
variable "none" {}
variable "choice" {
  default = "a"
}
locals {
  loop = local.loop
  pick = { a = aws_sqs_queue.a, b = aws_sqs_queue.b }
}
module "m" {
  source = "./m"
  queue  = aws_sqs_queue.a
}
module "each" {
  source   = "./each"
  for_each = { x = "1", y = "2" }
  value    = each.value
  name     = each.key
}
module "many" {
  source = "./many"
  count  = 12
  index  = count.index
}
module "count" {
  source = "./count"
  count  = 2
  index  = count.index
}
`;
const MODULES = {
  m: 'variable "queue" {}\nvariable "text" {\n default = "d"\n}\noutput "arn" {\n value = var.queue.arn\n}\noutput "text" {\n value = var.text\n}\n',
  each: 'variable "value" {}\nvariable "name" {}\nresource "aws_sqs_queue" "q" {}\noutput "all" {\n value = "${var.name}${var.value}"\n}\noutput "q" {\n value = aws_sqs_queue.q.arn\n}\n',
  many: 'variable "index" {}\nresource "aws_sqs_queue" "q" {}\noutput "index" {\n value = var.index\n}\n',
  count:
    'variable "index" {}\nresource "aws_sqs_queue" "q" {}\noutput "index" {\n value = var.index\n}\n',
};
const evaluate = (expression: string) =>
  shown(
    valueOf({
      modules: { "": `${BLOCKS}output "result" {\n value = ${expression}\n}\n`, ...MODULES },
      keys: { "aws_sqs_queue.none": [] },
    }),
  );

describe("what the evaluator leaves of an expression", () => {
  it.each([
    ["aws_sqs_queue.a.arn", "aws_sqs_queue.a.arn"],
    ["aws_sqs_queue.a[*].arn", "[aws_sqs_queue.a.arn]"],
    ["aws_sqs_queue.a.tags[var.none]", "aws_sqs_queue.a.tags"],
    ["aws_sqs_queue.gone.arn", "?"],
    ["aws_sqs_queue.none[0].arn", "?"],
    ["data.aws_region.now.region", "data.aws_region.now.region"],
    ['aws_sqs_queue.each["x"].arn', 'aws_sqs_queue.each["x"].arn'],
    ["aws_sqs_queue.each[var.none].arn", "aws_sqs_queue.each.arn"],
    ["aws_sqs_queue.count[1].arn", "aws_sqs_queue.count[1].arn"],
    ["aws_sqs_queue.count[*].arn", "[aws_sqs_queue.count[0].arn, aws_sqs_queue.count[1].arn]"],
    [
      "{ for key, queue in aws_sqs_queue.each : key => queue.arn }",
      '{x: aws_sqs_queue.each["x"].arn, y: aws_sqs_queue.each["y"].arn}',
    ],
    ["values(aws_sqs_queue.each)[1].arn", 'aws_sqs_queue.each["y"].arn'],
    ["module.m.arn", "aws_sqs_queue.a.arn"],
    ['module.m["arn"]', "aws_sqs_queue.a.arn"],
    ['constructor(["x"])', 'some(["x"])'],
    ['startswith(aws_sqs_queue.a.arn, "x")', "some(aws_sqs_queue.a.arn)"],
    ["slice(aws_sqs_queue.a.names, 0, 1)", "some(aws_sqs_queue.a.names)"],
    ['element(split(",", aws_sqs_queue.a.arn), var.none)', "some(some(aws_sqs_queue.a.arn))"],
    ["module.m[var.none]", "?!"],
    ["module.m.text", '"d"'],
    ["module.m.gone", "?"],
    ["module.gone.arn", "?"],
    ['module.each["y"].all', '"y2"'],
    ['module.each["y"].q', '["y"]:module.each.aws_sqs_queue.q.arn'],
    ["module.each[var.none].all", 'some("x1", "y2")'],
    ["module.count[*].index", "[0, 1]"],
    ["[for m in module.many : m.index][10]", "10"],
    ["module.gone.x", "?"],
    ["range(1025)", "?"],
    ["-aws_sqs_queue.a.arn", "?!"],
    ["aws_sqs_queue.a.count < 1", "?!"],
    ["1 < aws_sqs_queue.a.count", "?!"],
    ["[for q in aws_sqs_queue.a.list : q][*]", "[aws_sqs_queue.a.list]"],
    ["module.count[1].index", "1"],
    ["local.pick[var.choice].arn", "aws_sqs_queue.a.arn"],
    ["local.pick[var.none].arn", "some(aws_sqs_queue.a.arn, aws_sqs_queue.b.arn)"],
    ["local.loop", "?"],
    ["local.gone", "?"],
    ["path.module", "?"],
    ["terraform.workspace", "?"],
    ["each.key", "?"],
    ["count.index", "?"],
    ["var.none ? aws_sqs_queue.a.arn : null", "some(aws_sqs_queue.a.arn, null)"],
    ["aws_sqs_queue.a.fifo_queue ? 1 : 2", "some(1, 2, ?!)"],
    ['"${aws_sqs_queue.a.arn}/*"', 'text(aws_sqs_queue.a.arn, "/*")'],
    ['split(":", aws_sqs_queue.a.arn)[5]', "some(aws_sqs_queue.a.arn.5)"],
    ["jsonencode({ a = aws_sqs_queue.a.arn })", "json({a: aws_sqs_queue.a.arn})"],
    ['jsondecode("{\\"a\\": \\"${aws_sqs_queue.a.arn}\\"}").a', "aws_sqs_queue.a.arn"],
    ['jsondecode("no")', "?"],
    ["jsondecode(aws_sqs_queue.a.policy).x", "some(aws_sqs_queue.a.policy.x)"],
    ['file("x")', 'some("x")'],
    ["timestamp()", "?"],
    ["merge(local.pick, var.none).a.arn", "some(aws_sqs_queue.a.arn, ?)"],
    ["!aws_sqs_queue.a.fifo_queue", "?!"],
    ["-aws_sqs_queue.a.delay_seconds", "?!"],
    ["aws_sqs_queue.a.delay_seconds + 1", "?!"],
    ['aws_sqs_queue.a.name == "x"', "?!"],
    ["aws_sqs_queue.a.fifo_queue || true", "true"],
    ["aws_sqs_queue.a.fifo_queue && true", "?!"],
    ["1 / 0", "?"],
    [
      "[for q in [aws_sqs_queue.a, aws_sqs_queue.b] : q.arn if q.fifo_queue]",
      "[some(aws_sqs_queue.a.arn, ?!), some(aws_sqs_queue.b.arn, ?!)]",
    ],
    ["{ for q in [aws_sqs_queue.a] : q.name => q.arn }", "some(some(aws_sqs_queue.a.arn, ?!))"],
    ["{ for q in [aws_sqs_queue.a] : q.name => q.arn... }", "some(some(aws_sqs_queue.a.arn, ?!))"],
    ["[for q in var.none : q]", "[?]"],
    ['coalesce(aws_sqs_queue.a.arn, "x")', "aws_sqs_queue.a.arn"],
    ['coalesce(var.none, "x")', 'some(?, "x")'],
    ["concat(aws_sqs_queue.a.*.arn, var.none...)", "some([aws_sqs_queue.a.arn], some(?))"],
    [
      '"%{ for q in [1] }${q}${aws_sqs_queue.a.arn}%{ endfor }"',
      "some([1], ?, aws_sqs_queue.a.arn)",
    ],
    ['lookup(aws_sqs_queue.a.tags, "x", "y")', 'some(aws_sqs_queue.a.tags, "y")'],
    ['format("%s/%s", aws_sqs_queue.a.arn, "x")', 'text(aws_sqs_queue.a.arn, "/", "x")'],
    ['join("/", [aws_sqs_queue.a.arn, "x"])', 'text(aws_sqs_queue.a.arn, "/", "x")'],
    [
      "one(aws_sqs_queue.count[*].arn)",
      "some(aws_sqs_queue.count[0].arn, aws_sqs_queue.count[1].arn)",
    ],
    ["zipmap([aws_sqs_queue.a.name], [1])", "some([1])"],
    ["null.x", "?"],
    ["1[0]", "?"],
    ['format(var.none, "a")', 'some(?, "a")'],
    ['format("%s")', "text(?)"],
    ['format("%05d-%d", "x", 3)', 'text(?, "-", "3")'],
    ['formatlist("%s", var.none)', 'some("%s", ?)'],
    [
      'formatlist("%s/%s", ["a", aws_sqs_queue.a.arn], "x")',
      '["a/x", text(aws_sqs_queue.a.arn, "/", "x")]',
    ],
    ['formatlist("%s/%s", ["a", "b"], ["x"])', "?"],
    [
      'formatlist("%s/%s", ["a"], "${aws_sqs_queue.a.arn}x")',
      '[text("a", "/", text(aws_sqs_queue.a.arn, "x"))]',
    ],
    [
      'formatlist("%s/%s", ["a"], aws_sqs_queue.a.arn)',
      'some("%s/%s", ["a"], aws_sqs_queue.a.arn)',
    ],
    ['format("%05d", aws_sqs_queue.a.delay_seconds)', "text(some(aws_sqs_queue.a.delay_seconds))"],
    ['format("%05d", "1.0")', 'text(some("1.0"))'],
    ['format("%-05d", 7)', "text(some(7))"],
    ['replace("hello", "/l+/", "L")', "?"],
    ['startswith("a")', "?"],
    ['upper("a", "b")', "?"],
    ["tomap(aws_sqs_queue.a.tags)", "aws_sqs_queue.a.tags"],
    ['lookup(tomap({ a = aws_sqs_queue.a.arn }), "b", 1)', "?!"],
    ['formatlist("%s", "a")', 'some("%s", "a")'],
    ['distinct([aws_sqs_queue.a.arn, "x", "x"])', '[aws_sqs_queue.a.arn, "x"]'],
    ['toset([aws_sqs_queue.a.arn, "b", "a"])', '[aws_sqs_queue.a.arn, "b", "a"]'],
    ['toset(["${aws_sqs_queue.a.arn}x", "a"])', '[text(aws_sqs_queue.a.arn, "x"), "a"]'],
    ["tonumber(aws_sqs_queue.a.delay_seconds)", "aws_sqs_queue.a.delay_seconds"],
    ['tonumber("x")', "?"],
    ['tobool("x")', "?"],
    ["tobool(null)", "null"],
    ["merge({ a = 1 }, null, { b = 2 })", "{a: 1, b: 2}"],
    ["range(var.none)", "?"],
    ["range(5000)", "?"],
    ["range(3, 0)", "[3, 2, 1]"],
    ["range(0, 4, 2)", "[0, 2]"],
    ["keys(var.none)", "some(?)"],
    ["keys(aws_sqs_queue.each)", '["x", "y"]'],
    ["length(var.none)", "?"],
    ['length("né")', "2"],
    ['lookup({ a = aws_sqs_queue.a.arn }, "b")', "?"],
    ['lookup({ a = 1 }, "b", 2)', "2"],
    ["element(var.none, 0)", "some(?)"],
    ["element([], 0)", "?"],
    ['element(["a", "b"], 3)', '"b"'],
    ['element(["a", "b"], var.none)', 'some(["a", "b"])'],
    ['contains([aws_sqs_queue.a.name], "x")', "?!"],
    ['contains(["x"], var.none)', "?"],
    ['contains(var.none, "x")', "?"],
    ['zipmap(["a"], [1, 2])', "some([1, 2])"],
    ['zipmap(["a"], var.none)', "some(?)"],
    ["zipmap(var.none, [1])", "some([1])"],
    [
      'setproduct(["a", "b"], [aws_sqs_queue.a.arn])',
      '[["a", aws_sqs_queue.a.arn], ["b", aws_sqs_queue.a.arn]]',
    ],
    ['setproduct(["a"], var.none)', 'some(["a"], ?)'],
    ['sort(["b", aws_sqs_queue.a.name])', 'some("b", aws_sqs_queue.a.name)'],
    ['slice(["a", "b", "c"], 1, var.none)', 'some(["a", "b", "c"])'],
    ['slice(["a", "b", "c"], var.none, 1)', 'some(["a", "b", "c"])'],
    ["slice(var.none, 0, 1)", "some(?)"],
    ['slice(["a", aws_sqs_queue.a.arn, "c"], 1, 2)', "[aws_sqs_queue.a.arn]"],
    ['join(",", var.none)', "some(?)"],
    ['join(aws_sqs_queue.a.name, ["a", "b"])', 'text("a", aws_sqs_queue.a.name, "b")'],
    ['split(var.none, "a,b")', 'some("a,b")'],
    ['replace(aws_sqs_queue.a.arn, "a", "b")', "text(aws_sqs_queue.a.arn)"],
    ["reverse([aws_sqs_queue.a.arn, 1])", "[1, aws_sqs_queue.a.arn]"],
    ["one([])", "null"],
    ["one([aws_sqs_queue.a.arn])", "aws_sqs_queue.a.arn"],
    ["try(var.gone.x, aws_sqs_queue.a.arn)", "some(?, aws_sqs_queue.a.arn)"],
    ["try(local.pick.c.arn, aws_sqs_queue.a.arn)", "aws_sqs_queue.a.arn"],
    ["true ? 1 : aws_sqs_queue.a.arn", "?"],
    ['true ? "1" : aws_sqs_queue.a.arn', '"1"'],
    ["true ? aws_sqs_queue.a.arn : 1", "aws_sqs_queue.a.arn"],
    ["true ? [1, aws_sqs_queue.a.arn] : data.aws_region.now.x", "[?, aws_sqs_queue.a.arn]"],
    [
      "true ? { a = 1, b = aws_sqs_queue.a.arn } : data.aws_region.now.x",
      "{a: ?, b: aws_sqs_queue.a.arn}",
    ],
    [
      "tolist(toset([aws_sqs_queue.b.arn, aws_sqs_queue.a.arn]))[0]",
      "some(aws_sqs_queue.b.arn, aws_sqs_queue.a.arn)",
    ],
    ["toset([aws_sqs_queue.b.arn])[*]", "[aws_sqs_queue.b.arn]"],
    ["length(toset([aws_sqs_queue.b.arn, aws_sqs_queue.a.arn]))", "?!"],
    ["try(var.none ? 1 : 2, 3)", "some(some(1, 2), 3)"],
    ['core::upper("a")', '"A"'],
    ["jsondecode(jsonencode(aws_sqs_queue.a.arn))", "aws_sqs_queue.a.arn"],
    ['jsondecode(var.none ? jsonencode({ a = 1 }) : "x")', 'some({a: 1}, "x")'],
    ["jsonencode(aws_sqs_queue.a.policy).x", "some(json(aws_sqs_queue.a.policy))"],
    ['jsonencode({ a = 1 })["a"]', "some(json({a: 1}))"],
    ['"${aws_sqs_queue.a.arn}/x"["a"]', 'some(text(aws_sqs_queue.a.arn, "/x"))'],
    ['"${aws_sqs_queue.a.arn}/x".b', 'some(text(aws_sqs_queue.a.arn, "/x"))'],
    ["[1, 2].x", "?"],
    ["local.pick[*].a.arn", "[aws_sqs_queue.a.arn]"],
    ['aws_sqs_queue.each["x"][*].arn', '[aws_sqs_queue.each["x"].arn]'],
    [
      "aws_sqs_queue.each[*].x.arn",
      '[aws_sqs_queue.each["x"].x.arn, aws_sqs_queue.each["y"].x.arn]',
    ],
    ['"x"[*]', '["x"]'],
    ["null[*]", "[]"],
    ['1 < "a"', "?"],
    ['"a" < "b"', "?"],
    ["1 != 1", "false"],
    ["aws_sqs_queue.a.x == null", "?!"],
    ["{ (aws_sqs_queue.a.name) = 1 }", "some(some(1, ?!))"],
    ["{ a = 1 }[aws_sqs_queue.a.name]", "some(1, ?!)"],
    ["[1, 2][aws_sqs_queue.a.count]", "some(1, 2, ?!)"],
    ["[1, 2][5]", "?"],
    ['aws_sqs_queue.a["arn"]', "aws_sqs_queue.a.arn"],
    ['[for i, q in ["a", "b"] : "${i}${q}"]', '["0a", "1b"]'],
    ["[for q in { a = 1, b = 2 } : q if q > 1]", "[2]"],
    ['{ for i, q in ["a", "a"] : q => i... }', "{a: [0, 1]}"],
    ['{ for i, q in ["a", "b"] : q => i if var.none }', "{a: some(0), b: some(1)}"],
    ["[for data in [{ x = { y = 1 } }] : data.x.y]", "[1]"],
    ["[for ephemeral in [{ x = { y = 1 } }] : ephemeral.x.y]", "[1]"],
    ["[for each in [{ data = { x = { y = 1 } } }] : each.data.x.y]", "[1]"],
    ["[for var in [{ none = 1 }] : var.none]", "[1]"],
    ['aws_sqs_queue.each["x"]["arn"]', 'aws_sqs_queue.each["x"].arn'],
    ['aws_sqs_queue.a["arn"][*]', "[aws_sqs_queue.a.arn]"],
  ])("%s: %s", (expression, value) => {
    expect(evaluate(expression)).toBe(value);
  });
});

const ref = (name: string): Value =>
  valueOf({
    modules: { "": `${BLOCKS}output "result" {\n value = aws_sqs_queue.${name}\n}\n`, ...MODULES },
  });
const text = (value: string): Value => ({ type: "known", value });

describe("mentionsOf", () => {
  const names = (value: Value) =>
    mentionsOf(value).refs.map((each) => `${each.ref.block.name}${each.certain ? "" : "?"}`);
  const a = ref("a.arn");
  const b = ref("b.arn");

  it("names a block certainly unless it is one of several", () => {
    expect(names({ type: "list", items: [a, b, a] })).toEqual(["a", "b"]);
    expect(names({ type: "some", of: [a, text("x")] })).toEqual(["a"]);
    expect(names({ type: "some", of: [a, b] })).toEqual(["a?", "b?"]);
    expect(names({ type: "list", items: [{ type: "some", of: [a, b] }, a] })).toEqual(["a", "b?"]);
    expect(names({ type: "json", of: { type: "text", parts: [a, b] } })).toEqual(["a", "b"]);
  });

  it("names the locals that the plan does not describe, once each", () => {
    const local: Value = { type: "unknown", local: "local.x" };
    expect([
      ...mentionsOf({ type: "list", items: [local, { type: "some", of: [local] }] }).locals,
    ]).toEqual(["local.x"]);
  });
});

describe("valuesAt", () => {
  const at = (value: Value, path: string) => valuesAt(value, path).map(shown);
  const object = (entries: Record<string, Value>): Value => ({
    type: "object",
    entries: new Map(Object.entries(entries)),
  });
  it("goes into lists, some, and the JSON in a text", () => {
    const inner = object({ b: text("x") });
    expect(at(object({ a: { type: "list", items: [inner, inner] } }), "a.b")).toEqual([
      '"x"',
      '"x"',
    ]);
    expect(at(object({ a: { type: "some", of: [inner, text("y")] } }), "a.b")).toEqual([
      'some("x")',
    ]);
    expect(at(object({ a: { type: "some", of: [text("y")] } }), "a.b")).toEqual([]);
    expect(at(object({ a: text('{"b": ["c", null]}') }), "a.b")).toEqual(['["c", null]']);
    expect(at(object({ a: text("[1") }), "a.b")).toEqual([]);
    expect(at(object({ a: text("1") }), "a.b")).toEqual([]);
    expect(at(object({}), "a.b")).toEqual([]);
  });

  it("puts what is not known in the JSON of a text where it stands", () => {
    const parts = [text('{"b": "x-'), ref("a.arn"), text('/*", "c": '), ref("b.name"), text("}")];
    const value = object({ a: { type: "text", parts } });
    expect(at(value, "a.b")).toEqual([]);
    const quoted = object({ a: { type: "text", parts: [...parts.slice(0, 2), text('/*"}')] } });
    expect(at(quoted, "a.b")).toEqual(['text("x-", aws_sqs_queue.a.arn, "/*")']);
  });
});

describe("unplacedAt", () => {
  const at = (value: Value, path = "a.b.c") =>
    unplacedAt(value, path).map(([attribute, each]) => `${attribute}: ${shown(each)}`);
  const object = (entries: Record<string, Value>): Value => ({
    type: "object",
    entries: new Map(Object.entries(entries)),
  });
  const list = (...items: readonly Value[]): Value => ({ type: "list", items });
  const mentioned = (...of: readonly Value[]): Value => ({ type: "some", unplaced: true, of });
  const [x, y] = [ref("a.arn"), ref("b.arn")];

  it("is what the plan names in the attribute that the path goes through", () => {
    expect(at(object({ a: mentioned(x, list(y)) }))).toEqual([
      "a: aws_sqs_queue.a.arn",
      "a: aws_sqs_queue.b.arn",
    ]);
    expect(at(object({ a: list(object({ b: mentioned(x) })) }))).toEqual([
      "a.b: aws_sqs_queue.a.arn",
    ]);
    expect(at(object({ a: mentioned({ type: "some", of: [x] }) }))).toEqual([
      "a: aws_sqs_queue.a.arn",
    ]);
  });

  it("is not what has a place, at the path or beside it", () => {
    expect(at(object({ a: object({ b: object({ c: mentioned(x) }) }) }))).toEqual([]);
    expect(at(object({ a: mentioned(object({ b: object({ d: x }) })) }))).toEqual([]);
    expect(at(object({ other: mentioned(x) }))).toEqual([]);
  });

  it("is not what an expression of the .tf files gives", () => {
    expect(at(object({ a: x }))).toEqual([]);
    expect(at(object({ a: { type: "some", of: [x, list(y)] } }))).toEqual([]);
  });

  it("is an object as a whole when it does not have the key", () => {
    expect(at(object({ a: mentioned(object({ web: x })) }))).toHaveLength(1);
  });
});

describe("attributesOf", () => {
  it("gives each attribute with its dotted path, and a list of scalars as one", () => {
    const value = valueOf({
      modules: {
        "": 'output "result" {\n value = { a = [{ b = 1 }, { b = [2, 3] }], c = { d = "x" } }\n}\n',
      },
    });
    expect([...attributesOf(value)].map(([path, each]) => [path, shown(each)])).toEqual([
      ["a.b", "1"],
      ["a.b", "[2, 3]"],
      ["c.d", '"x"'],
    ]);
  });
});
