import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { HclError, parseExpression, parseHcl } from "../src/core/hcl.js";
import { expressionArb } from "./random-expressions.js";

/** The error of a text, as `<line>: <message>`. */
function errorOf(text: string): string {
  try {
    parseHcl(text);
  } catch (error) {
    if (error instanceof HclError) return `${error.line}: ${error.message}`;
    throw error;
  }
  return "no error";
}

/** Past the `"` that closes the one at `start`. */
function stringEnd(text: string, start: number): number {
  let at = start + 1;
  while (text[at] !== '"') {
    if (text[at] === "\\") at += 2;
    else if (text.startsWith("$${", at)) at += 3;
    else if (text.startsWith("${", at)) {
      let depth = 1;
      at += 2;
      while (depth > 0) {
        if (text[at] === '"') at = stringEnd(text, at);
        else {
          depth += text[at] === "{" ? 1 : text[at] === "}" ? -1 : 0;
          at++;
        }
      }
    } else at++;
  }
  return at + 1;
}

/**
 * An expression with a text of `blanks` after each comma and bracket that is in no string, and a
 * comment before each `=`.
 */
function spaced(expression: string, blanks: readonly string[]): string {
  let result = "";
  let next = 0;
  for (let at = 0; at < expression.length;) {
    const char = expression.charAt(at);
    if (char === '"') {
      const end = stringEnd(expression, at);
      result += expression.slice(at, end);
      at = end;
      continue;
    }
    if (expression.startsWith(" = ", at)) result += "/* = */";
    result += char;
    at++;
    if ("([,".includes(char)) result += blanks[next++ % blanks.length] ?? "";
  }
  return result;
}

describe("the HCL parser (PBT)", () => {
  it("INV-25: reads the same whatever blanks, newlines and comments are between the parts", () => {
    fc.assert(
      fc.property(
        expressionArb,
        fc.array(fc.constantFrom(" ", "\r\n", "\t", "/* , ) */", '# "\n', "// ]\n"), {
          minLength: 1,
          maxLength: 5,
        }),
        (expression, blanks) => {
          expect(parseExpression(spaced(expression, blanks))).toEqual(parseExpression(expression));
        },
      ),
    );
  });

  it("INV-25: reads any text, or fails with the line", () => {
    const tokens = [
      ..."{ } [ ] ( ) = => == ${ %{ } ~ , : ? . .. ... * [*] - ! && 1 a for in if else".split(" "),
      "endif",
      "null",
      "#",
      "//",
      "/*",
      "*/",
      "\\",
      '"',
      "é",
      "\uD800",
      "$${",
      "\n",
      " ",
      "<<EOT\n",
      "<<-EOT\n",
      "\nEOT\n",
    ];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...tokens), { maxLength: 30 }), (all) => {
        expect(errorOf(all.join(""))).toMatch(/^(?:no error|\d+: .+)$/);
      }),
      { numRuns: 1000 },
    );
  });
});
