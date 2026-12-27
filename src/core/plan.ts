import { compare } from "./compare.js";
import { InputError } from "./errors.js";
import { parseExpression } from "./hcl.js";
import type { Block as HclBlock, Body, Expr } from "./hcl.js";
import { isJsonObject } from "./ir.js";
import type { Json, JsonObject } from "./ir.js";
import type { Overlay } from "./source.js";

/** One `resource`, `data` or `ephemeral` block. `count` and `for_each` do not split it. */
export interface ConfigBlock {
  readonly root: string;
  readonly module: ConfigModule;
  /** `module.api.aws_lambda_function.api`, with no instance keys. */
  readonly address: string;
  readonly type: string;
  readonly name: string;
  /** Whether it reads something, as `data` and `ephemeral` blocks do, and is no resource. */
  readonly data: boolean;
  readonly body: Body;
  readonly forEach: Expr | undefined;
  readonly providerKey: string | undefined;
}

export interface ModuleCall {
  readonly module: ConfigModule;
  readonly inputs: ReadonlyMap<string, Expr>;
  /** Whether it has `count` or `for_each`, so that its name alone is a collection. */
  readonly repeated: boolean;
  readonly forEach: Expr | undefined;
}

/** A module as the configuration calls it once: two calls of one source are two of these. */
export interface ConfigModule {
  /** Names of the module calls from the root module, which has none. */
  readonly path: readonly string[];
  readonly blocks: readonly ConfigBlock[];
  readonly calls: ReadonlyMap<string, ModuleCall>;
  /** Defaults, for the variables that have one. */
  readonly defaults: ReadonlyMap<string, Expr>;
  /** Types of the variables, for those that the module's source gives one. */
  readonly types: ReadonlyMap<string, Expr>;
  readonly outputs: ReadonlyMap<string, Expr>;
  /** Undefined without the module's source: the plan JSON does not describe locals. */
  readonly locals: ReadonlyMap<string, Expr> | undefined;
}

export type Key = string | number | undefined;

/** One planned instance of a managed block. */
export interface Instance {
  /** The key of each module call on the way, and then the block's own. */
  readonly keys: readonly Key[];
  readonly values: JsonObject;
}

/** One root module with a plan. */
export interface Plan {
  readonly root: string;
  readonly module: ConfigModule;
  /** Every module of the configuration, the root module first. */
  readonly modules: readonly ConfigModule[];
  /** Values of the root module's variables. */
  readonly variables: ReadonlyMap<string, Json>;
  /** Managed blocks with a planned instance, in address order. */
  readonly planned: ReadonlyMap<ConfigBlock, readonly Instance[]>;
  /** Region of each provider configuration, by its key, as an expression of the root module. */
  readonly regions: ReadonlyMap<string, Expr>;
  readonly backend: HclBlock | undefined;
  readonly warnings: readonly string[];
}

export const PLAN_HINT =
  "Run `terraform plan -out=plan.tfplan` and `terraform show -json plan.tfplan > plan.json`, and pass " +
  "plan.json with --plan.";

const objects = (value: Json | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isJsonObject) : isJsonObject(value) ? [value] : [];

const objectAt = (value: JsonObject, key: string): JsonObject => {
  const found = value[key];
  return isJsonObject(found) ? found : {};
};

const literal = (value: Json): Expr => {
  if (Array.isArray(value)) return { type: "list", items: value.map(literal) };
  if (isJsonObject(value))
    return {
      type: "object",
      entries: Object.entries(value).map(([key, each]) => [
        { type: "literal", value: key },
        literal(each),
      ]),
    };
  return { type: "literal", value };
};

/**
 * The references of an expression. The plan JSON lists `a.b.c` and then every shorter form of it down
 * to the block, so only those that no longer one starts with say something.
 */
