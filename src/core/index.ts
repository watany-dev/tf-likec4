import { Boxes } from "./boxes.js";
import { compare } from "./compare.js";
import { CONFIDENCES, DEFAULT_CONFIG } from "./config.js";
import type { Config } from "./config.js";
import { emit } from "./emit.js";
import type { Element, Placement, Root } from "./emit.js";
import { explain } from "./explain.js";
import type { ExplainBlock, ExplainIndex } from "./explain.js";
import { InputError } from "./errors.js";
import { Graph, pathOf } from "./graph.js";
import { inferEventPatterns } from "./infer-events.js";
import { inferIam } from "./infer-iam.js";
import { inferLogs } from "./infer-logs.js";
import { inferPipelines } from "./infer-pipeline.js";
import { Inference } from "./infer-rules.js";
import type { Edge, Json, ResourcePath } from "./ir.js";
import { resourcePath } from "./ir.js";
import { must } from "./must.js";
import { names } from "./naming.js";
import type { Names } from "./naming.js";
import { Notes } from "./notes.js";
import { override } from "./overrides.js";
import { placeInVpcs } from "./placement.js";
import { readPlan } from "./plan.js";
import type { ConfigBlock, Plan } from "./plan.js";
import { iconOf, kindOf, roleOf } from "./registry.js";
import { RULES_AFTER_IAM, RULES_BEFORE_IAM, SECURITY_GROUP_RULES } from "./relation-rules.js";
import { onePerDirection } from "./relations.js";
import { overlayOf } from "./source.js";
import type { Sources } from "./source.js";

export { DEFAULT_CONFIG, parseConfig, parsePlanName } from "./config.js";
export type { Config, PlanName, PlanSetting } from "./config.js";
export { firstDifferentLine } from "./diff.js";
export { compare } from "./compare.js";
export { diffModels } from "./model-diff.js";
export { findPlans, isPlan } from "./discover.js";
export type { App, Discovery, Entry, Tree } from "./discover.js";
export { asError, InputError, jsonProblem } from "./errors.js";
export { maskAccountIds } from "./mask.js";
export type { ExplainIndex } from "./explain.js";
export { jsonOf } from "./ir.js";
export { oneLine } from "./one-line.js";
export { moduleCalls } from "./source.js";
export type { SourceFile, Sources } from "./source.js";

/** The name of a root module that nothing else names. */
export const DEFAULT_ROOT = "terraform";

/** The plan of one root module in one environment. */
export interface PlanInput {
  readonly environment: string | undefined;
  readonly root: string;
  /** The plan's file, as messages show it. */
  readonly file: string;
  /** What `terraform show -json <plan file>` wrote. */
  readonly plan: Json;
  /** The `.tf` files of its modules, or none. */
  readonly sources: Sources;
}

export interface GenerateResult {
  /** Contents of `model.c4`. */
  readonly model: string;
  /** Sorted, distinct; for stderr, never part of the output. */
  readonly warnings: readonly string[];
  /** Sorted, distinct: what `warnings` sums up in a line for each reason, for `--verbose`. */
  readonly unlisted: readonly string[];
}

export function generate(
  inputs: readonly PlanInput[],
  config: Config = DEFAULT_CONFIG,
): GenerateResult {
  return build(inputs, config).result;
}

/**
 * The lines that `tf-likec4 explain` prints for `args`: one element, root module or address, or the two
 * ends of a relation. Throws `InputError` with near candidates when nothing matches.
 */
export function explainPlans(
  inputs: readonly PlanInput[],
  args: readonly string[],
  config: Config = DEFAULT_CONFIG,
): readonly string[] {
  return explain(explainIndexOf(inputs, config), args);
}

export const explainIndexOf = (
  inputs: readonly PlanInput[],
  config: Config = DEFAULT_CONFIG,
): ExplainIndex => build(inputs, config).index();

/** The plans of one environment, sorted by root. */
interface Environment {
  readonly name: string | undefined;
  readonly plans: readonly Plan[];
}

