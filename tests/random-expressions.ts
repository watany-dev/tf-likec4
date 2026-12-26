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
];

const quoted = (text: string) => `"${text}"`;

type Types = Readonly<Record<"text" | "number" | "flag" | "list" | "map", string>>;

const call = (name: string, ...args: readonly fc.Arbitrary<string>[]) =>
  fc.tuple(...args).map((all) => `${name}(${all.join(", ")})`);

/** Expressions that Terraform can evaluate, as text, over the names of `NAMES`. */
const typed = fc.letrec<Types>((tie) => {
  const text = tie("text");
  const number = tie("number");
  const flag = tie("flag");
  const list = tie("list");
  const map = tie("map");
  const word = fc.constantFrom(...WORDS).map(quoted);
  const key = fc.constantFrom("a", "b", "team", "Z").map(quoted);
  const small = fc.integer({ min: 0, max: 3 }).map(String);
  const infix = (
    left: fc.Arbitrary<string>,
    operators: readonly string[],
    right: fc.Arbitrary<string>,
  ) =>
    fc.tuple(left, fc.constantFrom(...operators), right).map(([a, by, b]) => `(${a} ${by} ${b})`);
  const either = (each: fc.Arbitrary<string>) =>
    fc.tuple(flag, each, each).map(([by, a, b]) => `(${by} ? ${a} : ${b})`);
  const template = fc
    .array(
      fc.oneof(
        fc.constantFrom("-", "/", ":", " "),
        fc.oneof(text, number, flag).map((each) => `\${${each}}`),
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
      call("substr", text, fc.constantFrom("0", "1", "2"), fc.constantFrom("-1", "0", "2", "9")),
      call("join", word, list),
      call("tostring", fc.oneof(number, flag)),
      call("jsonencode", fc.oneof(text, number, flag, list, map)),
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
      call("length", fc.oneof(text, list, map)),
      infix(number, ["+", "-"], number),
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
      call("startswith", text, word),
    ),
    list: fc.oneof(
      { maxDepth: 4, depthSize: "small" },
      fc.constantFrom("local.names", "var.zones", "local.rows[*].id", "keys(local.sizes)"),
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
      call("split", fc.constantFrom('"-"', '"."', '","'), text),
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
        .array(fc.tuple(key, text), { maxLength: 3 })
        .map((entries) => `tomap({ ${entries.map(([a, b]) => `(${a}) = ${b}`).join(", ")} })`),
      call("merge", map, map),
      list.map((each) => `{ for item in toset(${each}) : item => upper(item) }`),
      list.map((each) => `zipmap(${each}, ${each})`),
      list.map(
        (each) => `{ for key, all in { for i in ${each} : i => "x"... } : key => join("+", all) }`,
      ),
      either(map.map((each) => `tomap(${each})`)),
    ),
  };
});

export const expressionArb: fc.Arbitrary<string> = fc.oneof(
  typed.text,
  typed.list,
  typed.map,
  typed.flag,
);
