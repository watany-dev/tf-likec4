import { init, killThreads } from "z3-solver";
import type { Bool, Context, Seq } from "z3-solver";
import type { BlockInstance } from "../src/core/evaluate.js";
import { isWildcardArn, NAMED, NameLookup } from "../src/core/names.js";
import type { NamedType } from "../src/core/names.js";
import { known, objectOf } from "../src/core/value.js";

/**
 * Asks Z3 for a name and an ARN on which two readings of what the ARN names differ: that of AWS and
 * docs/spec.md (`isMeant`), and that of src/core/names.ts (`isFound`, from the table there). Neither
 * bounds the length of a text. Then runs NameLookup on examples of each kind, so that `isFound` is
 * known to say what the code does, and asks again with the mistakes of the past in `isFound`.
 */

const TIMEOUT_MS = 30_000;
const PLAIN_MS = 2_000;
const EXAMPLES = 60;

const { Context: createContext, em } = await init();
const z: Context<"arn"> = createContext("arn");
type Text = Seq<"arn">;
type Truth = Bool<"arn">;

// What AWS says of the names, apart from the table in names.ts.
interface Facts {
  /** The name can have a `/`; then one in an ARN is not the end of the name. */
  readonly slash?: boolean;
  /** What the ARN has for the name: the path before it, or the name without the `/` at its start. */
  readonly inArn?: "path" | "unrooted";
  /** The ARN has `-` and six letters that AWS makes up after the name. */
  readonly letters?: true;
}
const FACTS: Readonly<Record<string, Facts>> = {
  aws_cloudwatch_event_bus: { slash: true },
  aws_cloudwatch_log_group: { slash: true },
  aws_ecr_repository: { slash: true },
  aws_iam_policy: { slash: true, inArn: "path" },
  aws_iam_role: { slash: true, inArn: "path" },
  aws_kms_alias: { slash: true },
  aws_secretsmanager_secret: { slash: true, letters: true },
  aws_ssm_parameter: { slash: true, inArn: "unrooted" },
};

/** How names.ts reads an ARN, or read it when it had a mistake. */
interface Rule {
  readonly slash: boolean;
  readonly inArn: boolean;
  /** What it takes for the six letters: any, only `*` and `??????`, or nothing. */
  readonly letters: "any" | "wildcards" | undefined;
  readonly mistake?: "parts" | "prefix";
}
const ruleOf = ({ nested, inArn, suffix }: NamedType): Rule => ({
  slash: nested === true,
  inArn: inArn !== undefined,
  letters: suffix === undefined ? undefined : "any",
});

// Texts of Z3.
const text = (value: string): Text => z.String.val(value);
const NOTHING = text("");
const join = (...parts: readonly Text[]): Text => parts.reduce((all, part) => all.concat(part));
const startsWith = (value: Text, start: Text): Truth => start.prefixOf(value);
const endsWith = (value: Text, end: Text): Truth => end.suffixOf(value);
const letter = z.Union(z.Range("a", "z"), z.Range("A", "Z"), z.Range("0", "9"));
const dashAnd = (six: typeof letter) => z.ReConcat(z.Re.toRe("-"), z.Loop(six, 6, 6));
/** `-` and six letters, any of which can be a `?`. */
const LETTERS = dashAnd(z.Union(letter, z.Re.toRe("?")));

interface Part {
  readonly text: Text;
  readonly of: Text;
  /** The part for the value of that text. */
  readonly valueOf: (value: string) => string;
}

/**
 * What is known of the texts of a question. A part of a text is a new text with what makes it that
 * part: Z3 is much faster with that than with the functions that cut a text.
 */
class Known {
  readonly facts: Truth[] = [];
  private readonly made: Part[] = [];
  /** Each split once: that two of them are the same texts is slow to find out. */
  private readonly ends = new Map<string, readonly [start: Text, end: Text]>();

  private part(of: Text, valueOf: Part["valueOf"]): Text {
    const part = z.String.const(`part${this.made.length}`);
    this.made.push({ text: part, of, valueOf });
    return part;
  }

