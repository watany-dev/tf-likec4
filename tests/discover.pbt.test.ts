import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { compare } from "../src/core/compare.js";
import { findPlans, InputError } from "../src/core/index.js";
import type { App, Entry, Tree } from "../src/core/index.js";

type Leaf = { readonly kind: "file"; readonly text: string } | { readonly kind: "other" | "link" };
type Node =
  | Leaf
  | { readonly kind: "directory"; unreadable: boolean; readonly entries: Map<string, Node> };

const CONFIG = "tf-likec4.config.ts";
const PLAN = JSON.stringify({ format_version: "1.2", configuration: {}, planned_values: {} });
const NOT_JSON = "{";
/** Texts of a plan.json that are JSON of something else. */
const OTHERS = [
  "[]",
  "1",
  "{}",
  JSON.stringify({ format_version: 1, configuration: {}, planned_values: {} }),
  JSON.stringify({ format_version: "1.2", configuration: {} }),
  JSON.stringify({ format_version: "1.2", planned_values: {} }),
];

// Few names, so that plans, configs and .tf files meet often. "a-b" sorts before "a/x" in byte
// order, though a walk in name order reaches "a" first.
const pathArb = fc.array(fc.constantFrom("a", "a-b", "x", "node_modules", ".terraform"), {
  maxLength: 3,
});
const file = (text: string): Leaf => ({ kind: "file", text });
const leafArb: fc.Arbitrary<readonly [string, Leaf]> = fc.oneof(
  { weight: 4, arbitrary: fc.constant(["plan.json", file(PLAN)] as const) },
  fc.constantFrom(...OTHERS).map((text) => ["plan.json", file(text)] as const),
  fc.constant(["plan.json", file(NOT_JSON)] as const),
  { weight: 2, arbitrary: fc.constant([CONFIG, file("")] as const) },
  fc.constantFrom("main.tf", "tf").map((name) => [name, file("")] as const),
  fc
    .constantFrom("plan.json", CONFIG, "main.tf", "a")
    .map((name) => [name, { kind: "other" }] as const),
  fc.constantFrom("a", "z", ".z").map((name) => [name, { kind: "link" }] as const),
);

type Files = readonly (readonly [readonly string[], readonly [string, Leaf]])[];
const filesArb: fc.Arbitrary<Files> = fc.array(fc.tuple(pathArb, leafArb), { maxLength: 12 });

const child = (dir: string, name: string) => (dir === "." ? name : `${dir}/${name}`);

/** The nodes by path, each file's directories made on the way; the first kind given at a name wins. */
function build(files: Files, unreadable: readonly (readonly string[])[] = []) {
  const nodes = new Map<string, Node>([
    [".", { kind: "directory", unreadable: false, entries: new Map() }],
  ]);
  const enter = (path: readonly string[]) => {
    let at = ".";
    for (const name of path) {
      const parent = nodes.get(at);
      if (parent?.kind !== "directory") return undefined;
      const next = child(at, name);
      if (!nodes.has(next)) {
        const made: Node = { kind: "directory", unreadable: false, entries: new Map() };
        nodes.set(next, made);
        parent.entries.set(name, made);
      }
      at = next;
    }
    const node = nodes.get(at);
    return node?.kind === "directory" ? { at, node } : undefined;
  };
  for (const [path, [name, leaf]] of files) {
    const dir = enter(path);
    if (dir === undefined || dir.node.entries.has(name)) continue;
    dir.node.entries.set(name, leaf);
    nodes.set(child(dir.at, name), leaf);
  }
  for (const path of unreadable) {
    const dir = path.length > 0 ? enter(path) : undefined;
    if (dir !== undefined) dir.node.unreadable = true;
  }
  return nodes;
}
type Nodes = ReturnType<typeof build>;

const treeOf = (
  nodes: Nodes,
  order: (entries: Entry[]) => Entry[] = (entries) => entries,
): Tree => ({
  list: (dir) => {
    const node = nodes.get(dir);
    if (node?.kind !== "directory") throw new Error(`listed a non-directory ${dir}`);
    if (node.unreadable) throw new Error(`unreadable ${dir}`);
    return order([...node.entries].map(([name, { kind }]) => ({ name, kind })));
  },
  read: (path) => {
    const node = nodes.get(path);
    if (node?.kind !== "file") throw new Error(`read a non-file ${path}`);
    return node.text;
  },
  shown: (path) => `R/${path}`,
});

