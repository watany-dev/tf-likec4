import fc from "fast-check";
import { must } from "../src/core/must.js";
import type { TestPlan } from "./plans.js";

/**
 * Apps that the PBTs make: resources and what connects them, as facts, and ways to write the facts in
 * the Terraform language. The relations that a diagram must have come from the facts alone, so they are
 * no copy of what `src` infers, and they are the same however the facts are written.
 */

const TYPES = {
  function: "aws_lambda_function",
  queue: "aws_sqs_queue",
  table: "aws_dynamodb_table",
  bucket: "aws_s3_bucket",
  topic: "aws_sns_topic",
  key: "aws_kms_key",
  secret: "aws_secretsmanager_secret",
  agent: "aws_bedrockagent_agent",
} as const;

export type Kind = keyof typeof TYPES;

export interface Resource {
  /** Distinct in the app: `r0`, `r1`, …. */
  readonly name: string;
  readonly kind: Kind;
}

/** A fact that a resource has something to do with another. */
export interface Link {
  readonly how:
    | "read"
    | "write"
    | "poll"
    | "variable"
    | "source"
    | "subscribe"
    | "redrive"
    | "encrypt"
    | "parse";
  readonly from: string;
  readonly to: string;
}

export interface App {
  readonly resources: readonly Resource[];
  readonly links: readonly Link[];
}

/** Which kinds a link can be between. */
const ENDS: Readonly<Record<Link["how"], readonly [from: readonly Kind[], to: readonly Kind[]]>> = {
  read: [["function"], ["table", "bucket", "secret", "queue"]],
  write: [["function"], ["table", "bucket", "secret", "queue"]],
  poll: [["function"], ["queue"]],
  variable: [["function"], ["function", "table", "bucket", "secret", "queue", "topic"]],
  // From the queue or the table that has the messages to the function that handles them.
  source: [["queue", "table"], ["function"]],
  subscribe: [["topic"], ["function", "queue"]],
  redrive: [["queue"], ["queue"]],
  encrypt: [["bucket", "queue", "topic", "secret", "table"], ["key"]],
  // From the agent to the function that parses the output of its model.
  parse: [["agent"], ["function"]],
};

const ACTIONS: Readonly<
  Partial<Record<Link["how"], Readonly<Partial<Record<Kind, readonly string[]>>>>>
