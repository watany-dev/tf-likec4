import type { PlanInput } from "../src/core/index.js";
import { parseHcl } from "../src/core/hcl.js";
import type { Block, Body, Expr } from "../src/core/hcl.js";
import { isJsonObject } from "../src/core/ir.js";
import type { Json } from "../src/core/ir.js";

/**
 * Makes the plan JSON of a configuration without Terraform, for tests of single rules.
 * `tests/plans.test.ts` compares it with what Terraform wrote for every fixture.
 */

type JsonRecord = Record<string, Json>;

/** The names that an expression refers to, as Terraform lists them: each and every shorter form of it. */
function references(expression: Expr, own: ReadonlySet<string> = new Set(["*"])): string[] {
  const chain = (each: Expr): { head: string; steps: string[] } | undefined => {
    if (each.type === "variable") return { head: each.name, steps: [] };
    if (each.type === "attribute") {
      const of = chain(each.of);
      return of && { ...of, steps: [...of.steps, `.${each.name}`] };
    }
    if (each.type === "index" && each.key.type === "literal") {
      const of = chain(each.of);
      return of && { ...of, steps: [...of.steps, `[${JSON.stringify(each.key.value)}]`] };
    }
    return undefined;
  };
  const found = chain(expression);
  if (found !== undefined) {
    if (own.has(found.head)) return [];
    const { head, steps } = found;
    // A resource is `type.name`, `data.type.name` and a module's output `module.name.output`.
    const least = head === "data" ? 2 : head === "module" ? 1 : 1;
    const names: string[] = [];
    for (let length = steps.length; length >= least; length--)
      names.push([head, ...steps.slice(0, length)].join(""));
    return names;
  }
  const inner = (more: readonly string[], ...expressions: (Expr | undefined)[]) =>
    expressions.flatMap((each) =>
      each === undefined ? [] : references(each, new Set([...own, ...more])),
    );
  switch (expression.type) {
    case "literal":
    case "variable":
      return [];
    case "template":
      return inner([], ...expression.parts);
    case "directive":
      return inner(expression.names, ...expression.parts);
    case "attribute":
    case "unary":
      return inner([], expression.of);
    case "index":
      return inner([], expression.of, expression.key);
    case "splat":
      return inner([], expression.of, expression.each);
    case "call":
      return inner([], ...expression.args);
    case "list":
      return inner([], ...expression.items);
    case "object":
      return inner([], ...expression.entries.flat());
    case "for": {
      const names = [expression.value, ...(expression.key === undefined ? [] : [expression.key])];
      return [
        ...inner([], expression.in),
        ...inner(names, expression.keyed, expression.each, expression.where),
      ];
    }
    case "conditional":
      return inner([], expression.if, expression.yes, expression.no);
    case "binary":
      return inner([], expression.left, expression.right);
    case "mentions":
      return inner([], ...expression.refs);
  }
}

/** The value of an expression of literals, or undefined. */
function constant(expression: Expr): Json | undefined {
  if (expression.type === "literal") return expression.value;
  if (expression.type === "list") {
    const items = expression.items.map(constant);
    return items.every((item) => item !== undefined) ? items : undefined;
  }
  if (expression.type === "object") {
    const entries = expression.entries.map(([key, value]) => [constant(key), constant(value)]);
    return entries.every((entry) => entry.every((each) => each !== undefined))
      ? (Object.fromEntries(entries) as Json)
      : undefined;
  }
  if (expression.type === "call" && ["toset", "tolist", "tomap"].includes(expression.name))
    return constant(expression.args[0] as Expr);
  return undefined;
}

const unique = (names: readonly string[]) => [...new Set(names)];

function expressionJson(expression: Expr): Json {
  const value = expression.type === "call" ? undefined : constant(expression);
  if (value !== undefined) return value === null ? {} : { constant_value: value };
  const names = unique(references(expression));
  // `x || true` has a value whatever `x` is, and Terraform writes both.
  const always =
    expression.type === "binary" && expression.operator === "||" && constant(expression.right);
  return {
    ...(always === true ? { constant_value: true } : {}),
    ...(names.length === 0 ? {} : { references: names }),
  };
}

