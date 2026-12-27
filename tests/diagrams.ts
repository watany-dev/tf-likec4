import { compare } from "../src/core/compare.js";
import { DEFAULT_CONFIG } from "../src/core/config.js";
import type { Config } from "../src/core/config.js";
import { emit } from "../src/core/emit.js";
import type { Placement, Root } from "../src/core/emit.js";
import { resourcePath } from "../src/core/ir.js";
import type { Edge, ResourcePath } from "../src/core/ir.js";
import { names } from "../src/core/naming.js";
import type { VpcPlace } from "../src/core/placement.js";
import type { ElementKind } from "../src/core/registry.js";

/** A box by the path that tests name it by: `<module call>/<name>` or `<name>` in its root module. */
export const pathIn = (root: string, box: string): ResourcePath => {
  const parts = box.split("/");
  return resourcePath([root, ...parts.slice(0, -1), `aws_t.${parts.at(-1)}`].join("/"));
};

/** A root module with a box of the type `aws_t` for each name. */
export function rootWith(root: string, boxes: Readonly<Record<string, ElementKind>>): Root {
  return {
    root,
    path: resourcePath(root),
    elements: Object.entries(boxes)
      .map(([box, kind]) => {
        const modules = box.split("/").slice(0, -1);
        const name = box.split("/").at(-1) as string;
        return {
          path: pathIn(root, box),
          modules,
          type: "aws_t",
          name,
          address: [...modules.map((each) => `module.${each}`), `aws_t.${name}`].join("."),
          kind,
          icon: undefined,
          types: ["aws_t"],
        };
      })
      .sort((a, b) => compare(a.path, b.path)),
  };
}

/** A relation between two boxes, each by `<root>/<box>`. */
export const edge = (from: string, to: string, rest: Partial<Edge> = {}): Edge => {
  const path = (end: string) =>
    pathIn(end.slice(0, end.indexOf("/")), end.slice(end.indexOf("/") + 1));
  return {
    from: path(from),
    to: path(to),
    kind: "write",
    via: "ref",
    confidence: "high",
    evidence: ["aws_t.x: y"],
    ...rest,
  };
};

export function emitText(
  roots: readonly Root[],
  edges: readonly Edge[] = [],
  {
    config = {},
    placements = [],
    places = new Map(),
    foldModules,
  }: {
    readonly config?: Partial<Config>;
    readonly placements?: readonly Placement[];
    readonly places?: ReadonlyMap<ResourcePath, VpcPlace>;
    readonly foldModules?: boolean | undefined;
  } = {},
): string {
  const named = names(roots, { ...DEFAULT_CONFIG, ...config });
  return emit(roots, edges, named, placements, places, foldModules);
}
