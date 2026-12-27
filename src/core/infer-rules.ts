import type { Boxes } from "./boxes.js";
import type { BlockInstance } from "./evaluate.js";
import type { Graph, Target } from "./graph.js";
import type { Edge, ResourcePath } from "./ir.js";
import type { Notes } from "./notes.js";
import { matchesAny } from "./registry.js";
import type { RelationRule } from "./relation-rules.js";
import { attributesOf, textOf } from "./value.js";

/** One side of a relation: a box, and the attributes that name it. */
interface End {
  readonly box: ResourcePath;
  readonly certain: boolean;
  readonly attributes: readonly string[];
}

/** What of the things that attributes name can be an end, as a rule has it. */
type Filters = {
  readonly [Name in "targets" | "except" | "unplaced"]?: RelationRule[Name] | undefined;
};

export class Inference {
  readonly graph: Graph;
  readonly boxes: Boxes;
  readonly notes: Notes;

  constructor(graph: Graph, boxes: Boxes, notes: Notes) {
    this.graph = graph;
    this.boxes = boxes;
    this.notes = notes;
  }

  boxesOf(instance: BlockInstance): readonly ResourcePath[] {
    return this.boxes.of(this.graph, instance);
  }

  /** The boxes of the targets, or the instance's own without attributes. */
  private ends(
    instance: BlockInstance,
    attributes: readonly string[],
    { targets, except = [], unplaced }: Filters = {},
  ): readonly End[] {
    if (attributes.length === 0)
      return this.boxesOf(instance).map((box) => ({ box, certain: true, attributes: [] }));
    const isTarget = ({ instance: named }: Target) => {
      const types = [named, ...this.graph.owners(named).values()].map(({ block }) => block.type);
      const isOne = (patterns: readonly string[]) =>
        types.some((type) => matchesAny(patterns, type));
      return (targets === undefined || isOne(targets)) && !isOne(except);
    };
    const ends = new Map<ResourcePath, End>();
    const named = [
      ...this.graph.at(instance, attributes),
      ...(unplaced === undefined ? [] : this.graph.unplaced(instance, attributes, unplaced)),
    ];
    for (const target of named.filter(isTarget))
      for (const box of this.boxesOf(target.instance)) {
        const known = ends.get(box);
        ends.set(box, {
          box,
          certain: target.certain || known?.certain === true,
          attributes: [...new Set([...(known?.attributes ?? []), target.attribute])],
        });
      }
    return [...ends.values()];
  }

  edges(rules: readonly RelationRule[]): readonly Edge[] {
    return rules.flatMap((rule) =>
      this.graph.ofType(rule.type).flatMap((i) => this.edgesOf(rule, i)),
    );
  }

  private edgesOf(rule: RelationRule, instance: BlockInstance): readonly Edge[] {
    const { block } = instance;
    if (rule.when !== undefined && this.graph.text(instance, rule.when[0]) !== rule.when[1])
      return [];
    if (rule.unless !== undefined && this.ends(instance, [rule.unless]).length > 0) return [];
    const from = this.ends(instance, rule.from, {
      targets: rule.sources,
      unplaced: rule.unplaced,
    });
    const to = this.ends(instance, rule.to, rule);
    if (from.length > 0 && to.length === 0) this.noteOutside(instance, rule.to);
    // Each side is one of several, and which goes with which is not known: any pair may be wrong.
    const isGuess = (ends: readonly End[]) =>
      ends.length > 1 && ends.every(({ certain }) => !certain);
    if (isGuess(from) && isGuess(to)) {
      this.notes.warn(
        `${this.notes.nameOf(block)}: the plan does not tell which ${rule.from.join(", ")} goes with which ` +
          `${rule.to.join(", ")}; no relation inferred. Pass the directory of the .tf files with ` +
          "--source.",
      );
      return [];
    }
    return from.flatMap((source) =>
      to
        .filter(({ box }) => box !== source.box)
        .map((target): Edge => ({
          from: source.box,
          to: target.box,
          kind: rule.kind,
          via: rule.via,
          confidence: source.certain && target.certain ? (rule.confidence ?? "high") : "medium",
          evidence: [
            `${block.address}: ${[...source.attributes, ...target.attributes].join(", ")}`,
          ],
        })),
    );
  }

  private noteOutside(instance: BlockInstance, attributes: readonly string[]): void {
    const body = this.graph.body(instance);
    for (const [path, value] of attributesOf(body))
      if (
        attributes.some((each) => path === each || path.startsWith(`${each}.`)) &&
        (value.type === "list" ? value.items : [value]).some((each) =>
          textOf(each)?.startsWith("arn:"),
        )
      )
        this.notes.unlist(
          "outside",
          `${this.notes.nameOf(instance.block)}: ${path} names a resource that is in no plan.`,
        );
  }

  /** `uses` from what a KMS key encrypts, by any attribute that is for one. */
  keyEdges(): readonly Edge[] {
    return this.graph.instances
      .filter(({ block }) => !matchesAny(["kms_*"], block.type))
      .flatMap((instance) => {
        const from = this.boxesOf(instance);
        if (from.length === 0) return [];
        return this.graph
          .matching(instance, KEY_ATTRIBUTE)
          .filter(({ instance: key }) =>
            matchesAny(["kms_key", "kms_alias", "kms_replica_key"], key.block.type),
          )
          .flatMap(({ instance: key, certain, attribute }) =>
            this.boxesOf(key).flatMap((to) =>
              from
                .filter((box) => box !== to)
                .map((box): Edge => ({
                  from: box,
                  to,
                  kind: "uses",
                  via: "ref",
                  confidence: certain ? "high" : "medium",
                  evidence: [`${instance.block.address}: ${attribute}`],
                })),
            ),
          );
      });
  }
}

/** Any attribute for a KMS key; an environment variable only passes its name along. */
const KEY_ATTRIBUTE =
  /^(?!environment\.|tags|variables).*(?:kms\w*|encryption_key(?:\.id)?|key_arn|key_id|kms_key)$/;
