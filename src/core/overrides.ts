import { byKey } from "./compare.js";
import type { Config } from "./config.js";
import type { Root } from "./emit.js";
import { InputError } from "./errors.js";
import type { ResourcePath } from "./ir.js";
import { keysOf } from "./naming.js";
import { keyLines } from "./nearest.js";
import type { ElementKind } from "./registry.js";

/** The roots as `kinds` and `hide` of the config want them, and the boxes that `hide` leaves out. */
export interface Overridden {
  readonly roots: readonly Root[];
  readonly hidden: ReadonlySet<ResourcePath>;
}

/** A key of `kinds` or `hide` names a box by its address, as `rename` does, or every box of a type. */
export function override(roots: readonly Root[], config: Config): Overridden {
  const keys = keysOf(roots);
  const elements = roots.flatMap((root) => root.elements);
  const byAddress = (key: string) =>
    elements.filter(({ path }) => keys.get(path)?.includes(key)).map(({ path }) => path);
  const byType = (key: string) =>
    elements.filter(({ type }) => type === key).map(({ path }) => path);
  const unknown: Record<"kinds" | "hide", string[]> = { kinds: [], hide: [] };
  const boxesOf = (setting: "kinds" | "hide", key: string): readonly ResourcePath[] => {
    const boxes = [...byAddress(key), ...byType(key)];
    if (boxes.length === 0) unknown[setting].push(key);
    return boxes;
  };

  const kinds = new Map<ResourcePath, ElementKind>();
  const isType = (key: string) => byType(key).length > 0;
  // An address says more than a type, so it is read later and wins.
  for (const [key, kind] of [...config.kinds]
    .sort(byKey)
    .sort(([a], [b]) => Number(isType(b)) - Number(isType(a))))
    for (const path of boxesOf("kinds", key)) kinds.set(path, kind);
  const hidden = new Set([...config.hide].flatMap((key) => boxesOf("hide", key)));

  const known = [
    ...new Set(elements.flatMap(({ path, type }) => [keys.get(path)?.at(-1) ?? "", type])),
  ];
  const problems = [
    ...keyLines("kinds ", unknown.kinds, known),
    ...keyLines("hide ", unknown.hide, known),
  ];
  if (problems.length > 0)
    throw new InputError(
      [`${config.file} has keys that name nothing in the diagram:`, ...problems].join("\n"),
      "Name a box in kinds and hide by its Terraform type, or by a tfAddress of model.c4 with <root>/ " +
        "before it when there are several root modules.",
    );
  return {
    roots: roots.map((root) => ({
      ...root,
      elements: root.elements
        .filter(({ path }) => !hidden.has(path))
        .map((element) => ({ ...element, kind: kinds.get(element.path) ?? element.kind })),
    })),
    hidden,
  };
}