  /** What is before the first of the delimiters, or all of the text. */
  before(value: Text, delimiters: readonly string[]): Text {
    const lengthOf = (text: string) => {
      const ends = delimiters.map((each) => text.indexOf(each)).filter((at) => at >= 0);
      return Math.min(text.length, ...ends);
    };
    const start = this.part(value, (text) => text.slice(0, lengthOf(text)));
    const rest = this.part(value, (text) => text.slice(lengthOf(text)));
    this.facts.push(
      value.eq(join(start, rest)),
      ...hasNone(start, delimiters),
      z.Or(rest.eq(NOTHING), ...delimiters.map((each) => startsWith(rest, text(each)))),
    );
    return start;
  }

  /** The text without so many characters at its end, and those, if it is as long. */
  split(value: Text, length: number): readonly [start: Text, end: Text] {
    const key = `${length} ${value.sexpr()}`;
    const known = this.ends.get(key);
    if (known !== undefined) return known;
    const start = this.part(value, (text) => text.slice(0, -length));
    const end = this.part(value, (text) => text.slice(-length));
    const isLong = value.length().ge(length);
    this.facts.push(
      z.Implies(isLong, z.And(value.eq(join(start, end)), end.length().eq(length))),
      z.Implies(z.Not(isLong), end.eq(value)),
    );
    this.ends.set(key, [start, end]);
    return [start, end];
  }

  /** Whether a truth holds when the texts of the question have the values; the facts have to. */
  async holds(truth: Truth, values: readonly (readonly [Text, string])[]): Promise<boolean> {
    const all = values.map(([of, value]): [Text, Text] => [of, text(value)]);
    for (const { text: part, of, valueOf } of this.made) {
      const value = await z.simplify(z.substitute(of, ...all));
      all.push([part, text(valueOf((value as Text).asString()))]);
    }
    const read = async (of: Truth): Promise<boolean> => {
      const value = await z.simplify(z.substitute(of, ...all));
      if (!z.isTrue(value) && !z.isFalse(value))
        throw new Error(`Z3 does not tell ${value.sexpr()}`);
      return z.isTrue(value);
    };
    for (const fact of this.facts)
      if (!(await read(fact)))
        throw new Error(
          `Not for ${JSON.stringify(values.map(([, value]) => value))}: ${fact.sexpr()}`,
        );
    return await read(truth);
  }
}

const hasNone = (value: Text, characters: readonly string[]): readonly Truth[] =>
  characters.map((each) => z.Not(value.contains(each)));

/** What ends a name in an ARN, by whether the name can have a `/`. */
const delimitersOf = (slash: boolean): readonly string[] => (slash ? [":"] : [":", "/"]);

/**
 * The texts of a question. `rest` is the path without its first `/`, or the name without one.
 * `written` is what an ARN has where the name is, with any wildcards, and `below` is what is after
 * the delimiter that ends it.
 */
const TEXTS = {
  name: z.String.const("name"),
  path: z.String.const("path"),
  rest: z.String.const("rest"),
  written: z.String.const("written"),
  below: z.String.const("below"),
};

interface Case {
  readonly delimiter: "" | ":" | "/";
  /** The name as the ARN has it. */
  readonly inArn: Text;
  readonly given: readonly Truth[];
}

/** Every form of ARN of a type with the facts: with nothing after the name, or with each delimiter. */
function casesOf({ slash = false, inArn }: Facts): readonly Case[] {
  const { name, path, rest, written } = TEXTS;
  const ends = delimitersOf(slash);
  const none = ["*", "?", ...ends];
  const isRooted = startsWith(name, text("/"));
  const named = inArn === "path" ? join(rest, name) : inArn === "unrooted" ? rest : name;
  const given = [
    named.length().ge(1),
    ...hasNone(name, inArn === "path" ? [...none, "/"] : none),
    ...hasNone(written, ends),
    ...(inArn === "path"
      ? [
          name.length().ge(1),
          ...hasNone(path, none),
          path.eq(join(text("/"), rest)),
          z.Or(rest.eq(NOTHING), endsWith(rest, text("/"))),
        ]
      : []),
    ...(inArn === "unrooted"
      ? [
          z.Implies(isRooted, name.eq(join(text("/"), rest))),
          z.Implies(z.Not(isRooted), name.eq(rest)),
        ]
      : []),
  ];
  return (["", ":", ...(slash ? [] : (["/"] as const))] as const).map((delimiter) => ({
    delimiter,
    inArn: named,
    given,
  }));
}

