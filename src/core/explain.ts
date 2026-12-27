import { compare } from "./compare.js";
import type { Confidence } from "./config.js";
import type { Element, Root } from "./emit.js";
import { InputError } from "./errors.js";
import type { Edge, ResourcePath } from "./ir.js";
import { maskAccountIds } from "./mask.js";
import { must } from "./must.js";
import type { Name, Names } from "./naming.js";
import { titleOf } from "./naming.js";
import { nearest } from "./nearest.js";
import type { Role } from "./registry.js";

/** A managed resource block of the configuration. */
export interface ExplainBlock {
  readonly path: ResourcePath;
  readonly root: string;
  readonly address: string;
  readonly type: string;
  /** How its type appears; `provider` for one of a provider that is not drawn. */
  readonly role: Role["role"] | "provider";
  /** The environments whose plan has an instance of it. */
  readonly environments: readonly string[];
  /** The boxes that have it, itself for a box. */
  readonly boxes: readonly ResourcePath[];
}

/** What model.c4 holds and where each block went, as `generate` decided it. */
export interface ExplainIndex {
  readonly roots: readonly Root[];
  readonly naming: Names;
  /** The names without the config's rename. */
  readonly defaults: Names;
  /** The relations of model.c4. */
  readonly relations: readonly Edge[];
  /** Those that `relations.minConfidence` leaves out. */
  readonly undrawn: readonly Edge[];
  readonly minConfidence: Confidence;
  readonly blocks: readonly ExplainBlock[];
  /** The boxes that `hide` leaves out. */
  readonly hidden: ReadonlySet<ResourcePath>;
  /** The config file, as messages show it. */
  readonly config: string;
}

/** `<from> -> <to>` in one argument. An arrow in the key of an instance does not divide it. */
const RELATION = /^((?:\["(?:[^"\\]|\\.)*"\]|(?!\[").)+?)\s*(?:-\[[^\]]*\]->|->)\s*(.+)$/s;
const USAGE_FIX =
  "Pass an id from model.c4 (<module>.<element>, or the element alone when one module has it) or a " +
  "Terraform address; for a relation pass its two ends: explain <from> <to>.";

/** A root module or an element, by its id in model.c4. */
interface End {
  readonly id: string;
  readonly path: ResourcePath;
  readonly root: Root;
  readonly name: Name;
  /** Undefined for a root module. */
  readonly element: Element | undefined;
}

function notFound(what: string, candidates: readonly string[]): InputError {
  const near = candidates.length === 0 ? "" : ` Did you mean: ${candidates.join(", ")}?`;
  return new InputError(`${what}${near}`, USAGE_FIX);
}

