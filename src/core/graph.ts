import { compare } from "./compare.js";
import { Evaluator } from "./evaluate.js";
import type { BlockInstance } from "./evaluate.js";
import type { Json, ResourcePath } from "./ir.js";
import { isJsonObject, resourcePath } from "./ir.js";
import { logWriters } from "./log-writers.js";
import type { LogWriters } from "./log-writers.js";
import { nameAttributeOf, NameLookup } from "./names.js";
import type { Notes } from "./notes.js";
import { expressionsIn } from "./plan.js";
import type { ConfigBlock, Plan } from "./plan.js";
import { matchesAny, roleOf } from "./registry.js";
import type { Unplaced } from "./relation-rules.js";
import { textsIn } from "./source.js";
import type { Mention, Value } from "./value.js";
import {
  attributesOf,
  isKnown,
  mentionsOf,
  textOf,
  UNKNOWN,
  unplacedAt,
  valuesAt,
} from "./value.js";

/** What an attribute of an instance names. */
export interface Target {
  readonly instance: BlockInstance;
  /** Whether the attribute certainly names it, and not by a name that could be another's. */
  readonly certain: boolean;
  /** The attribute, by its dotted path. */
  readonly attribute: string;
}

export const pathOf = ({ root, module, type, name }: ConfigBlock): ResourcePath =>
  resourcePath([root, ...module.path, `${type}.${name}`].join("/"));

const isAws = ({ type }: ConfigBlock) => type.startsWith("aws_");

/** Providers whose resources are values for others, and nothing that runs. */
const HELPERS =
  /^(?:random|null|time|tls|local|archive|terraform|external|http|cloudinit|template)_/;

/**
 * What is not known before the plan is applied, Terraform leaves out of an object, and has null for it in
 * a list.
 */
function canBeSet(planned: Json | undefined, keys: readonly string[]): boolean {
  if (Array.isArray(planned)) return planned.some((item) => item === null || canBeSet(item, keys));
  const [key, ...rest] = keys;
  return key !== undefined && isJsonObject(planned)
    ? canBeSet(planned[key], rest)
    : planned !== null;
}

const sum = (count: Map<string, number>, key: string) => count.set(key, (count.get(key) ?? 0) + 1);

/** The resources that the plans of one environment have, and what the attributes of each name. */
export class Graph {
  readonly evaluator: Evaluator;
  /** Every planned instance of the AWS provider, in address order of its block. */
  readonly instances: readonly BlockInstance[];
  private readonly names: NameLookup;
  private readonly byBlock = new Map<ConfigBlock, readonly BlockInstance[]>();
  private readonly owned = new Map<BlockInstance, ReadonlyMap<ResourcePath, BlockInstance>>();
  private readonly notes: Notes;
  private texts: readonly string[] | undefined;
  private readonly writtenArns = new Map<string, boolean>();
  private subscribed: ReadonlySet<BlockInstance> | undefined;
  private logWriters: LogWriters | undefined;
  private readonly plans: ReadonlyMap<string, Plan>;

  constructor(plans: readonly Plan[], notes: Notes) {
    this.notes = notes;
    this.plans = new Map(plans.map((plan) => [plan.root, plan]));
    this.evaluator = new Evaluator(plans);
    const others = new Map<string, number>();
    for (const { planned } of plans)
      for (const block of planned.keys())
        if (isAws(block)) this.byBlock.set(block, this.evaluator.instances(block));
        else if (!HELPERS.test(block.type)) sum(others, block.type);
    this.instances = [...this.byBlock.values()].flat();
    this.names = new NameLookup(
      this.instances.map((instance) => ({ instance, region: this.regionOf(instance) })),
      (instance) => this.body(instance),
    );
    if (others.size > 0)
      notes.warn(
        `Resources of providers other than aws are not drawn: ${[...others]
          .sort(([a], [b]) => compare(a, b))
          .map(([type, count]) => `${type} (${count})`)
          .join(", ")}.`,
      );
  }

  instancesOfBlock(block: ConfigBlock): readonly BlockInstance[] {
    return this.byBlock.get(block) ?? [];
  }

  body({ block, at, key }: BlockInstance): Value {
    return this.evaluator.body(block, at, key);
  }

  ofType(...patterns: readonly string[]): readonly BlockInstance[] {
    return this.instances.filter(({ block }) => matchesAny(patterns, block.type));
  }