const tailOf = ({ delimiter }: Case): Text =>
  delimiter === "" ? NOTHING : join(text(delimiter), TEXTS.below);

/**
 * Whether the ARN is one of the resource, or of what is below it: it has the whole name. No name has
 * a wildcard, so an ARN with one in the name is of no resource; those in what AWS adds are not in it.
 */
function isMeant(known: Known, { letters }: Facts, { inArn }: Case): Truth {
  const { written } = TEXTS;
  if (letters !== true) return written.eq(inArn);
  const [, six] = known.split(written, 7);
  return z.Or(
    written.eq(inArn),
    written.eq(join(inArn, text("-*"))),
    z.And(z.InRe(six, LETTERS), written.eq(join(inArn, six))),
  );
}

/** Whether names.ts finds a resource with the name for the ARN, when it is the only one. */
function isFound(known: Known, { slash }: Facts, rule: Rule, each: Case): Truth {
  const name = rule.inArn ? each.inArn : TEXTS.name;
  const resource = join(TEXTS.written, tailOf(each));
  if (rule.mistake === "parts") {
    const isPart = (after: string) => startsWith(resource, join(name, text(after)));
    return z.Or(resource.eq(name), isPart("/"), isPart(":"));
  }
  // `written` ends where names.ts cuts it when that has no other delimiters: shown below.
  const whole =
    rule.slash === (slash === true)
      ? TEXTS.written
      : known.before(resource, delimitersOf(rule.slash));
  const found = [whole.eq(name)];
  if (rule.mistake === "prefix") {
    const [start, end] = known.split(whole, 1);
    found.push(z.And(end.eq(text("*")), startsWith(name, start)));
  }
  if (rule.letters !== undefined) {
    const [before, star] = known.split(whole, 2);
    found.push(z.And(star.eq(text("-*")), before.eq(name)));
    const [stem, six] = known.split(whole, 7);
    const isSix = rule.letters === "any" ? z.InRe(six, LETTERS) : six.eq(text("-??????"));
    found.push(z.And(isSix, stem.eq(name)));
  }
  return z.Or(...found);
}

/** A resource, and the region and the text after it of an ARN. */
interface Example {
  readonly name: string;
  readonly path?: string;
  readonly region?: string;
  readonly arnRegion: string;
  readonly resource: string;
}

const arnOf = (type: string, { arnRegion, resource }: Pick<Example, "arnRegion" | "resource">) =>
  `arn:aws:${NAMED[type]!.service}:${arnRegion}:111122223333:${resource}`;

/** Which of the resources of one type the code finds. */
function lookup(
  type: string,
  resources: readonly Pick<Example, "name" | "path" | "region">[],
  at: Pick<Example, "arnRegion" | "resource">,
): readonly number[] {
  const instances = resources.map(
    // Only the type and the identity of a block matter to NameLookup.
    () => ({ block: { type } }) as unknown as BlockInstance,
  );
  const names = new NameLookup(
    instances.map((instance, at) => ({ instance, region: resources[at]!.region })),
    (instance) => {
      const { name, path } = resources[instances.indexOf(instance)]!;
      return objectOf(
        new Map([
          [NAMED[type]!.attribute, known(name)],
          ...(path === undefined ? [] : [["path", known(path)] as const]),
        ]),
      );
    },
  );
  return names.lookup(known(arnOf(type, at)), "").map((instance) => instances.indexOf(instance));
}

