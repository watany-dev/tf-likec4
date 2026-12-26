import { explainIndexOf, explainPlans, generate } from "../src/core/index.js";
import type { Config, PlanInput } from "../src/core/index.js";
import { isJsonObject } from "../src/core/ir.js";
import type { Json } from "../src/core/ir.js";
import { maskAccountIds } from "../src/core/mask.js";
import { relationsOf } from "./plans.js";

const unquote = (text: string) => text.slice(1, -1).replaceAll(/\\(.)/g, "$1");

interface Written {
  readonly id: string;
  readonly module: string;
  readonly title: string;
  readonly address: string;
}

/** The modules and elements that a model.c4 has, read without src. */
function writtenIn(model: string) {
  const lines = model.slice(model.indexOf("\nmodel {"), model.indexOf("\nviews {")).split("\n");
  const roots = new Map<string, string>();
  const elements: Written[] = [];
  /** What a model.c4 leaves out before the ends of each relation: `<module>.` inside a module. */
  const within: string[] = [];
  let module = "";
  let head: { id: string; title: string } | undefined;
  for (const line of lines) {
    const opened = /^ {2}(\w+) = module '/.exec(line);
    if (opened !== null) module = opened[1] as string;
    const element = /^ {4}(\w+) = \w+ ('.*') \{$/.exec(line);
    if (element !== null)
      head = { id: `${module}.${element[1] as string}`, title: unquote(element[2] as string) };
    const relation = /^( +)\S+ -\[\w+\]-> \S+ \{$/.exec(line);
    if (relation !== null) within.push((relation[1] as string).length > 2 ? `${module}.` : "");
    const root = /^ {6}tfRoot ('.*')$/.exec(line);
    if (root !== null && !roots.has(module)) roots.set(module, unquote(root[1] as string));
    const address = /^ {8}tfAddress ('.*')$/.exec(line);
    if (address !== null && head !== undefined)
      elements.push({ ...head, module, address: unquote(address[1] as string) });
    if (line === "deployment {") break;
  }
  return { roots, elements, within };
}

/** The addresses of the managed resource blocks of a plan's configuration. */
function blocksOf(plan: Json): string[] {
  const inModule = (module: Json | undefined, prefix: string): string[] => {
    if (!isJsonObject(module)) return [];
    const { resources = [], module_calls: calls = {} } = module;
    return [
      ...(resources as { mode: string; address: string }[])
        .filter(({ mode }) => mode === "managed")
        .map(({ address }) => `${prefix}${address}`),
      ...Object.entries(calls as Record<string, { module: Json }>).flatMap(([name, call]) =>
        inModule(call.module, `${prefix}module.${name}.`),
      ),
    ];
  };
  const { configuration } = plan as { configuration: { root_module: Json } };
  return inModule(configuration.root_module, "");
}

/** Where `explain` and the model.c4 of the same plans say different things. */
export function explainViolations(inputs: readonly PlanInput[], config?: Config): string[] {
  const problems: string[] = [];
  const same = (what: string, shown: unknown, expected: unknown) => {
    if (JSON.stringify(shown) !== JSON.stringify(expected))
      problems.push(`${what} gives ${JSON.stringify(shown)}, not ${JSON.stringify(expected)}`);
  };
  const { model } = generate(inputs, config);
  const { roots, elements, within } = writtenIn(model);
  const relations = relationsOf(model).map((relation, at) => {
    const module = within[at] ?? "";
    return { ...relation, from: `${module}${relation.from}`, to: `${module}${relation.to}` };
  });
  for (const [id, root] of roots) {
    const lines = explainPlans(inputs, [id], config);
    same(`explain ${id}`, lines.slice(0, 2), [`module ${id}`, `  tfRoot: ${root}`]);
    const own = elements.filter(({ module }) => module === id).map((each) => `    ${each.id}`);
    same(`the elements of ${id}`, lines.slice(-own.length - 1), [
      `  elements (${own.length}):`,
      ...own.sort(),
    ]);
  }
  for (const { id, address, title } of elements) {
    const lines = explainPlans(inputs, [id], config);
    same(`explain ${id}`, lines.slice(0, 3), [
      `element ${id}`,
      `  tfAddress: ${address}`,
      `  title: ${title}`,
    ]);
    const shown = lines.slice(lines.findIndex((line) => line.startsWith("  relations (")) + 1);
    same(
      `the relations of ${id}`,
      [...shown].sort(),
      relations
        .flatMap(({ from, to, kind, via, confidence }) => [
          ...(from === id ? [`    -[${kind}]-> ${to} (${via}, ${confidence})`] : []),
          ...(to === id ? [`    <-[${kind}]- ${from} (${via}, ${confidence})`] : []),
        ])
        .sort(),
    );
  }
  for (const { from, to, kind, via, confidence, evidence } of relations)
    for (const args of [[from, to], [`${from} -> ${to}`], [`${from} -[${kind}]-> ${to}`]])
      same(`explain ${args.join(" ")}`, explainPlans(inputs, args, config), [
        `relation ${from} -[${kind}]-> ${to}`,
        `  via: ${via}`,
        `  confidence: ${confidence}`,
        "  evidence:",
        ...evidence.map((each) => `    - ${each}`),
      ]);
  const ids = new Set(elements.map(({ id }) => id));
  const declared = new Set(
    inputs.flatMap(({ root, plan }) => blocksOf(plan).map((address) => `${root}/${address}`)),
  );
  const explained = explainIndexOf(inputs, config).blocks.map(
    ({ root, address }) => `${root}/${address}`,
  );
  same("the blocks", explained.sort(), [...declared].sort());
  for (const block of declared) {
    const lines = explainPlans(inputs, [block], config);
    const fate = lines.at(-1) as string;
    if (fate.startsWith("  not drawn: ")) continue;
    if (!/^ {2}drawn (?:as|in): /.test(fate)) problems.push(`explain ${block} ends ${fate}`);
    for (const id of fate.match(/\w+\.\w+/g) ?? []) {
      if (!ids.has(id)) problems.push(`${block} is drawn in ${id}, which model.c4 does not have`);
      else if (
        !explainPlans(inputs, [id], config).includes(
          maskAccountIds(`    ${block.slice(block.indexOf("/") + 1)}`),
        )
      )
        problems.push(`explain ${id} does not list ${block}`);
    }
  }
  return problems;
}