const isSeveral = (inputs: readonly PlanInput[]): boolean =>
  new Set(inputs.map(({ root }) => root)).size > 1;

function environmentsOf(inputs: readonly PlanInput[], notes: Notes): readonly Environment[] {
  const several = isSeveral(inputs);
  const environments = new Map<string, { name: string | undefined; plans: Map<string, Plan> }>();
  for (const { environment: name, root, file, plan, sources } of inputs) {
    const environment = environments.get(name ?? "") ?? { name, plans: new Map() };
    environments.set(name ?? "", environment);
    if (environment.plans.has(root))
      throw new InputError(
        `Two plans are of the root module ${root}${name === undefined ? "" : ` in the environment ${name}`}.`,
        "Name each root module, and each environment, with --plan [<environment>/]<root>=<file>.",
      );
    const read = readPlan(plan, file, root, overlayOf(sources, several ? `${root}/` : ""));
    for (const warning of read.warnings) notes.warn(warning);
    environment.plans.set(root, read);
  }
  return [...environments]
    .sort(([a], [b]) => compare(a, b))
    .map(([, { name, plans }]) => ({
      name,
      plans: [...plans.values()].sort((a, b) => compare(a.root, b.root)),
    }));
}

/** Every inferred relation of one environment, in groups from the first in priority to the last. */
function inferRelations(graph: Graph, boxes: Boxes, notes: Notes): readonly (readonly Edge[])[] {
  const inference = new Inference(graph, boxes, notes);
  const pipelines = inferPipelines(inference);
  const events = [
    ...inference.edges(RULES_BEFORE_IAM),
    ...inferLogs(inference),
    ...inferEventPatterns(inference),
  ];
  return [
    pipelines.filter(({ kind }) => kind !== "uses"),
    events,
    inferIam(
      inference,
      events.filter(({ via }) => via === "event-source"),
    ),
    inference.edges(RULES_AFTER_IAM),
    boxes.usesEdges(),
    inference.keyEdges(),
    inference.edges(SECURITY_GROUP_RULES),
    pipelines.filter(({ kind }) => kind === "uses"),
  ];
}

const isBox = (graph: Graph, boxes: Boxes, block: ConfigBlock) =>
  graph
    .instancesOfBlock(block)
    .some((instance) => boxes.of(graph, instance).includes(pathOf(block)));

/** The boxes of all environments by root module, both sorted. */
function rootsOf(
  graphs: readonly Graph[],
  boxes: Boxes,
  roots: readonly string[],
): readonly Root[] {
  const blocks = new Map<ResourcePath, ConfigBlock>();
  const types = new Map<ResourcePath, Set<string>>();
  for (const graph of graphs)
    for (const instance of graph.instances) {
      const { block } = instance;
      if (isBox(graph, boxes, block)) blocks.set(pathOf(block), block);
      for (const box of boxes.of(graph, instance))
        types.set(box, (types.get(box) ?? new Set<string>()).add(block.type));
    }
  const elements = [...blocks]
    .sort(([a], [b]) => compare(a, b))
    .map(([path, { root, module, type, name, address }]): Element & { readonly root: string } => ({
      root,
      path,
      modules: module.path,
      type,
      name,
      address,
      kind: kindOf(type),
      icon: iconOf(type),
      types: [...must(types.get(path))].sort(compare),
    }));
  return roots.map((root) => ({
    root,
    path: resourcePath(root),
    elements: elements.filter((element) => element.root === root),
  }));
}