async function answerOf(limit: number, truths: readonly Truth[]) {
  const solver = new z.Solver();
  solver.set("timeout", limit);
  solver.add(...truths);
  return { solver, answer: await solver.check() };
}

/** A name and an ARN for which the truths hold, or undefined when Z3 shows that there are none. */
async function find(
  each: Case,
  hasPath: boolean,
  ...truths: readonly Truth[]
): Promise<Example | undefined> {
  const { name, path, written } = TEXTS;
  let { solver, answer } = await answerOf(TIMEOUT_MS, truths);
  if (answer === "unknown") throw new Error(`Z3 does not know: ${solver.reasonUnknown()}`);
  if (answer === "unsat") return undefined;
  // One that is easy to read, if there is.
  const others = ["-", "/", "*", "?"].map((other) => z.Re.toRe(other));
  const plain = await answerOf(PLAIN_MS, [
    ...truths,
    ...[name, written].map((value) => z.InRe(value, z.Star(z.Union(letter, ...others)))),
    name.length().ge(2),
  ]);
  if (plain.answer === "sat") ({ solver, answer } = plain);
  const model = solver.model();
  const read = (value: Text) =>
    (model.eval(value, true) as Text)
      .asString()
      .replaceAll(/\\u\{([0-9a-f]+)\}/g, (_, code: string) =>
        String.fromCodePoint(Number.parseInt(code, 16)),
      );
  return {
    name: read(name),
    ...(hasPath ? { path: read(path) } : {}),
    arnRegion: "us-east-1",
    resource: `${read(written)}${read(tailOf(each))}`,
  };
}

/** The same numbers below `end` in each run. */
let state = 1;
const below = (end: number): number => {
  state = (state * 48_271) % 2_147_483_647;
  return state % end;
};
const oneOf = <T>(values: readonly T[]): T => values[below(values.length)]!;

/** A text that is near to another one: half of the time the same, else with a wildcard or a change. */
function near(value: string): string {
  const at = below(value.length + 1);
  const from = below(at + 1);
  const other = [
    `${value.slice(0, from)}*${value.slice(at)}`,
    `${value.slice(0, Math.max(0, at - 1))}?${value.slice(at)}`,
    `${value}-`,
    `${value}x`,
    value.slice(1),
    value.slice(0, -1),
    "*",
  ];
  return below(2) === 0 ? value : oneOf(other);
}

/** A name and an ARN of a form that is near to it, and the texts of the question for them. */
function exampleOf({ delimiter }: Case, { slash, letters, inArn }: Facts) {
  const words = ["app", "db", "app-db", "a", "app-db-a1B2c3", "app-stage"];
  const isInPath = inArn === "path";
  const nested = slash === true && !isInPath ? ["app/db", "team/app-db"] : [];
  const root = inArn === "unrooted" ? oneOf(["/", ""]) : "";
  const name = `${root}${oneOf([...words, ...nested])}`;
  const path = isInPath ? oneOf(["/", "/app/", "/team/app/"]) : "/";
  const named = isInPath ? `${path}${name}`.slice(1) : name.slice(root.length);
  const added = letters === true ? oneOf(["", "-a1B2c3", "-??????", "-a1B2??", "-*", "-**"]) : "";
  const written = near(`${named}${added}`);
  const after = delimiter === "" ? "" : oneOf(["", "*", "x/*", "x:y"]);
  return {
    values: [
      [TEXTS.name, name],
      [TEXTS.path, path],
      [TEXTS.rest, isInPath ? path.slice(1) : named],
      [TEXTS.written, written],
      [TEXTS.below, after],
    ] satisfies (readonly [Text, string])[],
    example: {
      name,
      ...(isInPath ? { path } : {}),
      arnRegion: "us-east-1",
      resource: `${written}${delimiter}${after}`,
    },
  };
}

const textOf = (example: Example) => JSON.stringify(example);
const problems: string[] = [];
let shown = 0;
let run = 0;