/** Arguments that the provider's schema has as a list, and that a configuration writes as blocks. */
const LISTS: Readonly<Record<string, readonly string[]>> = {
  aws_guardduty_malware_protection_plan: ["actions"],
  aws_default_route_table: ["route"],
  aws_default_security_group: ["egress", "ingress"],
  aws_network_acl: ["egress", "ingress"],
  aws_route_table: ["route"],
  aws_security_group: ["egress", "ingress"],
};

/** What the blocks of such an argument refer to, all in one, without the blocks that are in them. */
function withLists(type: string, expressions: JsonRecord): JsonRecord {
  const refs = (blocks: Json): string[] =>
    (blocks as JsonRecord[]).flatMap((block) =>
      Object.values(block).flatMap((json) =>
        isJsonObject(json) ? ((json.references as string[] | undefined) ?? []) : [],
      ),
    );
  return Object.fromEntries(
    Object.entries(expressions).map(([name, json]) =>
      LISTS[type]?.includes(name) === true && Array.isArray(json)
        ? [name, refs(json).length === 0 ? {} : { references: unique(refs(json)) }]
        : [name, json],
    ),
  );
}

const optional = (key: string, record: JsonRecord): JsonRecord =>
  Object.keys(record).length === 0 ? {} : { [key]: record };

const META = ["count", "for_each", "provider", "depends_on", "lifecycle"];

function expressionsJson({ attributes, blocks }: Body, meta: readonly string[] = []): JsonRecord {
  const json: JsonRecord = {};
  for (const [name, expression] of attributes)
    if (!meta.includes(name)) {
      const each = expressionJson(expression);
      if (expression.type !== "literal" || expression.value !== null) json[name] = each;
    }
  for (const { type, body } of blocks)
    if (type !== "dynamic" && !meta.includes(type))
      json[type] = [...((json[type] as Json[] | undefined) ?? []), expressionsJson(body)];
  return json;
}

export type Keys = readonly (string | number)[] | undefined;

/** The keys of the instances that `count` or `for_each` makes, or `given` when only a value tells. */
function keysOf({ attributes }: Body, given: Keys): Keys {
  if (given !== undefined) return given;
  const count = attributes.get("count");
  const forEach = attributes.get("for_each");
  if (count !== undefined) {
    const value = constant(count);
    return Array.from({ length: typeof value === "number" ? value : 1 }, (_, index) => index);
  }
  if (forEach === undefined) return undefined;
  const value = constant(forEach);
  if (Array.isArray(value)) return value.map(String);
  return isJsonObject(value) ? Object.keys(value) : ["a"];
}

const suffix = (key: string | number | undefined) =>
  key === undefined ? "" : `[${JSON.stringify(key)}]`;

function valuesJson({ attributes, blocks }: Body): JsonRecord {
  const values: JsonRecord = {};
  for (const [name, expression] of attributes) {
    const value = constant(expression);
    if (value !== undefined && !META.includes(name)) values[name] = value;
  }
  for (const { type, body } of blocks)
    if (type !== "dynamic" && !META.includes(type))
      values[type] = [...((values[type] as Json[] | undefined) ?? []), valuesJson(body)];
  return values;
}

export interface TestPlan {
  /** The text of each module by the calls to it joined by `.`; `""` is the root module. */
  readonly modules: Readonly<Record<string, string>>;
  readonly root?: string;
  readonly environment?: string;
  readonly variables?: Readonly<Record<string, Json>>;
  /** The keys of blocks and calls whose `count` or `for_each` only a value tells, by address. */
  readonly keys?: Readonly<Record<string, Keys>>;
  /** Leaves out the `.tf` files. */
  readonly planOnly?: boolean;
  /** Attributes that the plan has for an instance beside those of the configuration, by its address. */
  readonly values?: Readonly<Record<string, JsonRecord>>;
}

