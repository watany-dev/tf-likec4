import { describe, expect, it } from "vite-plus/test";
import { parseExpression } from "../src/core/hcl.js";
import type { Expr } from "../src/core/hcl.js";
import { asSet, clash, convert, sameTypes, taken, unify } from "../src/core/types.js";
import { known, MISSING, objectOf, textValue, tuple, UNKNOWN } from "../src/core/value.js";
import type { Scalar, Value } from "../src/core/value.js";

/**
 * Values with their types. What Terraform makes of the known ones is in `terraform-values.json`; here are
 * the parts that no expression shows, such as what stays unknown and why.
 */

type Given = Value | Scalar;
const of = (given: Given): Value =>
  typeof given === "object" && given !== null ? given : known(given);
const entriesOf = (given: Readonly<Record<string, Given>>) =>
  new Map(Object.entries(given).map(([key, each]) => [key, of(each)]));

const t = (...items: readonly Given[]): Value => tuple(items.map(of));
const l = (...items: readonly Given[]): Value => ({
  type: "list",
  kind: "list",
  items: items.map(of),
});
const s = (...items: readonly Given[]): Value => ({ ...l(...items), kind: "set" }) as Value;
const u = (...items: readonly Given[]): Value => ({ type: "list", items: items.map(of) });
const o = (given: Readonly<Record<string, Given>>): Value => objectOf(entriesOf(given));
const m = (given: Readonly<Record<string, Given>>): Value => ({
  type: "object",
  kind: "map",
  entries: entriesOf(given),
});
const w = (given: Readonly<Record<string, Given>>): Value => ({
  type: "object",
  entries: entriesOf(given),
});
/** Text that only AWS knows a part of, and the JSON of something like it. */
const TEXT = textValue([known("arn:"), UNKNOWN]);
const JSON_TEXT: Value = { type: "json", of: tuple([UNKNOWN]) };

const SIGNS = { tuple: "t", list: "l", set: "s", object: "o", map: "m" };

/** The value with its types: `t[1, "a"]` is a tuple, `?[1]` a list of no certain kind, `~` one of no certain order. */
function show(value: Value): string {
  switch (value.type) {
    case "known":
      return JSON.stringify(value.value);
    case "list":
      return (
        `${value.kind ? SIGNS[value.kind] : "?"}${value.unordered === true ? "~" : ""}` +
        `[${value.items.map(show).join(", ")}]`
      );
    case "object":
      return (
        `${value.kind ? SIGNS[value.kind] : "?"}` +
        `{${[...value.entries].map(([key, each]) => `${key}: ${show(each)}`).join(", ")}}`
      );
    case "unknown":
      return value.missing === true ? "fails" : "?";
    case "some":
      return `some(${value.of.map(show).join(", ")})`;
    case "text":
    case "json":
    case "ref":
    case "module":
      return value.type;
  }
}
const shown = (values: readonly Value[]) => values.map(show).join(" | ");