/** What the two readings of a type differ on, by the direction. */
async function differences(facts: Facts, rule: Rule, each: Case) {
  const parts = new Known();
  const meant = isMeant(parts, facts, each);
  const found = isFound(parts, facts, rule, each);
  const ask = (...truths: readonly Truth[]) =>
    find(each, facts.inArn === "path", ...each.given, ...parts.facts, ...truths);
  return {
    /** Whether the code finds the resource when the texts have the values, which a question allows. */
    isFoundAt: (values: readonly (readonly [Text, string])[]) =>
      parts.holds(z.And(...each.given), values).then(async (isAsked) => {
        if (!isAsked) throw new Error("an example is not one that the question is of");
        return await parts.holds(found, values);
      }),
    wrong: await ask(found, z.Not(meant)),
    missed: await ask(meant, z.Not(found)),
  };
}

// Where a name without delimiters ends in an ARN: at the delimiter after it. `isFound` builds on this.
for (const slash of [true, false])
  for (const delimiter of delimitersOf(slash)) {
    const { written, below } = TEXTS;
    const parts = new Known();
    const start = parts.before(join(written, text(delimiter), below), delimitersOf(slash));
    const { answer } = await answerOf(TIMEOUT_MS, [
      ...hasNone(written, delimitersOf(slash)),
      ...parts.facts,
      z.Not(start.eq(written)),
    ]);
    if (answer !== "unsat") throw new Error(`Z3 does not show where a name ends: ${answer}`);
  }

// Types of the same facts and rule have the same questions.
const groups = new Map<string, { facts: Facts; rule: Rule; types: string[] }>();
for (const [type, named] of Object.entries(NAMED)) {
  const facts = FACTS[type] ?? {};
  const rule = ruleOf(named);
  const key = JSON.stringify([facts, rule]);
  const group = groups.get(key) ?? { facts, rule, types: [] };
  group.types.push(type);
  groups.set(key, group);
}

for (const { facts, rule, types } of groups.values()) {
  const started = performance.now();
  const cases = casesOf(facts);
  for (const each of cases) {
    const { wrong, missed, isFoundAt } = await differences(facts, rule, each);
    shown += 2;
    const check = (example: Example, isExpected: boolean, what: string) => {
      for (const type of types)
        for (const prefix of NAMED[type]!.prefixes) {
          run++;
          const here = { ...example, resource: `${prefix}${example.resource}` };
          const isReal = lookup(type, [here], here).length > 0;
          if (isReal !== isExpected)
            problems.push(
              `${type}: names.ts ${isReal ? "finds" : "does not find"} ${what} ${textOf(here)}`,
            );
          if (isReal && isWildcardArn(arnOf(type, here)))
            problems.push(`${type}: names.ts finds what it takes for no name: ${textOf(here)}`);
        }
    };
    const form = `<name>${each.delimiter === "" ? "" : `${each.delimiter}<below>`}`;
    // A difference that the code does not have means that `isFound` is not what the code does.
    if (wrong !== undefined) {
      problems.push(`${types.join(", ")}: found, but not meant (${form}): ${textOf(wrong)}`);
      check(wrong, true, "what Z3 takes for found:");
    }
    if (missed !== undefined) {
      problems.push(`${types.join(", ")}: meant, but not found (${form}): ${textOf(missed)}`);
      check(missed, false, "what Z3 takes for not found:");
    }
    // The same question with the texts given: it has to have an answer, and that of the code.
    const answers = new Set<boolean>();
    for (let count = 0; count < EXAMPLES; count++) {
      const { example, values } = exampleOf(each, facts);
      const isExpected = await isFoundAt(values);
      answers.add(isExpected);
      check(example, isExpected, "an example:");
    }
    if (answers.size < 2)
      problems.push(`${types.join(", ")}: the examples of ${form} are all alike`);
  }
  console.log(
    `${types.join(", ")}: ${cases.length} forms of ARN, ${Math.round(performance.now() - started)} ms`,
  );
}

