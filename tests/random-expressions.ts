import * as fc from "fast-check";

/** Texts that say something to one of the layers: templates, JSON, `replace`, a number, a boolean. */
const WORDS = [
  "",
  "a",
  "B",
  "a-b",
  "prod",
  "7",
  "true",
  "é",
  'q\\"',
  "$${x}",
  "x\\n",
  "<&>",
  "a.b",
  "ßΣ",
  "e\\u0301",
  "𠮷ａ",
  "\\u0085a\\ufeff ",
  "007",
];

const quoted = (text: string) => `"${text}"`;

const OPEN = fc.constantFrom("${", "${", "${~ ");
const CLOSE = fc.constantFrom("}", "}", " ~}");

/** A heredoc, whose lines are text and expressions with spaces before, between and after them. */
const heredoc = fc
  .tuple(
    fc.constantFrom("<<EOT", "<<-EOT"),
    fc.array(
      fc.array(
        fc.oneof(
          fc.constantFrom("  ", "    ", "\t", "a", "b c", "$${x}"),
          fc
            .tuple(OPEN, fc.constantFrom("var.env", '" y "', "1", "local.names[1]"), CLOSE)
            .map((all) => all.join("")),
        ),
        { maxLength: 4 },
      ),
      { maxLength: 4 },
    ),
    fc.constantFrom("", "  "),
  )
  .map(([open, lines, indent]) =>
    [open, ...lines.map((line) => line.join("")), `${indent}EOT`].join("\n"),
  );

type Types = Readonly<
  Record<"text" | "number" | "flag" | "list" | "map" | "mixed" | "record", string>
>;

const call = (name: string, ...args: readonly fc.Arbitrary<string>[]) =>
  fc.tuple(...args).map((all) => `${name}(${all.join(", ")})`);