  /** The region of an instance: its own argument, or else its provider's. */
  regionOf(instance: BlockInstance): string | undefined {
    const [own] = valuesAt(this.body(instance), "region");
    const text = own === undefined ? undefined : textOf(own);
    if (text !== undefined) return text;
    const plan = this.plans.get(instance.block.root);
    const provider = plan?.regions.get(instance.block.providerKey ?? "");
    return plan === undefined || provider === undefined
      ? undefined
      : textOf(this.evaluator.inRoot(plan, provider));
  }

  /** The planned instances that a reference names. */
  private instancesOf({ ref, certain }: Mention): readonly Omit<Target, "attribute">[] {
    const { block, at, key } = ref;
    if (block.data)
      return this.behind({ block, at, key, keys: [], values: {} }).map((target) => ({
        ...target,
        certain: certain && target.certain,
      }));
    const found = (this.byBlock.get(block) ?? []).filter((each) => each.at === at);
    return found
      .filter((each) => key === undefined || each.key === key)
      .map((instance) => ({ instance, certain }));
  }

  /**
   * What a `data` or `ephemeral` block reads: what has the name that it asks for, or what it
   * takes the id or ARN of. A version of a secret is a part of the secret, which it takes by an
   * argument of its own.
   */
  private behind(data: BlockInstance): readonly Omit<Target, "attribute">[] {
    const body = this.body(data);
    const { type } = data.block;
    const byName = this.names.behind(data, body);
    if (byName.length > 0) return byName.map((instance) => ({ instance, certain: false }));
    const names = valuesAt(body, nameAttributeOf(type) ?? "").filter((name) => name.type === "ref");
    return [
      ...["id", "arn", "secret_id"].flatMap((attribute) => this.at(data, [attribute])),
      ...names
        .flatMap((name) => this.targets(name, ""))
        .filter(({ instance }) => instance.block.type === type),
    ];
  }

  /** The instances that a value names, by reference or by a literal ARN or name. */
  targets(value: Value, attribute: string): readonly Target[] {
    const targets = mentionsOf(value).refs.flatMap((mention) => this.instancesOf(mention));
    const byName = targets.length > 0 ? [] : this.named(value, attribute);
    return [...targets, ...byName.map((instance) => ({ instance, certain: false }))].map(
      (target) => ({ ...target, attribute }),
    );
  }

  private named(value: Value, attribute: string): readonly BlockInstance[] {
    if (value.type === "list" || value.type === "some")
      return (value.type === "list" ? value.items : value.of).flatMap((each) =>
        this.named(each, attribute),
      );
    if (value.type === "json") return this.named(value.of, attribute);
    if (value.type === "object")
      return [...value.entries.values()].flatMap((each) => this.named(each, attribute));
    return this.names.lookup(value, attribute);
  }

  /**
   * What the attributes of an instance name, and a warning for each local or `ephemeral` block on the
   * way that the plan does not describe.
   */
  at(instance: BlockInstance, attributes: readonly string[]): readonly Target[] {
    return attributes.flatMap((attribute) =>
      valuesAt(this.body(instance), attribute).flatMap((value) => {
        this.warnOfLocals(instance.block, attribute, value);
        return this.targets(value, attribute);
      }),
    );
  }

  /**
   * What the attributes of an instance may name, where the plan JSON lists the references of an
   * attribute around them and not their keys: those that `names` matches, as `<block type>.<attribute>`.
   * None is certain. Warns of each local, as `at` does, and of a `literal` key that can be set and that
   * none of the references tells.
   */
  unplaced(
    instance: BlockInstance,
    attributes: readonly string[],
    { names, literal }: Unplaced,
  ): readonly Target[] {
    return attributes.flatMap((path) => {
      const found = unplacedAt(this.body(instance), path).map(([attribute, value]) => {
        this.warnOfLocals(instance.block, attribute, value);
        const { refs, locals } = mentionsOf(value);
        const named = refs.filter(({ ref }) => names.test([ref.block.type, ...ref.path].join(".")));
        const targets = named
          .flatMap((mention) => this.instancesOf(mention))
          .map((target) => ({ ...target, certain: false, attribute }));
        return { targets, isTold: named.length > 0 || locals.size > 0 };
      });
      if (
        literal === true &&
        found.length > 0 &&
        !found.some(({ isTold }) => isTold) &&
        canBeSet(instance.values, path.split("."))
      )
        this.notes.warn(
          `${this.notes.nameOf(instance.block)}: the plan does not tell what ${path} names; a ` +
            "relation through it may be missing. Pass the directory of the .tf files with --source.",
        );
      return found.flatMap(({ targets }) => targets);
    });
  }

