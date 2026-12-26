import type { Json } from "./ir.js";
import type { Block, Body, Expr } from "./hcl.js";
import { SPLAT_ITEM } from "./hcl.js";
import { callFunction, iterate, truth } from "./functions.js";
import type { ConfigBlock, ConfigModule, Instance, Key, ModuleCall, Plan } from "./plan.js";
import { must } from "./must.js";
import { convert, sameTypes, taken } from "./types.js";
import {
  fails,
  fromJson,
  fromTyped,
  isClosed,
  isKnown,
  isNull,
  known,
  MISSING,
  objectOf,
  textOf,
  textValue,
  toJson,
  tuple,
  UNKNOWN,
  unknownFrom,
} from "./value.js";
import type { Scalar, Value } from "./value.js";

/** One instance of a module; the root module has one. */
export interface ModuleInstance {
  readonly plan: Plan;
  readonly module: ConfigModule;
  /** The key of each call on the way. */
  readonly keys: readonly Key[];
  readonly caller: { readonly at: ModuleInstance; readonly call: ModuleCall } | undefined;
}

/** One planned instance of a block. */
export interface BlockInstance extends Instance {
  readonly block: ConfigBlock;
  readonly at: ModuleInstance;
  readonly key: Key;
}

interface Scope {
  readonly at: ModuleInstance;
  readonly each?: Each | undefined;
  readonly count?: Value | undefined;
  /** What a `for`, a splat, a `dynamic` block or a template directive names. */
  readonly names: ReadonlyMap<string, Value>;
}

interface Each {
  readonly key: Value;
  readonly value: Value;
}

const NO_NAMES: ReadonlyMap<string, Value> = new Map();

const some = (of: readonly Value[]): Value => (of.length === 0 ? UNKNOWN : { type: "some", of });

/** One of `of`, which `by` decides. */
const chosen = (by: Value, of: readonly Value[]): Value =>
  some(isClosed(by) ? of : [...of, unknownFrom([by])]);

