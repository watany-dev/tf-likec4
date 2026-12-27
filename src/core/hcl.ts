import { must } from "./must.js";
import { trimEnd, trimStart } from "./white-space.js";

/** An expression of the Terraform language, or what the plan JSON says about one. */
export type Expr =
  | { readonly type: "literal"; readonly value: string | number | boolean | null }
  | { readonly type: "template"; readonly parts: readonly Expr[] }
  /**
   * A template with `%{ if }` or `%{ for }`: all that the text may hold, and what decides it. `names`
   * are those that its `for`s give their items.
   */
  | {
      readonly type: "directive";
      readonly parts: readonly Expr[];
      readonly names: readonly string[];
    }
  | { readonly type: "variable"; readonly name: string }
  | { readonly type: "attribute"; readonly of: Expr; readonly name: string }
  | { readonly type: "index"; readonly of: Expr; readonly key: Expr }
  /** `of[*]` or `of.*`, then `each` applied to every item, which it names with `SPLAT_ITEM`. */
  | { readonly type: "splat"; readonly of: Expr; readonly each: Expr }
  | { readonly type: "call"; readonly name: string; readonly args: readonly Expr[] }
  | { readonly type: "list"; readonly items: readonly Expr[] }
  | { readonly type: "object"; readonly entries: readonly (readonly [key: Expr, value: Expr])[] }
  | {
      readonly type: "for";
      readonly key: string | undefined;
      readonly value: string;
      readonly in: Expr;
      /** Absent for a list. */
      readonly keyed: Expr | undefined;
      readonly each: Expr;
      readonly grouped: boolean;
      readonly where: Expr | undefined;
    }
  | {
      readonly type: "conditional";
      readonly if: Expr;
      readonly yes: Expr;
      readonly no: Expr;
    }
  | { readonly type: "unary"; readonly operator: "!" | "-"; readonly of: Expr }
  | {
      readonly type: "binary";
      readonly operator: BinaryOperator;
      readonly left: Expr;
      readonly right: Expr;
    }
  /** Some expression over `refs`: all that the plan JSON tells, with its value if none of them changes that. */
  | {
      readonly type: "mentions";
      readonly refs: readonly Expr[];
      readonly value?: Expr | undefined;
    };

export type BinaryOperator =
  | "||"
  | "&&"
  | "=="
  | "!="
  | "<="
  | ">="
  | "<"
  | ">"
  | "+"
  | "-"
  | "*"
  | "/"
  | "%";

/** The name that `each` of a splat gives the item; no identifier of the language. */
export const SPLAT_ITEM = "*";

export interface Block {
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: Body;
}

export interface Body {
  readonly attributes: ReadonlyMap<string, Expr>;
  readonly blocks: readonly Block[];
}