/** Which boxes each environment has in which region. */
function placementsOf(
  environments: readonly (Environment & { readonly graph: Graph })[],
  boxes: Boxes,
  hidden: ReadonlySet<ResourcePath>,
): readonly Placement[] {
  return environments.flatMap(({ name, plans, graph }) =>
    plans.flatMap(({ root }) => {
      const byRegion = new Map<string | undefined, Set<ResourcePath>>();
      for (const instance of graph.instances) {
        const path = pathOf(instance.block);
        if (instance.block.root !== root || !boxes.of(graph, instance).includes(path)) continue;
        if (hidden.has(path)) continue;
        const region = graph.regionOf(instance);
        byRegion.set(region, (byRegion.get(region) ?? new Set()).add(path));
      }
      if (byRegion.size === 0) byRegion.set(undefined, new Set());
      return [...byRegion]
        .sort(([a], [b]) => compare(a ?? "", b ?? ""))
        .map(([region, elements]) => ({
          environment: name,
          root: resourcePath(root),
          region,
          elements: [...elements].sort(compare),
        }));
    }),
  );
}

function build(
  inputs: readonly PlanInput[],
  config: Config,
): { readonly result: GenerateResult; readonly index: () => ExplainIndex } {
  const notes = new Notes(isSeveral(inputs));
  const environments = environmentsOf(inputs, notes).map((each) => ({
    ...each,
    graph: new Graph(each.plans, notes),
  }));
  const graphs = environments.map(({ graph }) => graph);
  const boxes = new Boxes(graphs);
  const { roots, hidden } = override(
    rootsOf(graphs, boxes, [...new Set(inputs.map(({ root }) => root))].sort(compare)),
    config,
  );
  const inferred = graphs.map((graph) => inferRelations(graph, boxes, notes));
  const relations = onePerDirection(
    (inferred[0] ?? []).flatMap((_, group) => inferred.flatMap((groups) => groups[group] ?? [])),
  ).filter(({ from, to }) => !hidden.has(from) && !hidden.has(to));
  const lowest = CONFIDENCES.indexOf(config.minConfidence);
  const isDrawn = ({ confidence }: Edge) => CONFIDENCES.indexOf(confidence) >= lowest;
  const naming = names(roots, config);
  const model = emit(
    roots,
    relations.filter(isDrawn),
    naming,
    placementsOf(environments, boxes, hidden),
    new Map([...placeInVpcs(graphs, boxes)].filter(([, { vpc }]) => !hidden.has(vpc))),
    config.foldModules,
  );
  return {
    result: { model, ...notes.result() },
    index: () => ({
      roots,
      naming,
      defaults: defaultNames(roots, naming),
      relations: relations.filter(isDrawn),
      undrawn: relations.filter((edge) => !isDrawn(edge)),
      minConfidence: config.minConfidence,
      blocks: explainBlocks(environments, boxes),
      hidden,
      config: config.file,
    }),
  };
}

/** The ids without `rename`; the renamed ones when something has an id only by it. */
function defaultNames(roots: readonly Root[], naming: Names): Names {
  try {
    return names(roots, DEFAULT_CONFIG);
  } catch (error) {
    if (error instanceof InputError) return naming;
    throw error;
  }
}

/** Every managed block of the plans, and where it went. */
function explainBlocks(
  environments: readonly (Environment & { readonly graph: Graph })[],
  boxes: Boxes,
): readonly ExplainBlock[] {
  const blocks = new Map<ResourcePath, ExplainBlock>();
  for (const { name, plans, graph } of environments)
    for (const { modules, planned } of plans)
      for (const block of modules.flatMap((each) => each.blocks)) {
        if (block.data) continue;
        const path = pathOf(block);
        const known = blocks.get(path);
        const isAws = block.type.startsWith("aws_");
        const instances = isAws ? graph.instancesOfBlock(block) : [];
        blocks.set(path, {
          path,
          root: block.root,
          address: block.address,
          type: block.type,
          role: isAws ? roleOf(block.type).role : "provider",
          environments: [
            ...(known?.environments ?? []),
            ...(planned.has(block) ? [name ?? "default"] : []),
          ],
          boxes: [
            ...new Set([
              ...(known?.boxes ?? []),
              ...instances.flatMap((instance) => boxes.of(graph, instance)),
            ]),
          ].sort(compare),
        });
      }
  return [...blocks.values()].sort((a, b) => compare(a.path, b.path));
}
