import { compare } from "./compare.js";
import { HclError, parseHcl } from "./hcl.js";
import type { Block, Body, Expr } from "./hcl.js";
import { isJsonObject } from "./ir.js";
import type { Json } from "./ir.js";

/** A `.tf` or `.tf.json` file of a module, by its name as messages show it. */
export interface SourceFile {
  readonly name: string;
  readonly text: string;
}

/** The files of each module, by the names of the module calls to it joined by `.`; `""` is the root. */
export type Sources = ReadonlyMap<string, readonly SourceFile[]>;

/** Every module call of a plan, a call before those in its module. */
export function moduleCalls(
  plan: Json,
): readonly { readonly path: readonly string[]; readonly source: string }[] {
  const at = (module: Json | undefined, path: readonly string[]): ReturnType<typeof moduleCalls> =>
    isJsonObject(module) && isJsonObject(module.module_calls)
      ? Object.entries(module.module_calls).flatMap(([name, call]) =>
          isJsonObject(call) && typeof call.source === "string"
            ? [{ path: [...path, name], source: call.source }, ...at(call.module, [...path, name])]
            : [],
        )
      : [];
  return isJsonObject(plan) && isJsonObject(plan.configuration)
    ? at(plan.configuration.root_module, [])
    : [];
}

interface FromPlan {
  readonly body: Body;
  readonly forEach: Expr | undefined;
}

/** An `ephemeral` block, which the plan JSON names in references and has nowhere else. */
export interface Ephemeral extends FromPlan {
  readonly type: string;
  readonly name: string;
}

interface CallFromPlan {
  readonly inputs: ReadonlyMap<string, Expr>;
  readonly forEach: Expr | undefined;
}

/**
 * What the `.tf` files add to the configuration in the plan JSON, which names what an expression
 * refers to and leaves out the expression, the locals, the `ephemeral` blocks, and what is in a
 * `dynamic` block. Each method gives back what the plan has when the files do not describe the same.
 */
export interface Overlay {
  /** `declared` are the resources and module calls that the plan has in the module. */
  readonly module: (
    path: readonly string[],
    declared: ReadonlySet<string>,
  ) =>
    | {
        readonly locals: ReadonlyMap<string, Expr>;
        /** The `type` of each variable that has one. */
        readonly types: ReadonlyMap<string, Expr>;
        readonly ephemerals: readonly Ephemeral[];
      }
    | undefined;
  readonly outputs: (
    path: readonly string[],
    fromPlan: ReadonlyMap<string, Expr>,
  ) => ReadonlyMap<string, Expr>;
  readonly block: (path: readonly string[], local: string, fromPlan: FromPlan) => FromPlan;
  readonly call: (path: readonly string[], name: string, fromPlan: CallFromPlan) => CallFromPlan;
  /** The `backend` block of the root module: where its state is. */
  readonly backend: () => Block | undefined;
  readonly warnings: () => readonly string[];
}

/** For a plan alone. */
export const NO_SOURCE: Overlay = {
  module: () => undefined,
  outputs: (_, fromPlan) => fromPlan,
  block: (_path, _local, fromPlan) => fromPlan,
  call: (_path, _name, fromPlan) => fromPlan,
  backend: () => undefined,
  warnings: () => [],
};

const META_ARGUMENTS = new Set(["count", "for_each", "provider", "depends_on"]);
const META_BLOCKS = new Set(["lifecycle", "provisioner", "connection"]);
const CALL_ARGUMENTS = new Set([
  "source",
  "version",
  "providers",
  "count",
  "for_each",
  "depends_on",
]);

/**
 * `a.b[0].c` → `["a", "b", "c"]`: the names of a chain up to its first index by an expression, where
 * Terraform ends a reference.
 */
function chainOf(expression: Expr): readonly string[] | undefined {
  if (expression.type === "variable") return [expression.name];
  if (expression.type !== "attribute" && expression.type !== "index") return undefined;
  const of = chainOf(expression.of);
  return of === undefined || expression.type === "index" || endsInIndex(expression.of)
    ? of
    : [...of, expression.name];
}