export class HclError extends Error {
  override readonly name = "HclError";
  readonly line: number;

  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

/** By how tightly they bind, loosest first. */
const BINARY: readonly (readonly BinaryOperator[])[] = [
  ["||"],
  ["&&"],
  ["==", "!="],
  ["<=", ">=", "<", ">"],
  ["+", "-"],
  ["*", "/", "%"],
];

const IDENTIFIER = /[\p{ID_Start}_][\p{ID_Continue}-]*/uy;
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const HEREDOC = /<<(-?)([\p{ID_Start}_][\p{ID_Continue}-]*)\r?\n/uy;
const BLANK = /(?:[ \t\r\uFEFF]|(?:#|\/\/)[^\n]*|\/\*[^]*?\*\/)+/y;
const BLANK_LINES = /(?:[ \t\r\n\uFEFF]|(?:#|\/\/)[^\n]*|\/\*[^]*?\*\/)+/y;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t" };

/** Deeper than any configuration by hand, and shallow enough for the stack of every caller. */
const MAX_DEPTH = 200;

type Literal = Extract<Expr, { type: "literal" }>;

/** A part of a template: text, an expression in it, or null for a directive that has none. */
type Part = string | Expr | null;

const isLine = (part: Part): part is string => typeof part === "string" && part.endsWith("\n");

const text = (value: string): Literal => ({ type: "literal", value });

/** A recursive descent parser that reads characters, as a template and an expression nest in each other. */
class Parser {
  private at = 0;
  private depth = 0;
  private readonly source: string;
  /** Whether a newline is blank: inside parentheses and brackets, but not in a body or an object. */
  private spansLines = false;

  constructor(source: string) {
    this.source = source;
  }

  private fail(message: string): never {
    throw new HclError(message, this.source.slice(0, this.at).split("\n").length);
  }

  private match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source);
    if (found !== null) this.at += found[0].length;
    return found;
  }

  private blank(): void {
    this.match(this.spansLines ? BLANK_LINES : BLANK);
  }

  private peek(token: string): boolean {
    return this.source.startsWith(token, this.at);
  }

  private take(token: string): boolean {
    this.blank();
    if (!this.peek(token)) return false;
    this.at += token.length;
    return true;
  }

  private expect(token: string): void {
    if (!this.take(token)) this.fail(`expected ${JSON.stringify(token)}`);
  }

  private identifier(): string {
    this.blank();
    return this.match(IDENTIFIER)?.[0] ?? this.fail("expected a name");
  }

  /** Takes the word, not a longer name that starts with it. */
  private word(word: string): boolean {
    this.blank();
    const start = this.at;
    if (this.match(IDENTIFIER)?.[0] === word) return true;
    this.at = start;
    return false;
  }

  private within<T>(spansLines: boolean, read: () => T): T {
    const before = this.spansLines;
    this.spansLines = spansLines;
    if (++this.depth > MAX_DEPTH) this.fail("nested too deeply");
    const result = read();
    this.depth--;
    this.spansLines = before;
    return result;
  }

  file(): Body {
    const body = this.body(false);
    if (this.at < this.source.length) this.fail("expected an argument or a block");
    return body;
  }

  /** Reads to the end of the text, or to the `}` that closes the block. */
  private body(nested: boolean): Body {
    const attributes = new Map<string, Expr>();
    const blocks: Block[] = [];
    for (;;) {
      this.match(BLANK_LINES);
      if (nested ? this.take("}") : this.at >= this.source.length) return { attributes, blocks };
      const name = this.identifier();
      this.blank();
      if (this.peek("=") && !this.peek("==")) {
        this.at++;
        if (attributes.has(name)) this.fail(`${name} is set twice`);
        attributes.set(name, this.expression());
      } else {
        const labels: string[] = [];
        while (!this.take("{")) labels.push(this.peek('"') ? this.label() : this.identifier());
        blocks.push({
          type: name,
          labels,
          body: this.within(false, () => this.body(true)),
        });
      }
      this.blank();
      if (!(nested && this.peek("}")) && this.at < this.source.length && !this.peek("\n"))
        this.fail("expected a new line");
    }
  }

  private label(): string {
    const label = this.quoted();
    return label.type === "literal" ? String(label.value) : this.fail("a label is no template");
  }

  /** One whole expression, with nothing after it. */
  only(): Expr {
    const expression = this.within(true, () => {
      const read = this.expression();
      this.blank();
      return read;
    });
    if (this.at < this.source.length) this.fail("expected the end of the expression");
    return expression;
  }

  private expression(): Expr {
    return this.within(this.spansLines, () => {
      const condition = this.binary(0);
      if (!this.take("?")) return condition;
      const yes = this.expression();
      this.expect(":");
      return { type: "conditional", if: condition, yes, no: this.expression() };
    });
  }

  private binary(level: number): Expr {
    const operators = BINARY[level];
    if (operators === undefined) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      this.blank();
      const operator = operators.find((each) => this.peek(each));
      if (operator === undefined) return left;
      this.at += operator.length;
      left = { type: "binary", operator, left, right: this.binary(level + 1) };
    }
  }

  private unary(): Expr {
    const operator = (["!", "-"] as const).find((each) => this.take(each));
    return operator === undefined
      ? this.steps(this.term())
      : { type: "unary", operator, of: this.within(this.spansLines, () => this.unary()) };
  }

  private steps(start: Expr): Expr {
    let of = start;
    for (;;) {
      this.blank();
      if (this.peek("...")) return of;
      if (this.take(".")) {
        if (this.take("*")) return this.splat(of, false);
        const legacy = this.match(/\d+/y);
        of =
          legacy === null
            ? { type: "attribute", of, name: this.identifier() }
            : { type: "index", of, key: { type: "literal", value: Number(legacy[0]) } };
      } else if (this.take("[")) {
        const full = this.within(true, () => {
          if (this.take("*")) {
            this.expect("]");
            return undefined;
          }
          const key = this.expression();
          this.expect("]");
          return key;
        });
        if (full === undefined) return this.splat(of, true);
        of = { type: "index", of, key: full };
      } else return of;
    }
  }

  /** What follows a splat applies to each item: every step after `[*]`, and the attributes after `.*`. */
  private splat(of: Expr, full: boolean): Expr {
    const item: Expr = { type: "variable", name: SPLAT_ITEM };
    if (full) return { type: "splat", of, each: this.steps(item) };
    let each: Expr = item;
    while (this.take(".")) each = { type: "attribute", of: each, name: this.identifier() };
    return this.steps({ type: "splat", of, each });
  }

  private term(): Expr {
    this.blank();
    if (this.peek('"')) return this.quoted();
    if (this.peek("<<")) return this.heredoc();
    if (this.take("("))
      return this.within(true, () => {
        const inner = this.expression();
        this.expect(")");
        return inner;
      });
    if (this.take("[")) return this.within(true, () => this.list());
    if (this.take("{")) return this.within(false, () => this.object());
    const number = this.match(NUMBER);
    if (number !== null) return { type: "literal", value: Number(number[0]) };
    let name = this.match(IDENTIFIER)?.[0] ?? this.fail("expected an expression");
    while (this.peek("::")) {
      this.at += 2;
      name += `::${this.identifier()}`;
    }
    if (this.take("(")) return this.within(true, () => this.call(name));
    if (name === "true" || name === "false") return { type: "literal", value: name === "true" };
    if (name === "null") return { type: "literal", value: null };
    return { type: "variable", name };
  }

  private call(name: string): Expr {
    const args: Expr[] = [];
    while (!this.take(")")) {
      const arg = this.expression();
      if (this.take("...")) {
        // The items of the last argument are arguments of their own, how many only a value tells.
        args.push({ type: "call", name: "...", args: [arg] });
        this.take(",");
        this.expect(")");
        break;
      }
      args.push(arg);
      if (!this.take(",")) {
        this.expect(")");
        break;
      }
    }
    return { type: "call", name, args };
  }

  private list(): Expr {
    if (this.word("for")) return this.comprehension("]");
    const items: Expr[] = [];
    while (!this.take("]")) {
      items.push(this.expression());
      if (!this.take(",")) {
        this.expect("]");
        break;
      }
    }
    return { type: "list", items };
  }

  private object(): Expr {
    this.match(BLANK_LINES);
    if (this.word("for")) {
      this.spansLines = true;
      return this.comprehension("}");
    }
    const entries: (readonly [Expr, Expr])[] = [];
    for (;;) {
      this.match(BLANK_LINES);
      if (this.take("}")) return { type: "object", entries };
      const key = this.key();
      if (!this.take("=")) this.expect(":");
      entries.push([key, this.expression()]);
      this.blank();
      if (!this.take(",") && !this.peek("\n") && !this.peek("}")) this.fail('expected ","');
    }
  }

  private comprehension(close: "]" | "}"): Expr {
    const first = this.identifier();
    const second = this.take(",") ? this.identifier() : undefined;
    if (!this.word("in")) this.fail('expected "in"');
    const items = this.expression();
    this.expect(":");
    let each = this.expression();
    let keyed: Expr | undefined;
    if (close === "}") {
      this.expect("=>");
      keyed = each;
      each = this.expression();
    }
    const grouped = this.take("...");
    const where = this.word("if") ? this.expression() : undefined;
    this.expect(close);
    return {
      type: "for",
      key: second === undefined ? undefined : first,
      value: second ?? first,
      in: items,
      keyed,
      each,
      grouped,
      where,
    };
  }

  /** A name alone is the key itself; in parentheses it is a variable. */
  private key(): Expr {
    const start = this.at;
    const name = this.match(IDENTIFIER);
    this.blank();
    if (name !== null && this.match(/(?==[^=>]|:[^:])/y) !== null) return text(name[0]);
    this.at = start;
    return this.expression();
  }

  private quoted(): Expr {
    this.at++;
    return this.template(() => {
      if (this.peek("\n") || this.at >= this.source.length) this.fail("the string has no end");
      if (!this.peek('"')) return false;
      this.at++;
      return true;
    });
  }

  private heredoc(): Expr {
    const [, indented, word] = this.match(HEREDOC) ?? this.fail("expected a heredoc");
    const end = new RegExp(`[ \\t]*${must(word)}(?=[ \\t]*\\r?(?:\\n|$))`, "uy");
    let lineStart = true;
    return this.template(
      (read) => {
        lineStart ||= read === "\n";
        if (this.at >= this.source.length) this.fail(`the heredoc has no ${word}`);
        if (!lineStart) return false;
        lineStart = false;
        return this.match(end) !== null;
      },
      indented === "-" ? unindented : (parts) => parts,
    );
  }

  /**
   * Text with `${ }` and `%{ }` in it until `ends`, which gets the character read last. The parts of a
   * heredoc, whose text has no escapes, go through `edit`, with each line on its own.
   */
  private template(
    ends: (read: string) => boolean,
    edit?: (parts: readonly Part[]) => readonly Part[],
  ): Expr {
    return this.within(false, () => {
      const parts: Part[] = [];
      const names: string[] = [];
      let directs = false;
      let run = "";
      let read = "";
      let trims = false;
      const flush = () => {
        if (run !== "") parts.push(trims ? trimStart(run) : run);
        trims = false;
        run = "";
      };
      while (!ends(read)) {
        read = "";
        if (this.peek("$${") || this.peek("%%{")) {
          run += this.source.slice(this.at + 1, this.at + 3);
          this.at += 3;
        } else if (this.peek("${") || this.peek("%{")) {
          const directive = this.peek("%{");
          directs ||= directive;
          this.at += 2;
          flush();
          if (this.peek("~")) {
            this.at++;
            const before = parts.pop();
            if (before !== undefined)
              parts.push(typeof before === "string" ? trimEnd(before) : before);
          }
          this.within(true, () => {
            if (directive) this.directive(parts, names);
            else parts.push(this.expression());
            this.blank();
            trims = this.peek("~");
            if (trims) this.at++;
            if (!this.peek("}")) this.fail('expected "}"');
            this.at++;
          });
        } else if (edit === undefined && this.peek("\\")) {
          run += this.escape();
        } else {
          read = String.fromCodePoint(must(this.source.codePointAt(this.at)));
          this.at += read.length;
          run += read;
          if (edit !== undefined && read === "\n") flush();
        }
      }
      flush();
      const joined = expressionsOf(edit?.(parts) ?? parts);
      if (directs) return { type: "directive", parts: joined, names };
      if (parts.every((part) => typeof part === "string")) return joined[0] ?? text("");
      // Beside text it is text, also when `~` leaves nothing of that.
      return parts.length === 1 ? must(joined[0]) : { type: "template", parts: joined };
    });
  }

  private escape(): string {
    this.at++;
    const unicode = this.match(/u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})/y);
    if (unicode !== null) {
      const code = Number.parseInt(unicode[1] ?? must(unicode[2]), 16);
      return code > 0x10ffff ? this.fail("no such character") : String.fromCodePoint(code);
    }
    const char = this.source.charAt(this.at++);
    return ESCAPES[char] ?? (char === '"' || char === "\\" ? char : this.fail("unknown escape"));
  }