describe("unify", () => {
  it.each([
    ["one value", [1], "1"],
    ["null beside a number", [1, null], "1 | null"],
    ["numbers", [1, 2], "1 | 2"],
    ["a number beside text", [1, "a", true, null], '"1" | "a" | "true" | null'],
    ["a number beside text of a part that is not known", [1, TEXT], '"1" | text'],
    ["a number beside the JSON of something", [1, JSON_TEXT], '"1" | json'],
    ["a number beside nothing that is known", [1, "a", UNKNOWN], '"1" | "a" | ?'],
    ["numbers beside nothing that is known", [1, UNKNOWN], "? | ?"],
    ["a list beside nothing that is known", [t(1, "a"), UNKNOWN], '?[?, "a"] | ?'],
    [
      "an object beside nothing that is known",
      [o({ a: 1, b: "x" }), UNKNOWN],
      '?{a: ?, b: "x"} | ?',
    ],
    ["a list and an object", [t(1), o({ a: 1 })], "?[?] | ?{a: ?}"],
    ["tuples of one length, item by item", [t(1, 2), t("a", 3)], 't["1", 2] | t["a", 3]'],
    ["tuples of two lengths, as lists", [t(1), t("a", 3)], 'l["1"] | l["a", "3"]'],
    ["a tuple beside a list", [t(1), l("a")], 'l["1"] | l["a"]'],
    ["a tuple beside an empty list, which has a type", [t(1), l()], "l[?] | l[]"],
    ["an empty tuple beside a list", [t(), l(1)], "l[] | l[1]"],
    ["lists of which none is empty", [l(1), l(2)], "l[1] | l[2]"],
    ["empty tuples", [t(), t(1)], "l[] | l[1]"],
    ["lists of no certain kind", [u(1), l(2)], "?[?] | ?[?]"],
    ["sets", [s(2, 10), s("a")], 's["10", "2"] | s["a"]'],
    ["a set beside a tuple of the same items", [s("a"), t("b", "a")], 's["a"] | s["a", "b"]'],
    ["a set beside text of a part that is not known", [s(TEXT), t("b")], 's[text] | s["b"]'],
    ["a set beside a list and a tuple", [s("a"), l("b"), t("c")], 'l["a"] | l["b"] | l["c"]'],
    ["a set of numbers beside text", [s(7), t("7", "x7", "true")], '?~[?] | ?~[?, "x7", ?]'],
    ["a set beside nothing that is known", [s("a", "-1.5"), t(UNKNOWN)], '?~["a", ?] | ?~[?]'],
    [
      "objects, attribute by attribute",
      [o({ a: 1, b: 2 }), o({ b: "x", a: 3 })],
      'o{a: 1, b: "2"} | o{b: "x", a: 3}',
    ],
    ["objects of other attributes, as maps", [o({ a: 1 }), o({ b: "x" })], 'm{a: "1"} | m{b: "x"}'],
    ["an object beside a map", [o({ a: 1 }), m({ a: "x" })], 'm{a: "1"} | m{a: "x"}'],
    ["an object beside an empty map", [o({ a: 1 }), m({})], "m{a: ?} | m{}"],
    ["maps of which none is empty", [m({ a: 1 }), m({ a: 2 })], "m{a: 1} | m{a: 2}"],
    ["an empty object beside a map", [o({}), m({ a: 1 })], "m{} | m{a: 1}"],
    ["objects of no certain kind", [w({ a: 1 }), o({ a: 2 })], "?{a: ?} | ?{a: ?}"],
  ] satisfies readonly (readonly [string, readonly Given[], string])[])(
    "%s",
    (_, given, expected) => {
      expect(shown(unify(given.map(of)))).toBe(expected);
    },
  );
});

describe("clash", () => {
  it.each([
    ["text and a list", ["a", t("a")], true],
    ["text of a part that is not known, and a list", [TEXT, t("a")], true],
    ["the JSON of something, and a list", [JSON_TEXT, t("a")], true],
    ["a list and an object", [t(), o({})], true],
    ["a number and a boolean", [1, true], true],
    ["a number and a boolean beside text", [1, true, "a"], false],
    ["a number and a boolean beside nothing that is known", [1, true, UNKNOWN], false],
    ["null and a list", [null, t("a")], false],
    ["nothing that is known and a list", ["a", t("a"), UNKNOWN], false],
    ["tuples whose items clash", [t(1, "a"), t(1, t("a"))], true],
    ["tuples whose items clash only across the places", [t(1, t("a")), t(2, t("b"))], false],
    ["a tuple beside a list with items that clash", [t(1, t("a")), l(l("b"), l("b"))], true],
    ["tuples of two lengths whose items clash", [t("a"), t("a", t("b"))], true],
    ["a tuple beside a list that has no items to tell", [t("a", t("b")), l()], false],
    ["a tuple beside an empty one", [t("a", t("b")), t()], true],
    ["lists of no certain kind", [u("a"), t(t("b"))], false],
    ["objects whose attributes clash", [o({ a: "x" }), o({ a: t() })], true],
    ["objects whose attributes do not", [o({ a: "x", b: t() }), o({ b: t(), a: "y" })], false],
    ["objects of other attributes that clash", [o({ a: "x" }), o({ b: t() })], true],
    ["an object beside a map of items that clash", [o({ a: "x" }), m({ a: t() })], true],
    ["an object beside a map that has no items to tell", [o({ a: "x", b: t() }), m({})], false],
    ["objects of no certain kind", [w({ a: "x" }), o({ a: t() })], false],
  ] satisfies readonly (readonly [string, readonly Given[], boolean])[])(
    "%s: %#",
    (_, given, expected) => {
      expect(clash(given.map(of))).toBe(expected);
    },
  );
});