/** The rules of `--root` by the paths alone: no walk. */
function expected(nodes: Nodes) {
  const parts = (path: string) => (path === "." ? [] : path.split("/"));
  const reached = [...nodes].filter(([path]) =>
    parts(path).every((name) => name !== "node_modules" && !name.startsWith(".")),
  );
  const holds = (dir: string, test: (name: string, node: Node) => boolean) => {
    const node = nodes.get(dir);
    return node?.kind === "directory" && [...node.entries].some(([name, each]) => test(name, each));
  };
  const above = (dir: string): string[] =>
    parts(dir)
      .map((_, at, all) => all.slice(0, all.length - at).join("/"))
      .concat(".");
  const isConfigured = (dir: string) =>
    holds(dir, (name, { kind }) => name === CONFIG && kind === "file");
  const apps = new Map<string, string[]>();
  const broken: string[] = [];
  for (const [dir, { kind }] of reached) {
    if (kind !== "directory") continue;
    if (isConfigured(dir)) apps.set(dir, apps.get(dir) ?? []);
    const plan = nodes.get(child(dir, "plan.json"));
    if (plan?.kind !== "file") continue;
    if (plan.text === PLAN) {
      const app = above(dir).find(isConfigured) ?? dir;
      const path = child(dir, "plan.json");
      const own = app === "." ? path : path.slice(app.length + 1);
      apps.set(app, [...(apps.get(app) ?? []), own]);
    } else if (
      plan.text === NOT_JSON &&
      holds(dir, (name, each) => name.endsWith(".tf") && each.kind === "file")
    )
      broken.push(`R/${child(dir, "plan.json")}`);
  }
  return {
    apps: [...apps]
      .sort(([a], [b]) => compare(a, b))
      .map(([dir, plans]): App => ({ dir, plans: plans.sort(compare) })),
    broken: broken.sort(compare),
    links: reached
      .filter(([, { kind }]) => kind === "link")
      .map(([path]) => `R/${path}`)
      .sort(compare),
  };
}

const outcome = (tree: Tree) => {
  try {
    return findPlans(tree, CONFIG);
  } catch (error) {
    return error as Error;
  }
};

describe("findPlans", () => {
  it("INV-26: gives every plan outside node_modules and dot directories to the nearest folder with a config, else to its own, or names every broken plan", () => {
    fc.assert(
      fc.property(filesArb, (files) => {
        const nodes = build(files);
        const { apps, broken, links } = expected(nodes);
        const found = outcome(treeOf(nodes));
        if (broken.length > 0) {
          expect(found).toBeInstanceOf(InputError);
          const named = (found as Error).message.matchAll(/^(.*) is not valid JSON \(/gm);
          expect([...named].map(([, path]) => path)).toEqual(broken);
          return;
        }
        expect(found).toEqual({
          apps,
          warnings: links.map((link) => expect.stringContaining(`${link} is a symbolic link`)),
        });
      }),
    );
  });
  it("INV-26: gives the same apps, or the same error, in any readdir order", () => {
    fc.assert(
      fc.property(
        filesArb,
        fc.array(pathArb, { maxLength: 3 }),
        fc.boolean(),
        (files, locked, rotate) => {
          const nodes = build(files, locked);
          const reorder = (entries: Entry[]) =>
            rotate ? [...entries.slice(1), ...entries.slice(0, 1)] : entries.reverse();
          expect(outcome(treeOf(nodes, reorder))).toEqual(outcome(treeOf(nodes)));
        },
      ),
    );
  });
  it("masks account IDs in the warning of a link", () => {
    const nodes = build([[["a"], ["111122223333", { kind: "link" }]]]);
    expect(findPlans(treeOf(nodes), CONFIG).warnings).toEqual([
      "R/a/************ is a symbolic link, which the search for plans does not follow; pass the " +
        "plan in it with --plan.",
    ]);
  });
});