> = {
  read: {
    table: ["dynamodb:GetItem"],
    bucket: ["s3:GetObject"],
    secret: ["secretsmanager:GetSecretValue"],
    queue: ["sqs:ListQueueTags"],
  },
  write: {
    table: ["dynamodb:PutItem", "dynamodb:UpdateItem"],
    bucket: ["s3:PutObject"],
    secret: ["secretsmanager:PutSecretValue"],
    queue: ["sqs:SendMessage"],
  },
  poll: { queue: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"] },
};

const kindOf = (app: App, name: string) =>
  (app.resources.find((each) => each.name === name) as Resource).kind;

export const typeOf = (app: App, name: string) => TYPES[kindOf(app, name)];

/** An app with up to `size` resources. */
export const appOf = (size = 6): fc.Arbitrary<App> =>
  fc
    .array(fc.constantFrom(...(Object.keys(TYPES) as Kind[])), { minLength: 1, maxLength: size })
    .chain((kinds) => {
      const resources = kinds.map((kind, index) => ({ name: `r${index}`, kind }));
      const possible = (Object.keys(ENDS) as Link["how"][]).flatMap((how) =>
        resources.flatMap((from) =>
          resources
            .filter(
              (to) =>
                from !== to &&
                ENDS[how][0].includes(from.kind) &&
                ENDS[how][1].includes(to.kind) &&
                // Terraform allows no cycle, and these two are in the blocks themselves.
                (!["variable", "redrive"].includes(how) || from.name < to.name),
            )
            .map((to): Link => ({ how, from: from.name, to: to.name })),
        ),
      );
      return fc.record({
        resources: fc.constant(resources),
        links: fc.subarray(possible).map((links) =>
          links.filter(
            // One block, one queue for its dead letters, one key and one parser.
            (link, index) =>
              !["redrive", "encrypt", "parse"].includes(link.how) ||
              links.findIndex((each) => each.how === link.how && each.from === link.from) === index,
          ),
        ),
      });
    });

/** The relations that a diagram of the app must have, as `from kind to`, sorted. */
export function expectedArrows({ links }: App): readonly string[] {
  const has = (how: Link["how"], from: string, to: string) =>
    links.some((link) => link.how === how && link.from === from && link.to === to);
  const arrows = new Set<string>();
  for (const { from, to } of links) {
    const arrow = (kind: string) => arrows.add(`${from} ${kind} ${to}`);
    if (has("source", from, to) || has("subscribe", from, to)) arrow("trigger");
    else if (has("redrive", from, to)) arrow("write");
    else if (has("encrypt", from, to)) arrow("uses");
    else if (has("parse", from, to)) arrow("invoke");
    else {
      const polls = has("poll", from, to) && !has("source", to, from);
      const reads = has("read", from, to) || polls;
      const writes = has("write", from, to) || polls;
      if (reads && writes) arrow("readwrite");
      else if (reads) arrow("read");
      else if (writes) arrow("write");
      else if (has("variable", from, to)) arrow("uses");
    }
  }
  return [...arrows].sort();
}

/** Ways to write an expression that has the value of another. */
const WRAPPED: readonly ((expression: string) => string)[] = [
  (each) => each,
  (each) => `"\${${each}}"`,
  (each) => `[${each}][0]`,
  (each) => `{ a = ${each}, b = "x" }.a`,
  (each) => `{ a = ${each} }["a"]`,
  (each) => `one([${each}])`,
  (each) => `try(${each}, null)`,
  (each) => `element([${each}, "x"], 0)`,
  (each) => `format("%s", ${each})`,
  (each) => `(true ? ${each} : "x")`,
  (each) => `[for item in [${each}] : item][0]`,
  (each) => `{ for name, item in { k = ${each} } : name => item }["k"]`,
  (each) => `merge({ a = "x" }, { a = ${each} }).a`,
  (each) => `concat(["x"], [${each}])[1]`,
  (each) => `flatten([["x"], [${each}]])[1]`,
  (each) => `lookup({ a = ${each} }, "a", "x")`,
  (each) => `coalesce(null, ${each})`,
  (each) => `split(",", join(",", [${each}]))[0]`,
  (each) => `jsondecode(jsonencode({ a = ${each} })).a`,
];

const REPEATS = ["none", "count", "for_each"] as const;
/** Ways to write a nested block with a value in it: as it is, or as a `dynamic` block over the value. */
const BLOCKS: readonly ((
  type: string,
  value: string,
  body: (value: string) => string,
) => string)[] = [
  (type, value, body) => `${type} {\n${body(value)}\n}`,
  (type, value, body) =>
    `dynamic "${type}" {\n for_each = [${value}]\n content {\n${body(`${type}.value`)}\n}\n}`,
  (type, value, body) =>
    `dynamic "${type}" {\n for_each = toset([${value}])\n content {\n${body(`${type}.key`)}\n}\n}`,
  (type, value, body) =>
    `dynamic "${type}" {\n for_each = { a = { b = ${value} } }\n iterator = each_one\n content {\n${body("each_one.value.b")}\n}\n}`,
];
const POLICIES = ["inline", "document", "managed", "in role"] as const;

/** How the facts are written. Each list is read round and round, one item for each use. */
export interface Style {
  /** The module of each resource: `""` for the root module. */
  readonly modules: readonly string[];
  readonly repeats: readonly (typeof REPEATS)[number][];
  readonly policies: readonly (typeof POLICIES)[number][];
  readonly wraps: readonly number[];
  readonly locals: readonly boolean[];
  readonly blocks: readonly number[];
  /** Whether a module's blocks are in the opposite order. */
  readonly reversed: boolean;
}

export const PLAIN: Style = {
  modules: [""],
  repeats: ["none"],
  policies: ["inline"],
  wraps: [0],
  locals: [false],
  blocks: [0],
  reversed: false,
};

const some = <T>(arbitrary: fc.Arbitrary<T>) => fc.array(arbitrary, { minLength: 1, maxLength: 7 });

export const styleOf = (fixed: Partial<Style> = {}): fc.Arbitrary<Style> =>
  fc
    .record({
      modules: some(fc.constantFrom("", "a", "b")),
      repeats: some(fc.constantFrom(...REPEATS)),
      policies: some(fc.constantFrom(...POLICIES)),
      wraps: some(fc.nat({ max: WRAPPED.length - 1 })),
      locals: some(fc.boolean()),
      blocks: some(fc.nat({ max: BLOCKS.length - 1 })),
      reversed: fc.boolean(),
    })
    .map((style) => ({ ...style, ...fixed }));

/** Writes the app as root module and child modules. */
export function render(app: App, style: Style = PLAIN): TestPlan["modules"] {
  const at = <T>(items: readonly T[], index: number) => items[index % items.length] as T;
  const moduleOf = new Map(
    app.resources.map(({ name }, index) => [name, at(style.modules, index)] as const),
  );
  const repeatOf = new Map(
    app.resources.map(({ name }, index) => [name, at(style.repeats, index)] as const),
  );
  const called = new Set([...moduleOf.values()].filter((each) => each !== ""));
  const blocks = new Map<string, string[]>([
    ["", []],
    ...[...called].map((each) => [each, []] as const),
  ] as [string, string[]][]);
  const inputs = new Map([...called].map((each) => [each, new Map<string, string>()]));
  const add = (module: string, block: string) => blocks.get(module)?.push(block);
  const declared = new Set<string>();
  let uses = 0;

  /** The attribute of a resource as an expression in `module`, through outputs and variables. */
  const attribute = (module: string, name: string, attr: string): string => {
    const home = moduleOf.get(name) as string;
    const repeat = repeatOf.get(name);
    const key = repeat === "count" ? "[1]" : repeat === "for_each" ? '["x"]' : "";
    const own = `${typeOf(app, name)}.${name}${key}.${attr}`;
    if (home === module) return own;
    const passed = `${name}_${attr}`;
    if (home !== "" && !declared.has(`${home} ${passed}`)) {
      declared.add(`${home} ${passed}`);
      add(home, `output "${passed}" {\n  value = ${own}\n}`);
    }
    const inRoot = home === "" ? own : `module.${home}.${passed}`;
    if (module === "") return inRoot;
    if (inputs.get(module)?.has(passed) !== true) {
      inputs.get(module)?.set(passed, inRoot);
      add(module, `variable "${passed}" {\n}`);
    }
    return `var.${passed}`;
  };
  const use = (module: string, name: string, attr: string): string => {
    const index = uses++;
    const written = (WRAPPED[at(style.wraps, index)] as (each: string) => string)(
      attribute(module, name, attr),
    );
    if (!at(style.locals, index)) return written;
    add(module, `locals {\n  use_${index} = ${written}\n}`);
    return `local.use_${index}`;
  };

  let nested = 0;
  const block = (type: string, value: string, body: (value: string) => string): string =>
    must(BLOCKS[at(style.blocks, nested++)])(type, value, body);

  for (const { name, kind } of app.resources) {
    const module = moduleOf.get(name) as string;
    const links = app.links.filter(({ from }) => from === name);
    const to = (how: Link["how"]) =>
      links.filter((link) => link.how === how).map((link) => link.to);
    const lines: string[] = [];
    const repeat = repeatOf.get(name);
    if (repeat === "count") lines.push("count = 2");
    if (repeat === "for_each") lines.push('for_each = toset(["x", "y"])');
    const [key] = to("encrypt");
    if (key !== undefined && kind !== "bucket") {
      const arn = use(module, key, "arn");
      if (kind === "table")
        lines.push(
          block(
            "server_side_encryption",
            arn,
            (value) => ` enabled = true\n kms_key_arn = ${value}`,
          ),
        );
      else lines.push(`${kind === "secret" ? "kms_key_id" : "kms_master_key_id"} = ${arn}`);
    }
    if (key !== undefined && kind === "bucket")
      add(
        module,
        `resource "aws_s3_bucket_server_side_encryption_configuration" "${name}" {
  bucket = ${use(module, name, "id")}
  rule {
    ${block(
      "apply_server_side_encryption_by_default",
      use(module, key, "arn"),
      (value) => ` sse_algorithm = "aws:kms"\n kms_master_key_id = ${value}`,
    )}
  }
}`,
      );
    const [dead] = to("redrive");
    if (dead !== undefined)
      lines.push(
        `redrive_policy = jsonencode({ deadLetterTargetArn = ${use(module, dead, "arn")}, maxReceiveCount = 3 })`,
      );
    const [parser] = to("parse");
    if (parser !== undefined)
      lines.push(
        `prompt_override_configuration = [{ override_lambda = ${use(module, parser, "arn")} }]`,
      );
    if (kind === "function") {
      lines.push(`function_name = "${name}-function"`, `role = aws_iam_role.${name}.arn`);
      const variables = to("variable");
      if (variables.length > 0)
        lines.push(
          `environment {\n  variables = {\n${variables
            .map((each) => `    V_${each} = ${use(module, each, "arn")}`)
            .join("\n")}\n  }\n}`,
        );
      const statements = links.flatMap(({ how, to: target }) => {
        const actions = ACTIONS[how]?.[kindOf(app, target)];
        return actions === undefined ? [] : [{ actions, target }];
      });
      const how = at(
        style.policies,
        app.resources.findIndex((each) => each.name === name),
      );
      const json = () =>
        `jsonencode({ Version = "2012-10-17", Statement = [${statements
          .map(
            ({ actions, target }) =>
              `{ Effect = "Allow", Action = ${JSON.stringify(actions)}, Resource = ${use(module, target, "arn")} }`,
          )
          .join(", ")}] })`;
      const isInRole = how === "in role" && statements.length > 0;
      add(
        module,
        `resource "aws_iam_role" "${name}" {
  assume_role_policy = "{}"${isInRole ? `\n  inline_policy {\n    name = "p"\n    policy = ${json()}\n  }` : ""}
}`,
      );
      if (statements.length > 0 && how === "inline")
        add(
          module,
          `resource "aws_iam_role_policy" "${name}" {\n  role = aws_iam_role.${name}.id\n  policy = ${json()}\n}`,
        );
      if (statements.length > 0 && how === "document") {
        add(
          module,
          `data "aws_iam_policy_document" "${name}" {\n${statements
            .map(({ actions, target }) =>
              block(
                "statement",
                use(module, target, "arn"),
                (value) => `    actions = ${JSON.stringify(actions)}\n    resources = [${value}]`,
              ),
            )
            .join("\n")}\n}`,
        );
        add(
          module,
          `resource "aws_iam_role_policy" "${name}" {\n  role = aws_iam_role.${name}.name\n  policy = data.aws_iam_policy_document.${name}.json\n}`,
        );
      }
      if (statements.length > 0 && how === "managed") {
        add(module, `resource "aws_iam_policy" "${name}" {\n  policy = ${json()}\n}`);
        add(
          module,
          `resource "aws_iam_role_policy_attachment" "${name}" {\n  role = aws_iam_role.${name}.name\n  policy_arn = aws_iam_policy.${name}.arn\n}`,
        );
      }
    }
    for (const target of to("source"))
      add(
        module,
        `resource "aws_lambda_event_source_mapping" "${name}_${target}" {
  event_source_arn = ${use(module, name, kind === "table" ? "stream_arn" : "arn")}
  function_name = ${use(module, target, "arn")}
}`,
      );
    for (const target of to("subscribe"))
      add(
        module,
        `resource "aws_sns_topic_subscription" "${name}_${target}" {
  topic_arn = ${use(module, name, "arn")}
  protocol = "${kindOf(app, target) === "queue" ? "sqs" : "lambda"}"
  endpoint = ${use(module, target, "arn")}
}`,
      );
    add(
      module,
      `resource "${typeOf(app, name)}" "${name}" {\n${lines.map((line) => `  ${line}`).join("\n")}\n}`,
    );
  }
  for (const module of called)
    add(
      "",
      `module "${module}" {\n  source = "./${module}"\n${[...(inputs.get(module) ?? [])]
        .map(([name, value]) => `  ${name} = ${value}`)
        .join("\n")}\n}`,
    );
  return Object.fromEntries(
    [...blocks].map(([module, each]) => [
      module,
      `${(style.reversed ? each.toReversed() : each).join("\n\n")}\n`,
    ]),
  );
}

/** The app's name of an element by its id, which ends in it. */
export const nameOf = (id: string): string =>
  (/R(\d+)$/.exec(id) ?? [])[1]?.replace(/^/, "r") ?? id;