describe("taken", () => {
  it.each([
    ["the other known", [1], t("a"), 't["1"]'],
    ["the other failing", [1, "a"], MISSING, '?[?, "a"]'],
    ["the other with text of a part that is not known", [1, "b"], t(TEXT, "a"), 't[?, "b"]'],
    ["the other with it in a place that changes nothing", [1, "b"], t(2, TEXT), 't[1, "b"]'],
    ["the other of another length", [1, "b"], t(TEXT), '?[?, "b"]'],
    ["the other known and of no type with it", [1], known("a"), "some(t[1])"],
    ["the other of no type with it, which can fail", [1], TEXT, "some(t[1])"],
  ] satisfies readonly (readonly [string, readonly Given[], Value, string])[])(
    "a tuple, %s",
    (_, items, other, expected) => {
      expect(show(taken(t(...items), other))).toBe(expected);
    },
  );

  it.each([
    ["an object of the same attributes", o({ a: 1, b: 2 }), o({ a: TEXT, b: 3 }), "o{a: ?, b: 2}"],
    ["an object of others", o({ a: 1, b: "x" }), o({ c: TEXT }), '?{a: ?, b: "x"}'],
    ["a map", m({ a: 1 }), m({ b: TEXT }), "m{a: ?}"],
    ["a set, which stays in its order", s("a", "b"), s(TEXT), 's["a", "b"]'],
    ["a set that has fewer items as text", s(1, "1"), s(TEXT), '?[?, "1"]'],
    ["a number", known(1), TEXT, "?"],
    ["text", known("a"), TEXT, '"a"'],
    ["null", known(null), TEXT, "null"],
  ])("%s", (_, value, other, expected) => {
    expect(show(taken(value, other))).toBe(expected);
  });
});

describe("asSet", () => {
  it.each([
    ["numbers", [10, 9, 10], "s[9, 10]"],
    ["text", ["10", "9", "B", "a"], 's["10", "9", "B", "a"]'],
    ["a number among text", ["b", 10, 9], 's[10, 9, "b"]'],
    ["text of a part that is not known", [TEXT, "a"], 's~[text, "a"]'],
    ["null", [null, "a"], 's~[null, "a"]'],
    ["one item that is not known", [UNKNOWN], "s[?]"],
  ] satisfies readonly (readonly [string, readonly Given[], string])[])(
    "%s",
    (_, given, expected) => {
      expect(show(asSet(given.map(of)))).toBe(expected);
    },
  );
});