  warnOfLocals(block: ConfigBlock, attribute: string, value: Value): void {
    const { locals } = mentionsOf(value);
    if (locals.size > 0)
      this.notes.warn(
        `${this.notes.nameOf(block)}: ${attribute} refers to ${[...locals].sort(compare).join(", ")}, which ` +
          "the plan does not describe; relations through it are missing. Pass the directory of " +
          "the .tf files with --source.",
      );
  }

  /** What the attributes of an instance whose path matches name. */
  matching(instance: BlockInstance, path: RegExp): readonly Target[] {
    return [...attributesOf(this.body(instance))]
      .filter(([attribute]) => path.test(attribute))
      .flatMap(([attribute, value]) => this.targets(value, attribute));
  }

  /**
   * The blocks that an instance is a box of, or a setting in the box of, before shared settings fold:
   * itself, what a setting belongs to, or none.
   */
  owners(instance: BlockInstance): ReadonlyMap<ResourcePath, BlockInstance> {
    const known = this.owned.get(instance);
    if (known !== undefined) return known;
    // A setting that belongs to itself through others belongs to nothing.
    this.owned.set(instance, new Map());
    const role = roleOf(instance.block.type);
    const owners = new Map<ResourcePath, BlockInstance>();
    if (role.role === "draw" || role.role === "share" || this.isLogSource(instance))
      owners.set(pathOf(instance.block), instance);
    else if (role.role === "attach") {
      const { to, owners: allowed = ["*"], standsAlone = false } = role.rule;
      for (const attribute of to) {
        for (const target of this.at(instance, [attribute]))
          for (const [path, owner] of this.owners(target.instance))
            if (target.instance !== instance && matchesAny(allowed, owner.block.type))
              owners.set(path, owner);
        if (owners.size > 0) break;
      }
      if (standsAlone && owners.size !== 1) {
        owners.clear();
        owners.set(pathOf(instance.block), instance);
      }
      if (owners.size === 0)
        this.notes.unlist(
          "unowned",
          `${this.notes.nameOf(instance.block)}: what it belongs to is in no plan.`,
        );
    }
    this.owned.set(instance, owners);
    return owners;
  }

  /** Whether it is a log group that something is subscribed to and that nothing in the plans writes. */
  private isLogSource(instance: BlockInstance): boolean {
    this.subscribed ??= new Set(
      this.ofType("cloudwatch_log_subscription_filter")
        .filter((each) => this.at(each, ["destination_arn"]).length > 0)
        .flatMap((each) => this.at(each, ["log_group_name"]))
        .map(({ instance: group }) => group),
    );
    return (
      instance.block.type === "aws_cloudwatch_log_group" &&
      this.subscribed.has(instance) &&
      this.logWritersOf(instance).every((writer) => this.owners(writer).size === 0)
    );
  }

  /** What writes a log group. Indexed when first asked, as reading the resources may warn. */
  logWritersOf(group: BlockInstance): readonly BlockInstance[] {
    this.logWriters ??= logWriters(this);
    return this.logWriters(group);
  }

  /** Whether the text is an ARN that the configuration has written, and not a value that it is given. */
  isWrittenArn(text: string): boolean {
    const known = this.writtenArns.get(text);
    if (known !== undefined) return known;
    this.texts ??= [...this.plans.values()].flatMap(({ modules }) =>
      [...expressionsIn(modules)].flatMap((each) => [...textsIn(each)]),
    );
    const written = text.startsWith("arn:") && this.texts.some((each) => each.includes(text));
    this.writtenArns.set(text, written);
    return written;
  }

  /** The first value at an attribute. */
  value(instance: BlockInstance, attribute: string): Value {
    return valuesAt(this.body(instance), attribute)[0] ?? UNKNOWN;
  }

  text(instance: BlockInstance, attribute: string): string | undefined {
    const value = this.value(instance, attribute);
    return isKnown(value) ? textOf(value) : undefined;
  }
}