function mentioned(references: readonly Json[]): readonly Expr[] {
  const texts = references.filter((each) => typeof each === "string");
  const longest = texts.filter(
    (text) =>
      !texts.some((other) => /^[.[]/.test(other.slice(text.length)) && other.startsWith(text)),
  );
  return longest.map((text) => {
    try {
      return parseExpression(text);
    } catch {
      return { type: "mentions", refs: [] };
    }
  });
}

/** The expression of `{ constant_value }`, `{ references }` or both; undefined for a nested block. */
export function expressionOf(json: Json | undefined): Expr | undefined {
  if (!isJsonObject(json)) return undefined;
  const value = json.constant_value === undefined ? undefined : literal(json.constant_value);
  if (Array.isArray(json.references))
    return { type: "mentions", refs: mentioned(json.references), value };
  if (value !== undefined) return value;
  return Object.keys(json).length === 0 ? { type: "mentions", refs: [] } : undefined;
}

/** `expressions` of the plan JSON as the body of a block. */
export function bodyOf(expressions: JsonObject): Body {
  const attributes = new Map<string, Expr>();
  const blocks: HclBlock[] = [];
  for (const [name, json] of Object.entries(expressions)) {
    const expression = expressionOf(json);
    if (expression === undefined)
      for (const nested of objects(json))
        blocks.push({ type: name, labels: [], body: bodyOf(nested) });
    else attributes.set(name, expression);
  }
  return { attributes, blocks };
}

const expressionsOf = (json: JsonObject): Map<string, Expr> =>
  new Map(
    Object.entries(json).map(([name, each]) => [
      name,
      // A block that a module takes as an argument is an object there.
      expressionOf(each) ?? literal(null),
    ]),
  );

const addressOf = (modules: readonly string[], local: string) =>
  [...modules.map((name) => `module.${name}`), local].join(".");

function moduleOf(root: string, path: readonly string[], config: JsonObject, overlay: Overlay) {
  const source = overlay.module(
    path,
    new Set([
      ...objects(config.resources).flatMap(({ address, mode }) =>
        typeof address === "string" && mode !== "data" ? [address] : [],
      ),
      ...Object.keys(objectAt(config, "module_calls")).map((name) => `module.${name}`),
    ]),
  );
  const blocks: ConfigBlock[] = [];
  const calls = new Map<string, ModuleCall>();
  const module: ConfigModule = {
    path,
    blocks,
    calls,
    defaults: new Map(
      Object.entries(objectAt(config, "variables")).flatMap(([name, variable]) =>
        isJsonObject(variable) && variable.default !== undefined
          ? [[name, literal(variable.default)] as const]
          : [],
      ),
    ),
    outputs: overlay.outputs(
      path,
      new Map(
        Object.entries(objectAt(config, "outputs")).flatMap(([name, output]) => {
          const expression = isJsonObject(output) ? expressionOf(output.expression) : undefined;
          return expression === undefined ? [] : [[name, expression] as const];
        }),
      ),
    ),
    locals: source?.locals,
    types: source?.types ?? new Map(),
  };
  for (const resource of objects(config.resources)) {
    const { address: local, type, name, mode } = resource;
    if (typeof local !== "string" || typeof type !== "string" || typeof name !== "string") continue;
    const json = {
      body: bodyOf(objectAt(resource, "expressions")),
      forEach: expressionOf(resource.for_each_expression),
    };
    blocks.push({
      root,
      module,
      address: addressOf(path, local),
      type,
      name,
      data: mode === "data",
      ...overlay.block(path, local, json),
      providerKey:
        typeof resource.provider_config_key === "string" ? resource.provider_config_key : undefined,
    });
  }
  for (const { type, name, body, forEach } of source?.ephemerals ?? [])
    blocks.push({
      root,
      module,
      address: addressOf(path, `ephemeral.${type}.${name}`),
      type,
      name,
      data: true,
      body,
      forEach,
      providerKey: undefined,
    });
  blocks.sort((a, b) => compare(a.address, b.address));
  for (const [name, call] of Object.entries(objectAt(config, "module_calls")).sort(([a], [b]) =>
    compare(a, b),
  )) {
    if (!isJsonObject(call)) continue;
    calls.set(name, {
      module: moduleOf(root, [...path, name], objectAt(call, "module"), overlay),
      repeated: call.for_each_expression !== undefined || call.count_expression !== undefined,
      ...overlay.call(path, name, {
        inputs: expressionsOf(objectAt(call, "expressions")),
        forEach: expressionOf(call.for_each_expression),
      }),
    });
  }
  return module;
}

const keyOf = (value: Json | undefined): Key =>
  typeof value === "string" || typeof value === "number" ? value : undefined;

/** `module.a["k"].module.b` → the calls and their keys. */
function moduleSteps(address: string): { names: string[]; keys: Key[] } {
  const names: string[] = [];
  const keys: Key[] = [];
  // The word `module` and the name of a call take turns, and a call can be named `module`.
  let named = false;
  const visit = (expression: Expr) => {
    if (expression.type === "attribute") {
      visit(expression.of);
      named = !named;
      if (!named) return;
      names.push(expression.name);
      keys.push(undefined);
    } else if (expression.type === "index") {
      visit(expression.of);
      if (expression.key.type === "literal") keys[keys.length - 1] = keyOf(expression.key.value);
    }
  };
  visit(parseExpression(address));
  return { names, keys };
}

function* plannedResources(
  module: JsonObject,
  names: readonly string[] = [],
  keys: readonly Key[] = [],
): Generator<{ address: string; instance: Instance }> {
  for (const resource of objects(module.resources)) {
    const { type, name, mode } = resource;
    if (typeof type !== "string" || typeof name !== "string" || mode === "data") continue;
    yield {
      address: addressOf(names, `${type}.${name}`),
      instance: { keys: [...keys, keyOf(resource.index)], values: objectAt(resource, "values") },
    };
  }
  for (const child of objects(module.child_modules)) {
    if (typeof child.address !== "string") continue;
    const steps = moduleSteps(child.address);
    yield* plannedResources(child, steps.names, steps.keys);
  }
}

const withDescendants = (module: ConfigModule): ConfigModule[] => [
  module,
  ...[...module.calls.values()].flatMap((call) => withDescendants(call.module)),
];

/** Every expression that the modules have, without the defaults of variables, which are values. */
export function* expressionsIn(modules: readonly ConfigModule[]): Generator<Expr> {
  const inBody = function* ({ attributes, blocks }: Body): Generator<Expr> {
    yield* attributes.values();
    for (const { body } of blocks) yield* inBody(body);
  };
  for (const { blocks, calls, outputs, locals } of modules) {
    for (const { body } of blocks) yield* inBody(body);
    for (const { inputs } of calls.values()) yield* inputs.values();
    yield* outputs.values();
    if (locals !== undefined) yield* locals.values();
  }
}

/** Throws unless `json` is what `terraform show -json <plan file>` writes. */
export function assertPlan(json: Json, file: string): asserts json is JsonObject {
  if (
    !isJsonObject(json) ||
    !isJsonObject(json.configuration) ||
    !isJsonObject(json.planned_values)
  )
    throw new InputError(`${file} is not the JSON of a Terraform plan.`, PLAN_HINT);
  const version = json.format_version;
  if (typeof version !== "string" || !version.startsWith("1."))
    throw new InputError(
      `${file} has the plan format version ${JSON.stringify(version ?? null)}; only 1.x is supported.`,
      PLAN_HINT,
    );
  if (json.errored === true)
    throw new InputError(
      `${file} is the plan of a run that failed, so it is not complete.`,
      "Fix the error that `terraform plan` reports, and write the plan again.",
    );
}

/** Reads the output of `terraform show -json <plan file>` for the root module that is called `root`. */
export function readPlan(json: Json, file: string, root: string, overlay: Overlay): Plan {
  assertPlan(json, file);
  const configuration = objectAt(json, "configuration");
  const module = moduleOf(root, [], objectAt(configuration, "root_module"), overlay);
  const modules = withDescendants(module);
  const instances = new Map<string, Instance[]>();
  for (const { address, instance } of plannedResources(
    objectAt(objectAt(json, "planned_values"), "root_module"),
  ))
    instances.set(address, [...(instances.get(address) ?? []), instance]);
  return {
    root,
    module,
    modules,
    variables: new Map(
      Object.entries(objectAt(json, "variables")).flatMap(([name, variable]) =>
        isJsonObject(variable) && variable.value !== undefined
          ? [[name, variable.value] as const]
          : [],
      ),
    ),
    planned: new Map(
      modules
        .flatMap(({ blocks }) => blocks)
        .filter(({ data }) => !data)
        .sort((a, b) => compare(a.address, b.address))
        .flatMap((block) => {
          // A block with `count = 0`, or in a module with it, is configured but not planned.
          const planned = instances.get(block.address);
          return planned === undefined ? [] : [[block, planned] as const];
        }),
    ),
    regions: new Map(
      Object.entries(objectAt(configuration, "provider_config")).flatMap(([key, provider]) => {
        // A provider in a child module can only take its region from there; Terraform calls that legacy.
        const region =
          isJsonObject(provider) && provider.module_address === undefined
            ? expressionOf(objectAt(provider, "expressions").region)
            : undefined;
        return region === undefined ? [] : [[key, region] as const];
      }),
    ),
    backend: overlay.backend(),
    warnings: overlay.warnings(),
  };
}