/** Whether an expression is an index by an expression, or something of what one gives. */
const endsInIndex = (expression: Expr): boolean =>
  (expression.type === "index" && expression.key.type !== "literal") ||
  ((expression.type === "attribute" || expression.type === "index") && endsInIndex(expression.of));

/** How many names of a chain say what it refers to, by the first. */
const SUBJECT_LENGTH: Readonly<Record<string, number>> = { data: 3, ephemeral: 3, module: 3 };

function childrenOf(expression: Expr): readonly Expr[] {
  switch (expression.type) {
    case "literal":
    case "variable":
      return [];
    case "template":
    case "directive":
      return expression.parts;
    case "attribute":
      return [expression.of];
    case "index":
      return [expression.of, expression.key];
    case "splat":
      return [expression.of, expression.each];
    case "call":
      return expression.args;
    case "list":
      return expression.items;
    case "object":
      return expression.entries.flat();
    case "for":
      return [expression.keyed, expression.each, expression.where].filter(
        (each) => each !== undefined,
      );
    case "conditional":
      return [expression.if, expression.yes, expression.no];
    case "unary":
      return [expression.of];
    case "binary":
      return [expression.left, expression.right];
    case "mentions":
      return expression.refs;
  }
}

/** What an expression refers to, as `aws_sqs_queue.jobs` or `var.name`, without what it names itself. */
export function subjectsOf(
  expression: Expr,
  own: ReadonlySet<string> = new Set(["*"]),
  into = new Set<string>(),
): Set<string> {
  const chain = chainOf(expression);
  if (chain !== undefined) {
    const [head = ""] = chain;
    if (!own.has(head)) into.add(chain.slice(0, SUBJECT_LENGTH[head] ?? 2).join("."));
    // The keys of the indexes on the way refer to things of their own.
    for (let at = expression; at.type === "attribute" || at.type === "index"; at = at.of)
      if (at.type === "index") subjectsOf(at.key, own, into);
    return into;
  }
  if (expression.type === "for") subjectsOf(expression.in, own, into);
  const inner =
    expression.type === "for"
      ? new Set([
          ...own,
          expression.value,
          ...(expression.key === undefined ? [] : [expression.key]),
        ])
      : expression.type === "directive"
        ? new Set([...own, ...expression.names])
        : own;
  for (const child of childrenOf(expression)) subjectsOf(child, inner, into);
  return into;
}

/** The texts that an expression has written in it. */
export function* textsIn(expression: Expr): Generator<string> {
  if (expression.type === "literal" && typeof expression.value === "string") yield expression.value;
  if (expression.type === "for") yield* textsIn(expression.in);
  for (const child of childrenOf(expression)) yield* textsIn(child);
}

const isWithin = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  [...a].every((each) => b.has(each));

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && isWithin(a, b);

/** Whether the plan can have been made from `source`, as far as the plan tells. */
function agree(source: Expr | undefined, plan: Expr | undefined): boolean {
  if (source === undefined || plan === undefined)
    return (
      source === plan ||
      (source?.type === "literal" && source.value === null) ||
      (plan?.type === "mentions" && plan.refs.length === 0)
    );
  if (source.type === "literal" && plan.type === "literal") return source.value === plan.value;
  return same(subjectsOf(source), subjectsOf(plan));
}

/** `agree` for `for_each`, which the plan leaves out when it refers to nothing. */
const agreeOnKeys = (source: Expr | undefined, plan: Expr | undefined): boolean =>
  same(
    source === undefined ? new Set() : subjectsOf(source),
    plan === undefined ? new Set() : subjectsOf(plan),
  );

const blockSubjects = ({ attributes, blocks }: Body, into = new Set<string>()): Set<string> => {
  for (const each of attributes.values()) subjectsOf(each, undefined, into);
  for (const each of blocks) if (each.type !== "dynamic") blockSubjects(each.body, into);
  return into;
};

