import type { Config, Rename } from "./config.js";
import { byKey } from "./compare.js";
import { InputError } from "./errors.js";
import type { ResourcePath } from "./ir.js";
import { maskAccountIds } from "./mask.js";
import { must } from "./must.js";
import { keyLines } from "./nearest.js";

/**
 * Words that LikeC4 1.61 rejects as element ids (checked with `likec4 validate`): those that a
 * lowerCamelCase id can produce, and the capitalized ones, which only `rename` can give.
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  "BottomTop",
  "LeftRight",
  "RightLeft",
  "TopBottom",
  "and",
  "autoLayout",
  "border",
  "color",
  "deploymentNode",
  "description",
  "descriptionFile",
  "dynamic",
  "dynamicPredicateGroup",
  "exclude",
  "extend",
  "extends",
  "false",
  "from",
  "global",
  "head",
  "icon",
  "iconColor",
  "iconPosition",
  "iconSize",
  "icons",
  "import",
  "include",
  "includeAncestors",
  "instanceOf",
  "is",
  "it",
  "kind",
  "likec4lib",
  "line",
  "link",
  "metadata",
  "multiple",
  "navigateTo",
  "not",
  "notation",
  "notes",
  "of",
  "opacity",
  "or",
  "order",
  "padding",
  "predicate",
  "predicateGroup",
  "rank",
  "rgb",
  "rgba",
  "self",
  "shape",
  "size",
  "sizing",
  "specification",
  "style",
  "styleGroup",
  "summary",
  "super",
  "tag",
  "tail",
  "technology",
  "textSize",
  "this",
  "title",
  "true",
  "variant",
  "view",
  "views",
  "where",
  "with",
]);

function lowerLeadingAcronym(word: string): string {
  const upper = /^[A-Z]+/.exec(word)?.[0] ?? "";
  const keep = upper.length > 1 && /^[a-z]/.test(word.slice(upper.length)) ? 1 : 0;
  return upper.slice(0, upper.length - keep).toLowerCase() + word.slice(upper.length - keep);
}

/**
 * lowerCamelCase id: characters other than letters and digits separate words. An id gets an
 * `n` before a leading digit, and a `_` when it is a LikeC4 keyword.
 */
