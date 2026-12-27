import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { jsonOf } from "../src/core/index.js";
import { jsonProblem } from "../src/core/errors.js";

const problemOf = (text: string): string | undefined => {
  try {
    jsonOf(text);
    return undefined;
  } catch (error) {
    return jsonProblem(error);
  }
};

describe("jsonProblem", () => {
  it("INV-6: says where a plan stops being JSON with none of its text", () => {
    const plan = JSON.stringify({
      variables: { db_password: { value: "hunter2" }, n: { value: 1 } },
    });
    const broken = fc
      .tuple(
        fc.nat(plan.length - 1),
        fc.nat(3),
        fc.oneof(
          fc.string({ maxLength: 3 }),
          fc.constantFrom('"', "}", "\n", "at position 1 (line"),
        ),
      )
      .map(([at, cut, put]) => plan.slice(0, at) + put + plan.slice(at + cut));
    fc.assert(
      fc.property(broken, (text) => {
        expect(problemOf(text) ?? "it ends too early").toMatch(
          /^(?:it ends too early|a character that JSON does not allow|line \d+, column \d+)$/,
        );
      }),
    );
  });

  it("says the line and the column, or that the text ends, when the parser does", () => {
    expect(problemOf('{\n  "a": 1\n  "b": 2 }')).toBe("line 3, column 3");
    expect(problemOf(`{${"\n".repeat(11)}"a": 1${" ".repeat(9)}"b": 2 }`)).toBe(
      "line 12, column 16",
    );
    expect(problemOf('{"a":')).toBe("it ends too early");
    expect(problemOf("")).toBe("it ends too early");
    expect(problemOf('{"a":}hunter2')).toBe("a character that JSON does not allow");
  });
});