/** The plan JSON of the modules. */
export function planJson({ modules, variables = {}, keys = {}, values = {} }: TestPlan): Json {
  const bodies = new Map(
    Object.entries(modules).map(([path, text]) => [path, parseHcl(text)] as const),
  );
  const ofType = (body: Body, type: string) => body.blocks.filter((each) => each.type === type);
  const module = (path: string): JsonRecord => {
    const body = bodies.get(path) ?? { attributes: new Map(), blocks: [] };
    const resources = body.blocks
      .filter(({ type }) => type === "resource" || type === "data")
      .map(({ type: mode, labels: [type = "", name = ""], body: block }): Json => {
        const address = [...(mode === "data" ? ["data"] : []), type, name].join(".");
        const provider = block.attributes.get("provider");
        const forEach = block.attributes.get("for_each");
        const count = block.attributes.get("count");
        return {
          address,
          mode: mode === "data" ? "data" : "managed",
          type,
          name,
          provider_config_key:
            provider === undefined
              ? (type.split("_")[0] as string)
              : (references(provider)[0] ?? type.split("_")[0] ?? ""),
          ...optional("expressions", withLists(type, expressionsJson(block, META))),
          ...(forEach === undefined || references(forEach).length === 0
            ? {}
            : { for_each_expression: expressionJson(forEach) }),
          ...(count === undefined ? {} : { count_expression: expressionJson(count) }),
        };
      });
    const calls = ofType(body, "module").map(({ labels: [name = ""], body: call }) => {
      const forEach = call.attributes.get("for_each");
      const count = call.attributes.get("count");
      const source = constant(call.attributes.get("source") ?? { type: "literal", value: "./m" });
      const inputs = expressionsJson(call, ["source", "version", "providers", ...META]);
      return [
        name,
        {
          source: source as Json,
          ...optional("expressions", inputs),
          ...(forEach === undefined ? {} : { for_each_expression: expressionJson(forEach) }),
          ...(count === undefined ? {} : { count_expression: expressionJson(count) }),
          module: module(path === "" ? name : `${path}.${name}`),
        },
      ] as const;
    });
    const section = (type: string, json: (block: Block) => Json) =>
      optional(
        `${type}s`,
        Object.fromEntries(ofType(body, type).map((block) => [block.labels[0] ?? "", json(block)])),
      );
    return {
      resources,
      ...(calls.length === 0 ? {} : { module_calls: Object.fromEntries(calls) }),
      ...section("output", ({ body: output }) => ({
        expression: expressionJson(output.attributes.get("value") as Expr),
      })),
      ...section("variable", ({ body: variable }) => {
        const fallback = variable.attributes.get("default");
        const value = fallback === undefined ? undefined : constant(fallback);
        return value === undefined ? {} : { default: value };
      }),
    };
  };
  const planned = (path: string, address: string): JsonRecord => {
    const body = bodies.get(path) ?? { attributes: new Map(), blocks: [] };
    const under = (local: string) => (address === "" ? local : `${address}.${local}`);
    const resources = ofType(body, "resource").flatMap(
      ({ labels: [type = "", name = ""], body: block }) =>
        (keysOf(block, keys[under(`${type}.${name}`)]) ?? [undefined]).map((key): Json => {
          const own = `${under(`${type}.${name}`)}${suffix(key)}`;
          return {
            address: own,
            mode: "managed",
            type,
            name,
            ...(key === undefined ? {} : { index: key }),
            values: { ...valuesJson(block), ...values[own] },
          };
        }),
    );
    const children = ofType(body, "module").flatMap(({ labels: [name = ""], body: call }) =>
      (keysOf(call, keys[under(`module.${name}`)]) ?? [undefined]).map((key) => {
        const own = `${under(`module.${name}`)}${suffix(key)}`;
        return { address: own, ...planned(path === "" ? name : `${path}.${name}`, own) };
      }),
    );
    return { resources, ...(children.length === 0 ? {} : { child_modules: children }) };
  };
  const root = bodies.get("") ?? { attributes: new Map(), blocks: [] };
  const defaults = ofType(root, "variable").flatMap(({ labels: [name = ""], body }) => {
    const fallback = body.attributes.get("default");
    const value = fallback === undefined ? undefined : constant(fallback);
    return value === undefined || value === null ? [] : [[name, { value }] as const];
  });
  return {
    format_version: "1.2",
    terraform_version: "1.17.3",
    variables: {
      ...Object.fromEntries(defaults),
      ...Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, { value }])),
    },
    planned_values: { root_module: planned("", "") },
    configuration: {
      provider_config: Object.fromEntries(
        ofType(root, "provider").map(({ labels: [name = ""], body }) => {
          const alias = body.attributes.get("alias");
          const key =
            alias === undefined ? name : `${name}.${JSON.stringify(constant(alias)).slice(1, -1)}`;
          return [key, { name, expressions: expressionsJson(body, ["alias"]) }];
        }),
      ),
      root_module: module(""),
    },
  };
}