export function toId(text: string): string {
  const words = text.split(/[^A-Za-z0-9]+/).filter((word) => word !== "");
  // Joining words can put an account ID written with separators (`1234-5678-9012`) back together.
  const id = words
    .map((word, index) =>
      index === 0 ? lowerLeadingAcronym(word) : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join("")
    .replace(/[0-9]{12}/g, "");
  if (id === "")
    throw new InputError(
      `${JSON.stringify(text)} has no letters or digits to build a LikeC4 id from.`,
      "Give it an id with rename in tf-likec4.config.ts, or a name with a letter or digit.",
    );
  // After a dot, LikeC4 resolves no id that starts with _ and a digit.
  return /^[0-9]/.test(id) ? `n${id}` : RESERVED_IDS.has(id) ? `_${id}` : id;
}

// oxlint-disable-next-line no-control-regex -- control characters are what this matches
export const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/** A resource block as names are made for it. */
export interface NamedBlock {
  readonly path: ResourcePath;
  /** The module calls to it. */
  readonly modules: readonly string[];
  readonly type: string;
  readonly name: string;
  readonly address: string;
}

export interface NamedRoot {
  readonly root: string;
  readonly path: ResourcePath;
  readonly elements: readonly NamedBlock[];
}

/** The LikeC4 id of a block in its root module: the module calls to it, its type and its name. */
export const elementIdOf = ({
  modules,
  type,
  name,
}: Pick<NamedBlock, "modules" | "type" | "name">) =>
  toId(maskAccountIds([...modules, type.replace(/^aws_/, ""), name].join(".")));

/** Block names that say nothing alone, as modules with one resource of a type use them. */
const GENERIC_NAMES = ["this", "main", "default"];

/** The block's name, or for one that says nothing its module's name, or else its type. */
export const titleOf = ({ modules, type, name }: NamedBlock): string =>
  GENERIC_NAMES.includes(name) ? (modules.at(-1) ?? type.replace(/^aws_/, "")) : name;

export interface Name {
  readonly id: string;
  readonly title: string | undefined;
  readonly description: string | undefined;
}

export interface Names {
  readonly modules: ReadonlyMap<ResourcePath, Name>;
  readonly elements: ReadonlyMap<ResourcePath, Name>;
}

const shown = (text: string | undefined) =>
  text === undefined ? undefined : maskAccountIds(text).replace(CONTROL_CHARACTERS, " ");

/** How `rename` can name each path: a block by `<root>/<address>`, or its address in a sole root. */
export function keysOf(roots: readonly NamedRoot[]): ReadonlyMap<ResourcePath, readonly string[]> {
  return new Map<ResourcePath, readonly string[]>(
    roots.flatMap(({ root, path, elements }) => [
      [path, [root]] as const,
      ...elements.map(
        ({ path: element, address }) =>
          [element, [`${root}/${address}`, ...(roots.length === 1 ? [address] : [])]] as const,
      ),
    ]),
  );
}

export function names(roots: readonly NamedRoot[], config: Config): Names {
  const { file } = config;
  const keys = keysOf(roots);
  const renames = new Map<ResourcePath, readonly [key: string, to: Rename]>();
  const unknown: string[] = [];
  for (const [key, to] of [...config.rename].sort(byKey)) {
    const [path] = [...keys].find(([, each]) => each.includes(key)) ?? [];
    if (path === undefined) unknown.push(key);
    else {
      const other = renames.get(path);
      if (other !== undefined)
        throw new InputError(
          `${file} renames one resource twice, as ${JSON.stringify(other[0])} and as ${JSON.stringify(key)}.`,
          "Keep one of the two keys.",
        );
      renames.set(path, [key, to]);
    }
  }
  const moduleIds = new Map<ResourcePath, string>();
  const elementIds = new Map<ResourcePath, readonly [module: string, id: string]>();
  for (const { root, path, elements } of roots) {
    const [key, to] = renames.get(path) ?? [];
    if (to?.module !== undefined)
      throw new InputError(
        `${file} renames the root module ${JSON.stringify(key)} to ` +
          `${JSON.stringify(`${to.module}.${to.id}`)}, but a module id has no dot.`,
        "Give it a module id alone; <module>.<id> is for a resource.",
      );
    const moduleId = to?.id ?? toId(maskAccountIds(root));
    moduleIds.set(path, moduleId);
    for (const element of elements) {
      const [name, renamed] = renames.get(element.path) ?? [];
      if (renamed?.module !== undefined && renamed.module !== moduleId)
        throw new InputError(
          `${file} renames ${JSON.stringify(name)} to ` +
            `${JSON.stringify(`${renamed.module}.${renamed.id}`)}, ` +
            `but the resource is in the module ${moduleId}.`,
          `Write ${moduleId}.${renamed.id}, or the element id alone.`,
        );
      elementIds.set(element.path, [moduleId, renamed?.id ?? elementIdOf(element)]);
    }
  }
  const known = new Set([
    ...moduleIds.values(),
    ...[...elementIds.values()].map(([module, id]) => `${module}.${id}`),
  ]);
  const missing = (texts: ReadonlyMap<string, string>) =>
    [...texts.keys()].filter((key) => !known.has(key));
  const problems = [
    ...keyLines(
      "rename ",
      unknown,
      [...keys.values()].map((each) => must(each.at(-1))),
    ),
    ...keyLines("title ", missing(config.title), [...known]),
    ...keyLines("describe ", missing(config.describe), [...known]),
  ];
  if (problems.length > 0)
    throw new InputError(
      [`${file} has keys that name nothing in the diagram:`, ...problems].join("\n"),
      "Key rename by a tfAddress of model.c4, with <root>/ before it when there are several root " +
        "modules, or by the name of a root module; and title and describe by a LikeC4 id after " +
        "rename: <module> or <module>.<element>.",
    );
  const name = (id: string, key: string): Name => ({
    id,
    title: shown(config.title.get(key)),
    description: shown(config.describe.get(key)),
  });
  return {
    modules: new Map([...moduleIds].map(([path, id]) => [path, name(id, id)])),
    elements: new Map(
      [...elementIds].map(([path, [module, id]]) => [path, name(id, `${module}.${id}`)]),
    ),
  };
}