  /** Adds the expression that decides a directive to `parts`; the text it decides follows it there. */
  private directive(parts: Part[], names: string[]): void {
    if (this.word("if")) parts.push(this.expression());
    else if (this.word("for")) {
      names.push(this.identifier());
      if (this.take(",")) names.push(this.identifier());
      if (!this.word("in")) this.fail('expected "in"');
      parts.push(this.expression());
    } else if (this.word("else") || this.word("endif") || this.word("endfor")) parts.push(null);
    else this.fail("unknown template directive");
  }
}

/** `<<-`: without the spaces that every line starts with, which are none for one with a `${ }` first. */
function unindented(parts: readonly Part[]): readonly Part[] {
  let isStart = true;
  const isIndented = parts.map((part) => {
    // A line of nothing but spaces does not count, and stays as it is.
    const counts = isStart && !(isLine(part) && trimStart(part) === "");
    isStart = isLine(part);
    return counts;
  });
  const indents = parts
    .filter((_, index) => isIndented[index])
    .map((part) => (typeof part === "string" ? part.length - trimStart(part).length : 0));
  const indent = Math.min(...indents);
  return parts.map((part, index) =>
    isIndented[index] === true && typeof part === "string" ? part.slice(indent) : part,
  );
}

/** The parts with the text between two expressions as one, and without empty text. */
function expressionsOf(parts: readonly Part[]): readonly Expr[] {
  const joined: Expr[] = [];
  let run = "";
  const flush = () => {
    if (run !== "") joined.push(text(run));
    run = "";
  };
  for (const part of parts)
    if (typeof part === "string") run += part;
    else {
      flush();
      if (part !== null) joined.push(part);
    }
  flush();
  return joined;
}

/** Reads a `.tf` file. Throws an `HclError` for a text that is not in the language. */
export function parseHcl(source: string): Body {
  return new Parser(source).file();
}

/** Reads one expression, such as a reference as the plan JSON writes it. */
export function parseExpression(source: string): Expr {
  return new Parser(source).only();
}