/** Expressions that Terraform can evaluate, as text, over the names of `NAMES`. */
const typed = fc.letrec<Types>((tie) => {
  const text = tie("text");
  const number = tie("number");
  const flag = tie("flag");
  const list = tie("list");
  const map = tie("map");
  const mixed = tie("mixed");
  const record = tie("record");
  const word = fc.constantFrom(...WORDS).map(quoted);
  const key = fc.constantFrom("a", "b", "team", "Z").map(quoted);
  /** A key of an object: an expression, or a name alone. */
  const named = fc.oneof(
    key.map((each) => `(${each})`),
    key.map((each) => each.slice(1, -1)),
  );
  const small = fc.integer({ min: 0, max: 3 }).map(String);
  const infix = (
    left: fc.Arbitrary<string>,
    operators: readonly string[],
    right: fc.Arbitrary<string>,
  ) =>
    fc.tuple(left, fc.constantFrom(...operators), right).map(([a, by, b]) => `(${a} ${by} ${b})`);
  const position = fc.integer({ min: -2, max: 4 }).map(String);
  const wrong = fc.oneof(text, number, list, record, fc.constant("null"));
  /** What Terraform cannot evaluate for some of the arguments. */
  const unsure = fc.oneof(
    call("slice", list, position, position),
    call("range", position, position, position),
    call("element", fc.oneof(list, call("toset", list)), position),
    call("tonumber", text),
    call("tobool", text),
    call("coalesce", number, fc.constantFrom("null", '""'), flag),
    fc
      .tuple(
        fc.constantFrom(
          ..."compact concat distinct flatten keys length lower one reverse sort".split(" "),
          ..."tolist tomap tostring toset trimspace upper values".split(" "),
        ),
        wrong,
      )
      .map(([name, of]) => `${name}(${of})`),
    call("lookup", wrong, key, text),
    call("join", word, wrong),
    call("zipmap", wrong, wrong),
  );
  const either = (each: fc.Arbitrary<string>) =>
    fc.tuple(flag, each, each).map(([by, a, b]) => `(${by} ? ${a} : ${b})`);
  const template = fc
    .array(
      fc.oneof(
        fc.constantFrom("-", "/", ":", " "),
        fc.tuple(OPEN, fc.oneof(text, number, flag), CLOSE).map((all) => all.join("")),
      ),
      { minLength: 1, maxLength: 3 },
    )
    .map((parts) => quoted(parts.join("")));
  return {
    text: fc.oneof(
      { maxDepth: 4, depthSize: "small" },
      word,
      fc.constantFrom("var.env", "local.text", "local.tags.team", 'local.tags["app"]'),
      fc.constantFrom("local.names[1]", "local.rows[0].id"),
      template,
      either(text),
      call("upper", text),
      call("lower", text),
      call("trimspace", text),
      call("trimprefix", text, word),
      call("trimsuffix", text, word),
      call("replace", text, word, word),
      call("try", call("format", fc.constantFrom('"%d"', '"%03d"'), text), word),
      call("try", call("jsonencode", unsure), word),
      call(
        "substr",
        text,
        fc.integer({ min: -4, max: 3 }).map(String),
        fc.constantFrom("-1", "0", "2", "9"),
      ),
      call("join", word, list),
      call("tostring", fc.oneof(number, flag)),
      call("jsonencode", fc.oneof(text, number, flag, list, map, mixed, record)),
      call("jsonencode", fc.oneof(mixed, record)),
      call("lookup", map, key, text),
      call("coalesce", fc.constantFrom("null", '""'), text, fc.constant('"z"')),
      call("try", fc.constant("local.tags.none"), text),
      call("format", fc.constant('"%s_%s_%02d"'), word, text, number),
      fc.tuple(list, small).map(([of, at]) => `element(concat(${of}, ["end"]), ${at})`),
      text.map((each) => `jsondecode(jsonencode(${each}))`),
    ),
    number: fc.oneof(
      { maxDepth: 3, depthSize: "small" },
      small,
      fc.constantFrom("local.sizes.a.cpu", "local.rows[0].ports[1]"),
      call("length", fc.oneof(text, list, map, mixed, record)),
      infix(number, ["+", "-", "*"], number),
      fc.constantFrom("0.5", "0.1", "var.service.port", "var.ports[0]"),
      either(number),
    ),
    flag: fc.oneof(
      { maxDepth: 3, depthSize: "small" },
      fc.constantFrom("true", "false", "local.sizes.b.spot", "local.absent == null"),
      flag.map((each) => `!${each}`),
      infix(flag, ["&&", "||"], flag),
      infix(text, ["==", "!="], text),
      infix(number, ["<", "<=", ">", ">=", "==", "!="], number),
      call("contains", list, text),
      call("contains", fc.oneof(mixed, call("toset", mixed)), fc.oneof(text, mixed, record)),
      infix(record, ["==", "!="], record),
      infix(mixed, ["==", "!="], mixed),
      call("startswith", text, word),
    ),
    list: fc.oneof(
      { maxDepth: 4, depthSize: "small" },
      fc.constantFrom("local.names", "var.zones", "local.rows[*].id", "keys(local.sizes)"),
      fc
        .constantFrom("var.roles", "tolist(var.roles)")
        .map((each) => `[for key, item in ${each} : "\${key}\${item}"]`),
      list.map((each) => `[for key, item in toset(${each}) : "\${key}\${item}"]`),
      fc.array(text, { maxLength: 3 }).map((items) => `tolist([${items.join(", ")}])`),
      call("concat", list, list),
      call("distinct", list),
      call("compact", list),
      call("sort", list),
      call("reverse", list),
      call("keys", map),
      call("values", map),
      call("tolist", call("toset", list)),
      call("tolist", call("setunion", list, list)),
      call("split", fc.constantFrom('"-"', '"."', '","', '""'), text),
      list.map((each) => `flatten([${each}, [${each}]])`),
      list.map((each) => `[for item in ${each} : "\${item}!"]`),
      fc
        .tuple(list, word)
        .map(([each, by]) => `[for at, item in ${each} : "\${at}\${item}" if item != ${by}]`),
      map.map((each) => `[for key, item in ${each} : "\${key}=\${item}"]`),
      list.map((each) => `formatlist("%s-%s", concat(${each}, ["l"]), "s")`),
      either(list.map((each) => `tolist(${each})`)),
    ),
    map: fc.oneof(
      { maxDepth: 3, depthSize: "small" },
      fc.constant("local.tags"),
      fc
        .array(fc.tuple(named, text), { maxLength: 3 })
        .map((entries) => `tomap({ ${entries.map(([a, b]) => `${a} = ${b}`).join(", ")} })`),
      call("merge", map, map),
      list.map((each) => `{ for item in toset(${each}) : item => upper(item) }`),
      list.map((each) => `zipmap(${each}, ${each})`),
      list.map(
        (each) => `{ for key, all in { for i in ${each} : i => "x"... } : key => join("+", all) }`,
      ),
      either(map.map((each) => `tomap(${each})`)),
    ),
    // Collections of anything, in which Terraform converts numbers and booleans to text.
    mixed: fc.oneof(
      { maxDepth: 3, depthSize: "small" },
      fc.constantFrom("var.ports", "var.pair", "var.anything", "var.same", "var.service.rules"),
      fc
        .array(fc.oneof(text, number, fc.constant("null"), list, mixed, record), { maxLength: 3 })
        .map((items) => `[${items.join(", ")}]`),
      ...["tolist", "toset", "distinct", "reverse", "flatten"].map((name) => call(name, mixed)),
      call("concat", mixed, fc.oneof(mixed, list)),
      call("values", fc.oneof(map, record)),
      call("lookup", fc.oneof(map, record), key, fc.oneof(text, number, mixed)).map(
        (each) => `[${each}]`,
      ),
      either(fc.oneof(mixed, list)),
      mixed.map((each) => `[for key, item in ${each} : [key, item]]`),
      mixed.map((each) => `${each}[*]`),
      call("setproduct", fc.oneof(list, mixed), mixed),
      call("coalesce", fc.constant("null"), mixed, mixed),
    ),
    record: fc.oneof(
      { maxDepth: 3, depthSize: "small" },
      fc.constantFrom("var.service", "var.labels", "local.sizes"),
      fc
        .array(fc.tuple(named, fc.oneof(text, number, mixed, record)), { maxLength: 3 })
        .map((entries) => `{ ${entries.map(([a, b]) => `${a} = ${b}`).join(", ")} }`),
      call("tomap", record),
      call("merge", record, fc.oneof(map, record)),
      either(fc.oneof(map, record)),
      list.map((each) => `zipmap(${each}, tolist(${each}))`),
      call("try", fc.constant("local.tags.none"), record),
    ),
  };
});

export const expressionArb: fc.Arbitrary<string> = fc.oneof(
  typed.text,
  typed.list,
  typed.map,
  typed.flag,
  typed.mixed,
  typed.record,
  heredoc,
);
