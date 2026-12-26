import { compare } from "./compare.js";
import type { ResourcePath } from "./ir.js";

/** A setting that several blocks can use, and the boxes that do. */
export interface Shared {
  readonly path: ResourcePath;
  /** The box of each user, and whether the setting may be in it. */
  readonly users: ReadonlyMap<ResourcePath, boolean>;
  /** Whether it is a box whatever uses it. */
  readonly stays: boolean;
}

/**
 * Which box each shared setting folds into: its only user's, when that one may have it. A user that is
 * a shared setting itself counts as the box it folds into, so a decision can allow another; none is
 * taken back, as two users that are one box stay one. Of settings that only use each other, the last
 * by path stays a box.
 */
export function foldShared(shared: readonly Shared[]): Map<ResourcePath, ResourcePath> {
  const into = new Map<ResourcePath, ResourcePath>();
  const boxOf = (path: ResourcePath): ResourcePath => {
    const box = into.get(path);
    return box === undefined ? path : boxOf(box);
  };
  const open = new Set(
    shared.filter(({ stays }) => !stays).sort((a, b) => compare(a.path, b.path)),
  );
  for (let before = Number.POSITIVE_INFINITY; open.size < before;) {
    before = open.size;
    for (const setting of open) {
      const boxes = new Map<ResourcePath, boolean>();
      for (const [user, owns] of setting.users) {
        const box = boxOf(user);
        if (box !== setting.path) boxes.set(box, owns && boxes.get(box) !== false);
      }
      const [only, ...others] = boxes;
      if (only === undefined || others.length > 0 || !only[1]) continue;
      into.set(setting.path, only[0]);
      open.delete(setting);
    }
  }
  return new Map([...into.keys()].map((path) => [path, boxOf(path)]));
}
