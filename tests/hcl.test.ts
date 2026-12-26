import { describe, expect, it } from "vite-plus/test";
import { HclError, parseExpression, parseHcl } from "../src/core/hcl.js";
import type { Expr } from "../src/core/hcl.js";

const value = (each: string | number | boolean | null): Expr => ({ type: "literal", value: each });
const variable = (name: string): Expr => ({ type: "variable", name });
const attribute = (of: Expr, name: string): Expr => ({ type: "attribute", of, name });

/** The error of a text, as `<line>: <message>`. */
function errorOf(text: string, parse: (text: string) => unknown = parseHcl): string {
  try {
    parse(text);
  } catch (error) {
    if (error instanceof HclError) return `${error.line}: ${error.message}`;
    throw error;
  }
  return "no error";
}

describe("parseHcl", () => {
  it("reads arguments and blocks", () => {
    const body = parseHcl(
      '\uFEFF# a comment\nresource "aws_sqs_queue" jobs { name = "jobs" }\r\n\n' +
        'locals {\n  a = 1 // one\n  b = [\n    2,\n  ] /* two\n */\n}\nempty "x" {}',
    );
    expect(body.attributes.size).toBe(0);
    expect(body.blocks.map(({ type, labels }) => [type, labels])).toEqual([
      ["resource", ["aws_sqs_queue", "jobs"]],
      ["locals", []],
      ["empty", ["x"]],
    ]);
    expect([...(body.blocks[0]?.body.attributes ?? [])]).toEqual([["name", value("jobs")]]);
    expect([...(body.blocks[1]?.body.attributes ?? [])]).toEqual([
      ["a", value(1)],
      ["b", { type: "list", items: [value(2)] }],
    ]);
  });

  it("reads nested blocks, and an argument with the name of a keyword", () => {
    const { blocks } = parseHcl("a {\n  b {\n    for = 1\n    in = null\n  }\n  b {}\n}\n");
    expect(blocks[0]?.body.blocks.map(({ type, body }) => [type, [...body.attributes]])).toEqual([
      [
        "b",
        [
          ["for", value(1)],
          ["in", value(null)],
        ],
      ],
      ["b", []],
    ]);
  });

  it.each([
    ["a = 1\na = 2", "2: a is set twice"],
    ["a = 1 b = 2", "1: expected a new line"],
    ["a {\n  b = 1\n", "3: expected a name"],
    ["}", "1: expected a name"],
    ["a = ", "1: expected an expression"],
    ["a = 1 +", "1: expected an expression"],
    ["a = (1", '1: expected ")"'],
    ["a = [1 2]", '1: expected "]"'],
    ["a = f(1 2)", '1: expected ")"'],
    ["a = { b = 1 c = 2 }", '1: expected ","'],
    ["a = { b 1 }", '1: expected ":"'],
    ["a = b[1", '1: expected "]"'],
    ["a = b[*", '1: expected "]"'],
    ["a = b.", "1: expected a name"],
    ["a = c ? 1", '1: expected ":"'],
    ["a = [for x of y : x]", '1: expected "in"'],
    ["a = { for x in y : x }", '1: expected "=>"'],
    ['a = "b', "1: the string has no end"],
    ['a = "b\nc"', "1: the string has no end"],
    ['a = "\\q"', "1: unknown escape"],
    ['a = "\\UFFFFFFFF"', "1: no such character"],
    ['a = "${b"', '1: expected "}"'],
    ['a = "%{ while }"', "1: unknown template directive"],
    ['a = "%{ for x y }"', '1: expected "in"'],
    ["a = <<EOT\nb\n", "3: the heredoc has no EOT"],
    ["a = <<\n", "1: expected a heredoc"],
    ['a "b${c}" {}', "1: a label is no template"],
    [`a = ${"(".repeat(300)}1${")".repeat(300)}`, "1: nested too deeply"],
    [`a = ${"-".repeat(300)}1`, "1: nested too deeply"],
    ["a = 1 @", "1: expected a new line"],
  ])("%s: %s", (text, message) => {
    expect(errorOf(text)).toBe(message);
  });
});

describe("parseExpression", () => {
  it.each<[string, Expr]>([
    ["aws_s3_bucket.a.arn", attribute(attribute(variable("aws_s3_bucket"), "a"), "arn")],
    [
      "a.b[0].c",
      attribute({ type: "index", of: attribute(variable("a"), "b"), key: value(0) }, "c"),
    ],
    ['a["x"]', { type: "index", of: variable("a"), key: value("x") }],
    ["a.0", { type: "index", of: variable("a"), key: value(0) }],
    [
      "a[*].b.c",
      {
        type: "splat",
        of: variable("a"),
        each: attribute(attribute(variable("*"), "b"), "c"),
      },
    ],
    [
      "a.*.b[0]",
      {
        type: "index",
        of: { type: "splat", of: variable("a"), each: attribute(variable("*"), "b") },
        key: value(0),
      },
    ],
    ["provider::x::f(1)", { type: "call", name: "provider::x::f", args: [value(1)] }],
    [
      "f(a, b...)",
      {
        type: "call",
        name: "f",
        args: [variable("a"), { type: "call", name: "...", args: [variable("b")] }],
      },
    ],
    ["f(a, b..., )", parseExpression("f(a, b...)")],
    ["\n a \n", variable("a")],
    ["truest", variable("truest")],
    [
      "[for k, v in a : v if k]",
      {
        type: "for",
        key: "k",
        value: "v",
        in: variable("a"),
        keyed: undefined,
        each: variable("v"),
        grouped: false,
        where: variable("k"),
      },
    ],
    [
      "{\n  for v in a : v => 1...\n}",
      {
        type: "for",
        key: undefined,
        value: "v",
        in: variable("a"),
        keyed: variable("v"),
        each: value(1),
        grouped: true,
        where: undefined,
      },
    ],
    [
      '"%{ if a ~}  x %{ else }y%{ endif }%{ for i, z in b }${z}%{ endfor }"',
      {
        type: "directive",
        parts: [variable("a"), value("x "), value("y"), variable("b"), variable("z")],
        names: ["i", "z"],
      },
    ],
    ['"${a}"', variable("a")],
    ["<<EOT\n${a}\nEOT\n", { type: "template", parts: [variable("a"), value("\n")] }],
  ])("%s", (text, expression) => {
    expect(parseExpression(text)).toEqual(expression);
  });

  it("reads nothing after the expression", () => {
    expect(errorOf("a b", parseExpression)).toBe("1: expected the end of the expression");
    expect(errorOf("", parseExpression)).toBe("1: expected an expression");
  });

  it("gives an object the keys that a name alone is, and those of an expression", () => {
    expect(parseExpression('{ a = 1, (b) = 2, "c" = 3, d.e = 4, f : 5 }')).toEqual({
      type: "object",
      entries: [
        [value("a"), value(1)],
        [variable("b"), value(2)],
        [value("c"), value(3)],
        [attribute(variable("d"), "e"), value(4)],
        [value("f"), value(5)],
      ],
    });
  });
});