/** The names of the arguments and the static blocks. */
const namesOf = ({ attributes, blocks }: Body) =>
  new Set([
    ...attributes.keys(),
    ...blocks.filter(({ type }) => type !== "dynamic").map(({ type }) => type),
  ]);

/**
 * Whether the plan can have these blocks as an argument that takes a list, such as `route`. It leaves
 * out what the blocks in them refer to, as for `tagging` in the `actions` of a malware protection plan.
 */
function sameList(blocks: readonly Block[], plan: Expr): boolean {
  const planned = subjectsOf(plan);
  const own = blocks.map(({ body }): Body => ({ ...body, blocks: [] }));
  return (
    own.every((body) => isWithin(blockSubjects(body), planned)) &&
    isWithin(planned, blockSubjects({ attributes: new Map(), blocks }))
  );
}

function sameBody(source: Body, plan: Body): boolean {
  const typed = (body: Body, type: string): Body => ({
    attributes: new Map([...body.attributes].filter(([name]) => name === type)),
    blocks: body.blocks.filter((block) => block.type === type),
  });
  return [...new Set([...namesOf(source), ...namesOf(plan)])].every((name) => {
    const inSource = typed(source, name);
    const inPlan = typed(plan, name);
    const argument = plan.attributes.get(name);
    if (inSource.blocks.length > 0 && argument !== undefined)
      return sameList(inSource.blocks, argument);
    return inSource.blocks.length + inPlan.blocks.length > 0
      ? same(blockSubjects(inSource), blockSubjects(inPlan))
      : agree(source.attributes.get(name), argument);
  });
}

const sameArguments = (
  source: ReadonlyMap<string, Expr>,
  plan: ReadonlyMap<string, Expr>,
): boolean =>
  [...new Set([...source.keys(), ...plan.keys()])].every((name) =>
    agree(source.get(name), plan.get(name)),
  );

const without = (attributes: ReadonlyMap<string, Expr>, names: ReadonlySet<string>) =>
  new Map([...attributes].filter(([name]) => !names.has(name)));

interface ParsedModule {
  readonly blocks: ReadonlyMap<string, FromPlan>;
  readonly calls: ReadonlyMap<string, CallFromPlan>;
  readonly outputs: ReadonlyMap<string, Expr>;
  readonly locals: ReadonlyMap<string, Expr>;
  readonly types: ReadonlyMap<string, Expr>;
  readonly ephemerals: readonly Ephemeral[];
  readonly backend: Block | undefined;
}

/** The files as one module, or why they cannot be read as one. */
function parseModule(files: readonly SourceFile[]): ParsedModule | string {
  const special = files.find(({ name }) => /\.tf\.json$|(?:^|[/_])override\.tf$/.test(name));
  if (special !== undefined) return `${special.name}: JSON and override files are not supported`;
  const declared: Block[] = [];
  for (const { name, text } of files)
    try {
      declared.push(...parseHcl(text).blocks);
    } catch (error) {
      if (!(error instanceof HclError)) throw error;
      return `${name}:${error.line}: ${error.message}`;
    }
  const ofType = (type: string) => declared.filter((block) => block.type === type);
  /** The argument of each block of a type that has it, by the name of the block. */
  const argumentOf = (type: string, argument: string) =>
    new Map(
      ofType(type).flatMap(({ labels: [name = ""], body }) => {
        const value = body.attributes.get(argument);
        return value === undefined ? [] : [[name, value] as const];
      }),
    );
  const withoutMeta = (body: Body): FromPlan => ({
    forEach: body.attributes.get("for_each"),
    body: {
      attributes: without(body.attributes, META_ARGUMENTS),
      blocks: body.blocks.filter((block) => !META_BLOCKS.has(block.type)),
    },
  });
  return {
    blocks: new Map([
      ...ofType("resource").map(
        ({ labels, body }) => [labels.join("."), withoutMeta(body)] as const,
      ),
      ...ofType("data").map(
        ({ labels, body }) => [["data", ...labels].join("."), withoutMeta(body)] as const,
      ),
    ]),
    ephemerals: ofType("ephemeral").map(({ labels: [type = "", name = ""], body }) => ({
      type,
      name,
      ...withoutMeta(body),
    })),
    calls: new Map(
      ofType("module").map(({ labels: [name = ""], body }) => [
        name,
        {
          inputs: without(body.attributes, CALL_ARGUMENTS),
          forEach: body.attributes.get("for_each"),
        },
      ]),
    ),
    outputs: argumentOf("output", "value"),
    types: argumentOf("variable", "type"),
    locals: new Map(ofType("locals").flatMap(({ body }) => [...body.attributes])),
    backend: ofType("terraform")
      .flatMap(({ body }) => body.blocks)
      .find(({ type }) => type === "backend"),
  };
}