describe("convert", () => {
  /** The defaults and the attribute names in the types here. */
  const evaluate = (expression: Expr): Value => {
    if (expression.type === "literal") return known(expression.value);
    if (expression.type === "variable") return known(expression.name);
    return UNKNOWN;
  };

  it.each([
    ["any", t(1, "a"), 't[1, "a"]'],
    ["string", 1, '"1"'],
    ["string", true, '"true"'],
    ["string", TEXT, "text"],
    ["string", null, "null"],
    ["string", UNKNOWN, "?"],
    ["string", t(1), "?[?]"],
    ['"string"', 1, '"1"'],
    ["bool", "true", "true"],
    ["bool", "false", "false"],
    ["bool", "yes", '"yes"'],
    ["bool", TEXT, "text"],
    ["bool", 1, "?"],
    ["number", "8080", "8080"],
    ["number", "-1.25", "-1.25"],
    ["number", "1.25e1", '"1.25e1"'],
    ["number", "x1", '"x1"'],
    ["number", TEXT, "text"],
    ["number", "true", '"true"'],
    ["number", true, "?"],
    ["number", 2, "2"],
    ["list(string)", t(1, "a"), 'l["1", "a"]'],
    ["list(any)", t(1, "a"), 'l["1", "a"]'],
    ["list(any)", t(1, 2), "l[1, 2]"],
    ["list(bool)", t("true"), "l[true]"],
    ["list", t(1, "a"), 'l["1", "a"]'],
    ["list(string)", o({ a: 1 }), "?{a: ?}"],
    ["set(string)", t("b", 1, "b"), 's["1", "b"]'],
    ["set(number)", t("10", 9), "s[9, 10]"],
    ["set(string)", s("b"), 's["b"]'],
    ["map(string)", o({ a: 1, b: true }), 'm{a: "1", b: "true"}'],
    ["map(any)", o({ a: 1, b: "x" }), 'm{a: "1", b: "x"}'],
    ["map", o({ a: 1, b: "x" }), 'm{a: "1", b: "x"}'],
    ["map(string)", t(1), "?[?]"],
    ["tuple([string, bool])", t(1, "true"), 't["1", true]'],
    ["tuple([string, bool])", t(1), "?[?]"],
    ["tuple([string])", o({ a: 1 }), "?{a: ?}"],
    ["list([string])", t(1, 2), "l[?, ?]"],
    ["object({ a = string, b = number })", o({ b: "2", a: 1, c: 3 }), 'o{a: "1", b: 2}'],
    ["object({ a = string })", o({}), "o{a: ?}"],
    ["object({ a = optional(string) })", o({}), "o{a: null}"],
    ["object({ a = optional(string) })", o({ a: 1 }), 'o{a: "1"}'],
    ["object({ a = optional(string) })", o({ a: null }), "o{a: null}"],
    ["object({ a = optional(string, 5) })", o({}), 'o{a: "5"}'],
    ["object({ a = optional(string, 5) })", o({ a: null }), 'o{a: "5"}'],
    ["object({ a = optional(string, 5) })", o({ a: 6 }), 'o{a: "6"}'],
    ["object({ a = list(string) })", o({ a: t(1) }), 'o{a: l["1"]}'],
    ["object({ a = string })", t(1), "?[?]"],
    ["map({ a = string })", o({ a: 1 }), "m{a: ?}"],
    ["list(object({ a = string }))", t(o({ a: 1 })), 'l[o{a: "1"}]'],
    ["[string]", t(1), "?[?]"],
  ] satisfies readonly (readonly [string, Given, string])[])("%s: %#", (type, given, expected) => {
    expect(show(convert(of(given), parseExpression(type), evaluate))).toBe(expected);
  });

  it("leaves a value of no type as it is", () => {
    expect(show(convert(t(1), undefined, evaluate))).toBe("t[1]");
  });
});

describe("sameTypes", () => {
  it.each([
    ["scalars", 1, "a", true],
    ["tuples", t(1), t(2), true],
    ["a tuple and a list", t(1), l(1), false],
    ["lists of no certain kind", u(1), u(1), false],
    ["tuples of a tuple and a list", t(1, t()), t(1, l()), false],
    ["tuples of two lengths", t(t()), t(l(), 1), true],
    ["objects", o({ a: 1 }), o({ a: 2 }), true],
    ["an object and a map", o({ a: 1 }), m({ a: 1 }), false],
    ["objects of no certain kind", w({}), w({}), false],
    ["objects with a tuple and a list", o({ b: 1, a: t() }), o({ b: 1, a: l() }), false],
    ["objects of other attributes", o({ a: t() }), o({ b: l() }), true],
    ["an object and text", o({ a: 1 }), "a", true],
    ["a list and text", u(1), "a", true],
    ["text and a list", "a", u(1), true],
  ] satisfies readonly (readonly [string, Given, Given, boolean])[])("%s", (_, a, b, expected) => {
    expect(sameTypes(of(a), of(b))).toBe(expected);
  });
});