const sameKeys = (a: readonly Key[], b: readonly Key[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/** `each` for the instance `key` of what `for_each` evaluates to. */
function eachOf(forEach: Value, key: Key): Each {
  const items = key === undefined ? undefined : iterate(forEach);
  if (key === undefined) return { key: UNKNOWN, value: some([forEach]) };
  // A set has no keys; its items are strings, which are the keys of the instances.
  const item = items?.find(
    ([name, value]) => textOf(forEach.type === "list" ? value : name) === key,
  );
  return {
    key: known(key),
    value: item === undefined ? some([forEach]) : item[1],
  };
}

/** The attribute `name` of a value. */
function attributeOf(value: Value, name: string, evaluator: Evaluator): Value {
  switch (value.type) {
    case "ref":
      return value.block.type === "terraform_remote_state" && value.path[0] === "outputs"
        ? evaluator.remoteOutput(value, name)
        : { ...value, path: [...value.path, name] };
    case "module":
      return evaluator.output(value.at, name);
    case "object":
      return value.entries.get(name) ?? (value.kind === undefined ? UNKNOWN : MISSING);
    case "some":
      return some(value.of.map((each) => attributeOf(each, name, evaluator)));
    case "unknown":
      return value;
    // Text that has an attribute stands for what a function made of it, such as `split`.
    case "text":
    case "json":
      return some([value]);
    case "list":
      return unknownFrom([value]);
    case "known":
      return MISSING;
  }
}

/** The item of a collection under a key that is an expression too. */
function itemOf(value: Value, key: Value, evaluator: Evaluator): Value {
  const text = textOf(key);
  switch (value.type) {
    case "ref": {
      if (value.path.length > 0)
        return text === undefined ? value : attributeOf(value, text, evaluator);
      const scalar = key.type === "known" ? key.value : undefined;
      // `aws_sqs_queue.a["arn"]` of a block without instance keys is its attribute.
      if (
        typeof scalar === "string" &&
        (value.key !== undefined || evaluator.isSingle(value.block))
      )
        return attributeOf(value, scalar, evaluator);
      return typeof scalar === "string" || typeof scalar === "number"
        ? { ...value, key: scalar }
        : value;
    }
    case "object":
      return text === undefined
        ? chosen(key, [...value.entries.values()])
        : attributeOf(value, text, evaluator);
    case "list":
      return text === undefined || value.unordered === true
        ? chosen(key, value.items)
        : (value.items[Number(text)] ?? (value.kind === undefined ? UNKNOWN : MISSING));
    case "module":
      return text === undefined ? unknownFrom([value]) : evaluator.output(value.at, text);
    case "some":
      return some(value.of.map((each) => itemOf(each, key, evaluator)));
    case "unknown":
      return value;
    case "text":
    case "json":
      return some([value]);
    case "known":
      return isKnown(key) ? MISSING : unknownFrom([key]);
  }
}

/** Whether a binary fraction of a few digits is the number, and not only close to it. */
const isBinary = (value: number): boolean => Number.isInteger(value * 2 ** 10);

function compared(operator: string, left: Scalar, right: Scalar): Scalar | undefined {
  if (typeof left !== "number" || typeof right !== "number") return undefined;
  switch (operator) {
    case "<":
      return left < right;
    case ">":
      return left > right;
    case "<=":
      return left <= right;
    case ">=":
      return left >= right;
  }
  // Terraform rounds a fraction in another digit, which shows once it is calculated with.
  if (operator !== "/" && !(isBinary(left) && isBinary(right))) return undefined;
  switch (operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    default:
      return left % right;
  }
}

/** JSON with every number and boolean as the text of it. */
const looseText = (json: Json) =>
  JSON.stringify(json, (_, each: Json) =>
    typeof each === "number" || typeof each === "boolean" ? String(each) : each,
  );

function binary(operator: string, left: Value, right: Value): Value {
  const isFailure = fails(left) || fails(right);
  if (operator === "&&" || operator === "||") {
    if ([left, right].some((of) => isKnown(of) && !isNull(of) && truth(of) === undefined))
      return MISSING;
    const decides = operator === "||";
    // A side that decides can hide the failure of the other, which depends on Terraform's version.
    if (isFailure)
      return truth(left) === !decides || truth(right) === !decides || (fails(left) && fails(right))
        ? MISSING
        : UNKNOWN;
    const values = [truth(left), truth(right)];
    if (values.includes(decides)) return known(decides);
    return values.includes(undefined) ? unknownFrom([left, right]) : known(!decides);
  }
  if (isFailure) return MISSING;
  if (operator === "==" || operator === "!=") {
    const [a, b] = [toJson(left), toJson(right)];
    if (a === undefined || b === undefined || !sameTypes(left, right))
      return unknownFrom([left, right]);
    const isEqual = JSON.stringify(a) === JSON.stringify(b);
    // `1` and `"1"` differ, but the type of a variable can have made one the other.
    if (!isEqual && looseText(a) === looseText(b)) return unknownFrom([left, right]);
    return known(isEqual === (operator === "=="));
  }
  const result =
    left.type === "known" && right.type === "known"
      ? compared(operator, left.value, right.value)
      : undefined;
  return result === undefined || (typeof result === "number" && !Number.isFinite(result))
    ? unknownFrom([left, right])
    : known(result);
}

/** Evaluates the expressions of the plans of one environment, each root module by its name. */
export class Evaluator {
  private readonly plans: ReadonlyMap<string, Plan>;
  private readonly modules = new Map<string, ModuleInstance>();
  /** What a name of an instance evaluates to, and undefined while it is being evaluated. */
  private readonly named = new Map<ModuleInstance, Map<string, Value | undefined>>();
  private readonly bodies = new Map<
    ConfigBlock,
    { at: ModuleInstance; key: Key; value: Value }[]
  >();
  /** The planned keys of each module, by its path. */
  private readonly plannedKeys = new Map<ConfigModule, (readonly Key[])[]>();

  constructor(plans: readonly Plan[]) {
    this.plans = new Map(plans.map((plan) => [plan.root, plan]));
    for (const { planned } of plans)
      for (const [block, instances] of planned)
        for (const { keys } of instances)
          for (
            let module: ConfigModule | undefined = block.module, length = keys.length - 1;
            module !== undefined;
            module = this.parentOf(block, module), length--
          ) {
            const all = this.plannedKeys.get(module) ?? [];
            const own = keys.slice(0, length);
            if (!all.some((each) => sameKeys(each, own))) all.push(own);
            this.plannedKeys.set(module, all);
          }
  }

  private parentOf(block: ConfigBlock, module: ConfigModule): ConfigModule | undefined {
    if (module.path.length === 0) return undefined;
    let at = must(this.plans.get(block.root)).module;
    for (const name of module.path.slice(0, -1)) at = must(at.calls.get(name)).module;
    return at;
  }

  root(plan: Plan): ModuleInstance {
    const known = this.modules.get(plan.root);
    if (known !== undefined) return known;
    const root = { plan, module: plan.module, keys: [], caller: undefined };
    this.modules.set(plan.root, root);
    return root;
  }

  private child(at: ModuleInstance, name: string, key: Key): ModuleInstance | undefined {
    const call = at.module.calls.get(name);
    if (call === undefined) return undefined;
    const keys = [...at.keys, key];
    const id = JSON.stringify([at.plan.root, call.module.path, keys.map((each) => each ?? null)]);
    const known = this.modules.get(id);
    if (known !== undefined) return known;
    const child = { plan: at.plan, module: call.module, keys, caller: { at, call } };
    this.modules.set(id, child);
    return child;
  }

  /** The planned instances of a managed block. */
  instances(block: ConfigBlock): readonly BlockInstance[] {
    const plan = must(this.plans.get(block.root));
    return (plan.planned.get(block) ?? []).map((instance) => {
      let at = this.root(plan);
      for (const [index, name] of block.module.path.entries())
        at = must(this.child(at, name, instance.keys[index]));
      return { ...instance, block, at, key: instance.keys.at(-1) };
    });
  }

  /** Whether the block is in the plan: a data block, or a managed one with an instance. */
  private isPlanned(block: ConfigBlock): boolean {
    return block.data || must(this.plans.get(block.root)).planned.has(block);
  }

  /** Whether a managed block has neither `count` nor `for_each`. */
  isSingle(block: ConfigBlock): boolean {
    const instances = must(this.plans.get(block.root)).planned.get(block) ?? [];
    return instances.length > 0 && instances.every(({ keys }) => keys.at(-1) === undefined);
  }

  /** The arguments and nested blocks of an instance, a nested block as a list of objects. */
  body(block: ConfigBlock, at: ModuleInstance, key: Key): Value {
    const memo = this.bodies.get(block) ?? [];
    const found = memo.find((each) => each.at === at && each.key === key);
    if (found !== undefined) return found.value;
    const scope: Scope = {
      at,
      names: NO_NAMES,
      each:
        block.forEach === undefined
          ? undefined
          : eachOf(this.evaluate(block.forEach, { at, names: NO_NAMES }), key),
      count: typeof key === "number" ? known(key) : undefined,
    };
    const value = this.planned(block, at, key, this.bodyValue(block.body, scope));
    // Found again: evaluating the body can have evaluated others of the same block.
    this.bodies.set(block, [...(this.bodies.get(block) ?? []), { at, key, value }]);
    return value;
  }

  /**
   * The body with the plan's own value of each argument that refers to no resource and that the
   * evaluation cannot tell, such as `file(…)`. One that refers to a resource stays unknown, although
   * the plan has it once the resource exists: the diagram must not change when the plan is applied.
   */
  private planned(block: ConfigBlock, at: ModuleInstance, key: Key, body: Value): Value {
    const values = must(this.plans.get(block.root))
      .planned.get(block)
      ?.find(({ keys }) => sameKeys(keys, [...at.keys, key]))?.values;
    if (values === undefined || body.type !== "object") return body;
    return {
      type: "object",
      entries: new Map(
        [...body.entries].map(([name, value]) => {
          const planned = values[name];
          const own = isKnown(value) || planned === undefined || planned === null;
          return [name, own || !isClosed(value) ? value : fromTyped(planned)];
        }),
      ),
    };
  }

  /** An expression of a root module, outside its blocks. */
  inRoot(plan: Plan, expression: Expr): Value {
    return this.evaluate(expression, { at: this.root(plan), names: NO_NAMES });
  }

  private bodyValue(body: Body, scope: Scope): Value {
    const entries = new Map<string, Value>();
    for (const [name, expression] of body.attributes)
      entries.set(name, this.evaluate(expression, scope));
    const nested = new Map<string, Value[]>();
    const add = (type: string, values: readonly Value[]) =>
      nested.set(type, [...(nested.get(type) ?? []), ...values]);
    for (const block of body.blocks)
      if (block.type === "dynamic") add(block.labels[0] ?? "", this.dynamic(block, scope));
      else add(block.type, [this.bodyValue(block.body, scope)]);
    for (const [type, items] of nested) entries.set(type, { type: "list", items });
    return { type: "object", entries };
  }

  private dynamic(block: Block, scope: Scope): readonly Value[] {
    const { attributes, blocks } = block.body;
    const content = blocks.find(({ type }) => type === "content")?.body;
    const forEach = attributes.get("for_each");
    if (content === undefined || forEach === undefined) return [];
    const iterator = attributes.get("iterator");
    const name = iterator?.type === "variable" ? iterator.name : (block.labels[0] ?? "");
    const over = this.evaluate(forEach, scope);
    return (this.items(over) ?? [[UNKNOWN, over] as const]).map(([key, value]) =>
      this.bodyValue(content, {
        ...scope,
        names: new Map(scope.names).set(name, {
          type: "object",
          entries: new Map([
            ["key", key],
            ["value", value],
          ]),
        }),
      }),
    );
  }

  /** The keys and items of a collection, of a block or a module with several instances too. */
  private items(value: Value): readonly (readonly [key: Value, item: Value])[] | undefined {
    if (value.type === "ref" && value.path.length === 0 && value.key === undefined) {
      const keys = this.instances(value.block)
        .filter(({ at }) => at === value.at)
        .flatMap(({ key }) => (key === undefined ? [] : [key]));
      if (keys.length > 0) return keys.map((key) => [known(key), { ...value, key }]);
    }
    return iterate(value);
  }

  private memo(at: ModuleInstance, name: string, evaluate: () => Value): Value {
    const memo = this.named.get(at) ?? new Map<string, Value | undefined>();
    this.named.set(at, memo);
    // Terraform allows no cycle, but one can come out of a plan alone, which names more than is used.
    if (memo.has(name)) return memo.get(name) ?? UNKNOWN;
    memo.set(name, undefined);
    const value = evaluate();
    memo.set(name, value);
    return value;
  }

  output(at: ModuleInstance, name: string): Value {
    const output = at.module.outputs.get(name);
    if (output === undefined) return UNKNOWN;
    return this.memo(at, `output.${name}`, () => this.evaluate(output, { at, names: NO_NAMES }));
  }

  private variable(at: ModuleInstance, name: string): Value {
    return this.memo(at, `var.${name}`, () => {
      const { caller, module, plan } = at;
      const typed = (value: Value) =>
        convert(value, module.types.get(name), (expression) =>
          this.evaluate(expression, { at, names: NO_NAMES }),
        );
      const fallback = module.defaults.get(name);
      const otherwise = () =>
        fallback === undefined ? UNKNOWN : typed(this.evaluate(fallback, { at, names: NO_NAMES }));
      if (caller === undefined) {
        const value = plan.variables.get(name);
        return value === undefined ? otherwise() : typed(fromJson(value));
      }
      const { call } = caller;
      const input = call.inputs.get(name);
      if (input === undefined) return otherwise();
      const key = at.keys.at(-1);
      return typed(
        this.evaluate(input, {
          at: caller.at,
          names: NO_NAMES,
          each:
            call.forEach === undefined
              ? undefined
              : eachOf(this.evaluate(call.forEach, { at: caller.at, names: NO_NAMES }), key),
          count: typeof key === "number" ? known(key) : undefined,
        }),
      );
    });
  }

  private local(at: ModuleInstance, name: string): Value {
    const { locals } = at.module;
    if (locals === undefined)
      return {
        type: "unknown",
        local: [...at.module.path.map((each) => `module.${each}`), `local.${name}`].join("."),
      };
    const expression = locals.get(name);
    return expression === undefined
      ? UNKNOWN
      : this.memo(at, `local.${name}`, () => this.evaluate(expression, { at, names: NO_NAMES }));
  }

  private moduleValue(at: ModuleInstance, name: string): Value {
    const call = at.module.calls.get(name);
    if (call === undefined) return UNKNOWN;
    const valueOf = (key: Key): Value => ({ type: "module", at: must(this.child(at, name, key)) });
    if (!call.repeated) return valueOf(undefined);
    const keys = (this.plannedKeys.get(call.module) ?? [])
      .filter((each) => sameKeys(each.slice(0, -1), at.keys))
      .map((each) => each.at(-1));
    if (keys.length === 0) return some([valueOf(undefined)]);
    return keys.every((key) => typeof key === "number")
      ? tuple([...keys].sort((a, b) => a - b).map(valueOf))
      : objectOf(new Map(keys.map((key) => [String(key), valueOf(key)])));
  }

  /** `data.terraform_remote_state.<name>.outputs.<output>` in the root module whose state it reads. */
  remoteOutput(ref: Extract<Value, { type: "ref" }>, name: string): Value {
    const root = this.remoteRoot(ref);
    return root === undefined ? UNKNOWN : this.output(this.root(root), name);
  }

  /**
   * The root module whose backend is the one that a `terraform_remote_state` reads, or else the one
   * of its name when that one's backend is not known.
   */
  private remoteRoot({ block, at, key }: Extract<Value, { type: "ref" }>): Plan | undefined {
    const body = this.body(block, at, key);
    const field = (name: string) => attributeOf(body, name, this);
    const kind = textOf(field("backend"));
    const config = field("config");
    const settings = config.type === "object" ? config.entries : new Map<string, Value>();
    const found = [...this.plans.values()].filter(({ backend }) => {
      if (backend === undefined || backend.labels[0] !== kind) return false;
      const shared = [...backend.body.attributes].flatMap(([setting, expression]) => {
        const mine = expression.type === "literal" ? expression.value : undefined;
        const theirs = settings.get(setting);
        return mine === undefined || theirs === undefined ? [] : [String(mine) === textOf(theirs)];
      });
      return shared.length > 0 && shared.every(Boolean);
    });
    const [only] = found;
    if (only !== undefined) return found.length === 1 ? only : undefined;
    const named = this.plans.get(block.name);
    return named?.backend === undefined ? named : undefined;
  }

  private reference(at: ModuleInstance, address: string): Value {
    const local = [...at.module.path.map((name) => `module.${name}`), address].join(".");
    const block = at.module.blocks.find((each) => each.address === local);
    return block === undefined || !this.isPlanned(block)
      ? UNKNOWN
      : { type: "ref", block, at, key: undefined, path: [] };
  }

  private evaluate(expression: Expr, scope: Scope): Value {
    switch (expression.type) {
      case "literal":
        return known(expression.value);
      case "template":
        return textValue(expression.parts.map((part) => this.evaluate(part, scope)));
      case "directive": {
        const names = new Map(scope.names);
        for (const name of expression.names) names.set(name, UNKNOWN);
        return some(expression.parts.map((part) => this.evaluate(part, { ...scope, names })));
      }
      case "variable":
        return scope.names.get(expression.name) ?? UNKNOWN;
      case "attribute":
        return (
          this.head(expression, scope) ??
          attributeOf(this.evaluate(expression.of, scope), expression.name, this)
        );
      case "index":
        return itemOf(
          this.evaluate(expression.of, scope),
          this.evaluate(expression.key, scope),
          this,
        );
      case "splat": {
        const of = this.evaluate(expression.of, scope);
        // `[*]` on what is no collection makes a list of it, and none of null.
        if (of.type === "known" && of.value === null) return tuple([]);
        const items = of.type === "object" ? [[UNKNOWN, of] as const] : this.items(of);
        const each = (item: Value) =>
          this.evaluate(expression.each, {
            ...scope,
            names: new Map(scope.names).set(SPLAT_ITEM, item),
          });
        if (items !== undefined)
          return of.type === "list"
            ? {
                ...of,
                kind: of.kind === "set" ? "list" : of.kind,
                items: items.map(([, item]) => each(item)),
              }
            : tuple(items.map(([, item]) => each(item)));
        const isOne =
          isKnown(of) ||
          of.type === "text" ||
          (of.type === "ref" &&
            (this.isSingle(of.block) || (of.path.length === 0 && of.key !== undefined)));
        return isOne ? tuple([each(of)]) : each(of);
      }
      case "call":
        return callFunction(
          expression.name,
          expression.args.flatMap((arg): readonly Value[] => {
            if (arg.type !== "call" || arg.name !== "...") return [this.evaluate(arg, scope)];
            const spread = this.evaluate(must(arg.args[0]), scope);
            return this.items(spread)?.map(([, item]) => item) ?? [some([spread])];
          }),
          (value) => this.items(value),
        );
      case "list":
        return tuple(expression.items.map((item) => this.evaluate(item, scope)));
      case "object":
        return this.object(
          expression.entries.map(([key, value]) => [
            this.evaluate(key, scope),
            this.evaluate(value, scope),
          ]),
        );
      case "for":
        return this.comprehension(expression, scope);
      case "conditional": {
        const by = this.evaluate(expression.if, scope);
        const condition = truth(by);
        const yes = this.evaluate(expression.yes, scope);
        const no = this.evaluate(expression.no, scope);
        if (condition === undefined)
          return isKnown(by) || fails(by) ? MISSING : chosen(by, [yes, no]);
        return condition ? taken(yes, no) : taken(no, yes);
      }
      case "unary": {
        const of = this.evaluate(expression.of, scope);
        if (fails(of)) return MISSING;
        if (expression.operator === "!") {
          const value = truth(of);
          if (value === undefined) return isKnown(of) ? MISSING : unknownFrom([of]);
          return known(!value);
        }
        return of.type === "known" && typeof of.value === "number"
          ? known(-of.value)
          : unknownFrom([of]);
      }
      case "binary":
        return binary(
          expression.operator,
          this.evaluate(expression.left, scope),
          this.evaluate(expression.right, scope),
        );
      case "mentions":
        return some(expression.refs.map((ref) => this.evaluate(ref, scope)));
    }
  }

  /** The first names of a reference, which only together name something; undefined for any other attribute. */
  private head(
    { of, name }: Extract<Expr, { type: "attribute" }>,
    scope: Scope,
  ): Value | undefined {
    if (of.type === "attribute" && of.of.type === "variable" && of.of.name === "data")
      return scope.names.has("data")
        ? undefined
        : this.reference(scope.at, `data.${of.name}.${name}`);
    if (of.type !== "variable" || scope.names.has(of.name)) return undefined;
    switch (of.name) {
      case "var":
        return this.variable(scope.at, name);
      case "local":
        return this.local(scope.at, name);
      case "module":
        return this.moduleValue(scope.at, name);
      case "each":
        return (name === "key" ? scope.each?.key : scope.each?.value) ?? UNKNOWN;
      case "count":
        return scope.count ?? UNKNOWN;
      default:
        return this.reference(scope.at, `${of.name}.${name}`);
    }
  }

  private object(entries: readonly (readonly [key: Value, value: Value])[]): Value {
    const named = entries.map(([key, value]) => [textOf(key), value] as const);
    const keyed = named.flatMap(([key, value]) =>
      key === undefined ? [] : [[key, value] as const],
    );
    if (keyed.length < named.length)
      return some(entries.map(([key, value]) => chosen(key, [value])));
    // Of two values with one key the last stays, and Terraform evaluates both.
    const made = new Map(keyed);
    return keyed.some(([key, value]) => made.get(key) !== value && fails(value))
      ? MISSING
      : objectOf(made);
  }

  private comprehension(expression: Extract<Expr, { type: "for" }>, scope: Scope): Value {
    const over = this.evaluate(expression.in, scope);
    const found = this.items(over);
    const items = found ?? [[UNKNOWN, over] as const];
    let isCertain = found !== undefined && !(over.type === "list" && over.unordered === true);
    const made = items.flatMap(([key, item]) => {
      const names = new Map(scope.names).set(expression.value, item);
      if (expression.key !== undefined) names.set(expression.key, key);
      const inner = { ...scope, names };
      const by =
        expression.where === undefined ? known(true) : this.evaluate(expression.where, inner);
      const where = truth(by);
      if (where === false) return [];
      if (where === undefined) isCertain = false;
      const value = this.evaluate(expression.each, inner);
      return [
        {
          key: expression.keyed === undefined ? UNKNOWN : this.evaluate(expression.keyed, inner),
          value: where === undefined ? chosen(by, [value]) : value,
        },
      ];
    });
    const inOrder = (values: readonly Value[]): Value => ({
      type: "list",
      kind: "tuple",
      items: values,
      ...(isCertain ? {} : { unordered: true }),
    });
    if (expression.keyed === undefined) return inOrder(made.map(({ value }) => value));
    if (!expression.grouped) {
      const keys = made.flatMap(({ key }) => textOf(key) ?? []);
      return new Set(keys).size < keys.length && isCertain
        ? MISSING
        : this.object(made.map(({ key, value }) => [key, value]));
    }
    const groups = new Map<string, Value[]>();
    for (const { key, value } of made) {
      const text = textOf(key);
      if (text === undefined) return some(made.map((each) => chosen(each.key, [each.value])));
      groups.set(text, [...(groups.get(text) ?? []), value]);
    }
    return objectOf(new Map([...groups].map(([key, values]) => [key, inOrder(values)])));
  }
}