/** `before` is what messages have before an address. */
export function overlayOf(sources: Sources, before = ""): Overlay {
  const warnings = new Set<string>();
  // Every call of one module gives the same array, so each file is read once.
  const parsed = new Map<readonly SourceFile[], ParsedModule | string>();
  const dropped = new Set<string>();
  const moduleAt = (path: readonly string[]): ParsedModule | undefined => {
    const files = sources.get(path.join("."));
    if (files === undefined || dropped.has(path.join("."))) return undefined;
    const module = parsed.get(files) ?? parseModule(files);
    parsed.set(files, module);
    if (typeof module !== "string") return module;
    warnings.add(`${module}; reading what the plan has of the module instead.`);
    return undefined;
  };
  const differs = (path: readonly string[], what: string) => {
    const address = [...path.map((name) => `module.${name}`), what].join(".");
    warnings.add(
      `${before}${address}: the .tf files do not match the plan, and what the plan has is read instead. ` +
        "Run `terraform plan` and `terraform show -json` again.",
    );
  };
  return {
    // Files with other blocks than the plan are of another version, and so may their locals be.
    module: (path, declared) => {
      const module = moduleAt(path);
      if (module === undefined) return undefined;
      const own = [
        ...[...module.blocks.keys()].filter((local) => !local.startsWith("data.")),
        ...[...module.calls.keys()].map((name) => `module.${name}`),
      ];
      const other = [
        ...own.filter((name) => !declared.has(name)),
        ...[...declared].filter((name) => !own.includes(name)),
      ].sort(compare)[0];
      if (other === undefined) return module;
      dropped.add(path.join("."));
      differs(path, other);
      return undefined;
    },
    outputs: (path, fromPlan) => {
      const module = moduleAt(path);
      if (module === undefined) return fromPlan;
      return new Map(
        [...fromPlan].map(([name, plan]) => {
          const source = module.outputs.get(name);
          if (source !== undefined && agree(source, plan)) return [name, source];
          differs(path, `output.${name}`);
          return [name, plan];
        }),
      );
    },
    block: (path, local, fromPlan) => {
      const module = moduleAt(path);
      if (module === undefined) return fromPlan;
      const source = module.blocks.get(local);
      if (
        source !== undefined &&
        sameBody(source.body, fromPlan.body) &&
        agreeOnKeys(source.forEach, fromPlan.forEach)
      )
        return source;
      differs(path, local);
      return fromPlan;
    },
    call: (path, name, fromPlan) => {
      const module = moduleAt(path);
      if (module === undefined) return fromPlan;
      const source = module.calls.get(name);
      if (
        source !== undefined &&
        sameArguments(source.inputs, fromPlan.inputs) &&
        agreeOnKeys(source.forEach, fromPlan.forEach)
      )
        return source;
      differs(path, `module.${name}`);
      return fromPlan;
    },
    backend: () => moduleAt([])?.backend,
    warnings: () => [...warnings].sort(compare),
  };
}