/** `module.a["x"].aws_y.z[0]` → `module.a.aws_y.z`: the block that has the instance. */
const withoutKeys = (address: string) => address.replace(/\[(?:"(?:[^"\\]|\\.)*"|\d+)\]/g, "");

export function explain(index: ExplainIndex, args: readonly string[]): readonly string[] {
  const { roots, naming, relations, undrawn, hidden } = index;
  const blocks = index.blocks.map((block) => ({
    ...block,
    boxes: block.boxes.filter((box) => !hidden.has(box)),
    isHidden: block.boxes.some((box) => hidden.has(box)),
  }));
  const ends: readonly End[] = roots.flatMap((root) => {
    const module = must(naming.modules.get(root.path));
    return [
      { id: module.id, path: root.path, root, name: module, element: undefined },
      ...root.elements.map((element) => {
        const name = must(naming.elements.get(element.path));
        return { id: `${module.id}.${name.id}`, path: element.path, root, name, element };
      }),
    ];
  });
  const endAt = new Map(ends.map((end) => [end.path, end]));
  const idOf = (path: ResourcePath) => must(endAt.get(path)).id;

  /** The one of `found` that a query names; several are an error that lists `label` of each. */
  const only = <T>(
    query: string,
    found: readonly T[],
    label: (each: T) => string,
  ): T | undefined => {
    if (found.length > 1)
      throw new InputError(
        `${JSON.stringify(query)} names ${found.length} things: ${found.map(label).join(", ")}.`,
        "Pass one of those.",
      );
    return found[0];
  };

  const findEnd = (query: string): End | undefined =>
    ends.find(({ id }) => id === query) ??
    only(
      query,
      ends.filter(({ name, element }) => element !== undefined && name.id === query),
      ({ id }) => id,
    );

  const findBlock = (query: string): (typeof blocks)[number] | undefined => {
    const address = withoutKeys(query);
    return only(
      query,
      blocks.filter((block) =>
        [block.address, `${block.root}/${block.address}`].some(
          (each) => each === address || maskAccountIds(each) === address,
        ),
      ),
      (block) => `${block.root}/${block.address}`,
    );
  };

  const missing = (query: string): InputError => {
    const renamed = ends.filter(({ path, root, element }) => {
      const module = must(index.defaults.modules.get(root.path)).id;
      const own = element === undefined ? "" : must(index.defaults.elements.get(path)).id;
      return element === undefined ? module === query : [own, `${module}.${own}`].includes(query);
    });
    return renamed.length === 0
      ? notFound(
          `Nothing in the diagram or the plans matches ${JSON.stringify(query)}.`,
          nearest(query, [
            ...ends.map(({ id }) => id),
            ...blocks.map(({ address }) => maskAccountIds(address)),
          ]),
        )
      : new InputError(
          `${JSON.stringify(query)} is no id in model.c4: the config renames it to ${renamed.map(({ id }) => id).join(", ")}.`,
          "Pass the id after rename.",
        );
  };

  const explainRelation = (from: End, to: End): readonly string[] => {
    const known = [...relations, ...undrawn];
    const edge = known.find((each) => each.from === from.path && each.to === to.path);
    if (edge === undefined) {
      const near = known.filter(
        (each) => each.from === from.path || (each.from === to.path && each.to === from.path),
      );
      throw notFound(
        `No relation from ${from.id} to ${to.id} in model.c4.`,
        near.slice(0, 5).map((each) => `${idOf(each.from)} ${idOf(each.to)}`),
      );
    }
    return [
      `relation ${from.id} -[${edge.kind}]-> ${to.id}`,
      `  via: ${edge.via}`,
      `  confidence: ${edge.confidence}`,
      "  evidence:",
      ...edge.evidence.map((evidence) => `    - ${evidence}`),
      ...(undrawn.includes(edge)
        ? [
            `  not drawn: confidence ${edge.confidence} is below relations.minConfidence ` +
              index.minConfidence,
          ]
        : []),
    ];
  };

  const configured = ({ title, description }: Name) => [
    ...(title === undefined ? [] : [`  title: ${title}`]),
    ...(description === undefined ? [] : [`  description: ${description}`]),
  ];

  const explainEnd = ({ id, path, root, name, element }: End): readonly string[] => {
    if (element === undefined) {
      const module = ends.filter((end) => end.root === root && end.element !== undefined);
      return [
        `module ${id}`,
        `  tfRoot: ${root.root}`,
        ...configured(name),
        `  elements (${module.length}):`,
        ...module.map((each) => `    ${each.id}`).sort(compare),
      ];
    }
    const inBox = blocks.filter(({ boxes }) => boxes.includes(path));
    const out = relations.filter((edge) => edge.from === path);
    const into = relations.filter((edge) => edge.to === path);
    return [
      `element ${id}`,
      `  tfAddress: ${element.address}`,
      `  title: ${name.title ?? titleOf(element)}`,
      ...(name.description === undefined ? [] : [`  description: ${name.description}`]),
      `  kind: ${element.kind}, from ${element.type}`,
      ...(element.icon === undefined ? [] : [`  icon: ${element.icon}`]),
      `  resources (${inBox.length}):`,
      ...inBox.map(({ address }) => `    ${address}`),
      `  relations (${out.length + into.length}):`,
      ...out.map(
        (each) => `    -[${each.kind}]-> ${idOf(each.to)} (${each.via}, ${each.confidence})`,
      ),
      ...into.map(
        (each) => `    <-[${each.kind}]- ${idOf(each.from)} (${each.via}, ${each.confidence})`,
      ),
    ];
  };

  const fateOf = ({
    path,
    role,
    type,
    environments,
    boxes,
    isHidden,
  }: (typeof blocks)[number]): string => {
    if (environments.length === 0)
      return "not drawn: no plan has an instance of it (count or for_each)";
    if (role === "provider") return "not drawn: only resources of the aws provider are";
    if (role === "hide" && boxes.length === 0 && !isHidden)
      return `not drawn: ${type} is no box; IAM becomes relations`;
    if (boxes.length === 0 && isHidden) return `not drawn: hide in ${index.config} names its box`;
    if (boxes.length === 0) return "not drawn: what it belongs to is in no plan";
    const others = boxes.filter((box) => box !== path);
    const ids = others.map(idOf).join(", ");
    if (boxes.includes(path))
      return `drawn as: ${idOf(path)}${others.length === 0 ? "" : `, and in: ${ids}, which it is a setting of`}`;
    return role === "attach"
      ? `drawn in: ${ids}, which it is a setting of`
      : `drawn in: ${ids}, the only one that uses it`;
  };

  const explainBlock = (block: (typeof blocks)[number]): readonly string[] => [
    `resource ${block.address}`,
    `  type: ${block.type}`,
    `  root: ${block.root}`,
    ...(block.environments.length === 0
      ? []
      : [`  environments: ${block.environments.join(", ")}`]),
    `  ${fateOf(block)}`,
  ];

  const explainOne = (query: string): readonly string[] => {
    const end = findEnd(query);
    if (end !== undefined) return explainEnd(end);
    const block = findBlock(query);
    if (block === undefined) throw missing(query);
    return explainBlock(block);
  };

  /** An end of a relation: an id, or the address of a block in one box. */
  const relationEnd = (query: string): End => {
    const end = findEnd(query);
    if (end !== undefined) return end;
    const block = findBlock(query);
    if (block === undefined) throw missing(query);
    const [box, ...others] = block.boxes;
    if (box === undefined || others.length > 0)
      throw new InputError(
        `${block.address} is in ${block.boxes.length} boxes: ${fateOf(block)}.`,
        USAGE_FIX,
      );
    return must(endAt.get(box));
  };

  const pair = args.length === 1 ? RELATION.exec(must(args[0])) : null;
  const [from, to] = pair === null ? args : [must(pair[1]), must(pair[2])];
  const lines =
    to === undefined
      ? explainOne(must(from))
      : explainRelation(relationEnd(must(from)), relationEnd(to));
  return lines.map(maskAccountIds);
}