/** The input of `generate` for one root module: the text of its `.tf` file, or all that a test sets. */
export function planOf(given: string | TestPlan): PlanInput {
  const plan: TestPlan = typeof given === "string" ? { modules: { "": given } } : given;
  return {
    environment: plan.environment,
    root: plan.root ?? "terraform",
    file: "plan.json",
    plan: planJson(plan),
    sources:
      plan.planOnly === true
        ? new Map()
        : new Map(
            Object.entries(plan.modules).map(([path, text]) => [
              path,
              [{ name: path === "" ? "main.tf" : `${path}/main.tf`, text }],
            ]),
          ),
  };
}

/** A relation of a model, as `from kind to`, or with `via` and confidence too. */
export interface TestRelation {
  readonly from: string;
  readonly kind: string;
  readonly to: string;
  readonly via: string;
  readonly confidence: string;
  readonly evidence: readonly string[];
}

/** Reads the relations of a `model.c4` without LikeC4. */
export function relationsOf(model: string): readonly TestRelation[] {
  const lines = model.split("\n");
  return lines.flatMap((line, index) => {
    const head = /^ +(\S+) -\[(\w+)\]-> (\S+) \{$/.exec(line);
    if (head === null) return [];
    const body: string[] = [];
    for (let at = index + 2; !/^ +\}$/.test(lines[at] ?? "}"); at++)
      body.push((lines[at] as string).trim());
    const all = (key: string) =>
      body
        .filter((each) => each.startsWith(`${key} '`))
        .map((each) => each.slice(key.length + 2, -1).replaceAll(/\\(.)/g, "$1"));
    return [
      {
        from: head[1] as string,
        kind: head[2] as string,
        to: head[3] as string,
        via: all("via")[0] ?? "",
        confidence: all("confidence")[0] ?? "",
        evidence: all("evidence"),
      },
    ];
  });
}

export const arrows = (model: string): readonly string[] =>
  relationsOf(model).map(({ from, kind, to }) => `${from} ${kind} ${to}`);

export interface TestElement {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly address: string;
  readonly description: string;
  readonly types: readonly string[];
}

/** Reads the elements of a `model.c4` without LikeC4, `<module>.<id>` when there are several modules. */
export function elementsOf(model: string): readonly TestElement[] {
  const lines = model.split("\n");
  const from = lines.indexOf("model {");
  const to = lines.indexOf("}", from);
  const elements: TestElement[] = [];
  for (let at = from; at < to; at++) {
    const head = /^ {4}(\w+) = (\w+) '(.*)' \{$/.exec(lines[at] as string);
    if (head === null) continue;
    let address = "";
    let description = "";
    let types: string[] = [];
    for (at++; lines[at] !== "    }"; at++) {
      const line = lines[at] as string;
      address = /^ +tfAddress '(.*)'$/.exec(line)?.[1] ?? address;
      description = /^ +description '(.*)'$/.exec(line)?.[1] ?? description;
      types = /^ +tfTypes '(.*)'$/.exec(line)?.[1]?.split(", ") ?? types;
    }
    elements.push({
      id: head[1] as string,
      kind: head[2] as string,
      title: head[3] as string,
      address: address.replaceAll(/\\(.)/g, "$1"),
      description: description.replaceAll(/\\(.)/g, "$1"),
      types,
    });
  }
  return elements;
}