// The region of an ARN, which can have wildcards. The name does not depend on it.
const REGIONS = ["us-east-1", "us-west-2", "ap-northeast-1", "a"];
const anyLetter = z.AllChar(z.Re.toRe("").sort);
let isRegionRead = false;
for (let count = 0; count < EXAMPLES; count++) {
  const region = oneOf(REGIONS);
  const arnRegion = near(region);
  const letters = Array.from(arnRegion, (each) =>
    each === "*" ? z.Star(anyLetter) : each === "?" ? anyLetter : z.Re.toRe(each),
  );
  // An ARN without a region, as of a bucket, is of any.
  const isExpected =
    arnRegion === "" ||
    (await new Known().holds(
      z.InRe(text(region), z.ReConcat(z.Re.toRe(""), z.Re.toRe(""), ...letters)),
      [],
    ));
  const at = { arnRegion, resource: "jobs" };
  run += 2;
  if (lookup("aws_sqs_queue", [{ name: "jobs", region }], at).length > 0 !== isExpected)
    problems.push(
      `names.ts ${isExpected ? "does not find" : "finds"} a queue in ${region} for the region ${arnRegion}`,
    );
  if (lookup("aws_sqs_queue", [{ name: "jobs" }], at).length === 0)
    problems.push(`names.ts does not find a queue whose region is not known for ${arnRegion}`);
  isRegionRead ||= isExpected && /[*?]/.test(arnRegion);
}
if (!isRegionRead) problems.push("no example of a region has a wildcard (#42)");

// Of two secrets that an ARN can be of, the one with the whole name comes first.
{
  const [each] = casesOf({ slash: true, letters: true });
  const parts = new Known();
  const [stem, six] = parts.split(TEXTS.written, 7);
  const example = await find(
    each!,
    false,
    ...each!.given,
    ...parts.facts,
    z.InRe(six, LETTERS),
    stem.length().ge(2),
    TEXTS.name.eq(TEXTS.written),
  );
  if (example === undefined) throw new Error("Z3 has no example of a name with six letters");
  const short = { name: example.name.slice(0, -7) };
  const found = lookup("aws_secretsmanager_secret", [short, example], {
    ...example,
    resource: `secret:${example.resource}`,
  });
  run++;
  if (found.join() !== "1")
    problems.push(`the secret ${short.name} comes before ${textOf(example)}`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  await killThreads(em);
  process.exit(1);
}

const MISTAKES: readonly (readonly [
  name: string,
  type: string,
  rule: Partial<Rule>,
  direction: "wrong" | "missed",
])[] = [
  ["takes each part of a name for one (#47)", "aws_ecr_repository", { mistake: "parts" }, "wrong"],
  ["ends a name at its first / (#47)", "aws_ecr_repository", { slash: false }, "wrong"],
  ["does not end a name at a /", "aws_dynamodb_table", { slash: true }, "missed"],
  ["leaves out the path of a role (#48)", "aws_iam_role", { inArn: false }, "missed"],
  [
    "reads only wildcards for the six letters (#49)",
    "aws_secretsmanager_secret",
    { letters: "wildcards" },
    "missed",
  ],
  ["reads a * for the end of a name", "aws_dynamodb_table", { mistake: "prefix" }, "wrong"],
];
for (const [name, type, change, direction] of MISTAKES) {
  const facts = FACTS[type] ?? {};
  const rule = { ...ruleOf(NAMED[type]!), ...change };
  let example: Example | undefined;
  for (const each of casesOf(facts)) {
    example = (await differences(facts, rule, each))[direction];
    if (example !== undefined) break;
  }
  if (example === undefined) {
    console.error(`Negative control: Z3 finds nothing for a lookup that ${name}`);
    await killThreads(em);
    process.exit(1);
  }
  console.log(
    `Negative control: a lookup that ${name} ${direction === "wrong" ? "finds" : "misses"} ${textOf(example)}`,
  );
}
console.log(`verify:arn passed: ${shown} questions without a difference, ${run} examples run`);
await killThreads(em);
