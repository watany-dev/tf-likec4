import { foldShared } from "../src/core/fold.js";
import type { Shared } from "../src/core/fold.js";
import type { ResourcePath } from "../src/core/ir.js";

/** A shared setting: its users with whether each may have it, and whether it is a box in any case. */
export interface Setting {
  readonly name: string;
  readonly users: readonly (readonly [user: string, owns: boolean])[];
  readonly stays: boolean;
}

type Fold = typeof foldShared;

const pathOf = (name: string) => name as ResourcePath;

/**
 * Where a fold breaks INV-17, told from its result alone: a setting is in a box if and only if all its
 * users, themselves or through settings in that box, are that one box and may have it. A user that is
 * a part of the setting itself does not count.
 */
export function foldViolations(fold: Fold, settings: readonly Setting[]): string[] {
  const into: ReadonlyMap<string, string> = fold(
    settings.map(({ name, users, stays }) => ({
      path: pathOf(name),
      users: new Map(users.map(([user, owns]) => [pathOf(user), owns])),
      stays,
    })),
  );
  const problems: string[] = [];
  const byName = new Map(settings.map((setting) => [setting.name, setting]));
  const boxOf = (name: string) => into.get(name) ?? name;
  /** Whether what uses `from` leads to a box without going through `name`: else it is a part of `name`. */
  const isApart = (from: string, name: string) => {
    const reached = new Set([from]);
    for (const each of reached) {
      if (each === name) continue;
      if (!into.has(each)) return true;
      for (const [user] of byName.get(each)?.users ?? []) reached.add(user);
    }
    return false;
  };
  for (const [name, box] of into) {
    if (!byName.has(name)) problems.push(`${name} is no setting`);
    if (into.has(box)) problems.push(`${name} is in ${box}, which is in ${into.get(box)}`);
  }
  for (const { name, users, stays } of settings) {
    const others = users.filter(([user]) => isApart(user, name));
    const boxes = new Set(others.map(([user]) => boxOf(user)));
    const fits = boxes.size === 1 && others.every(([, owns]) => owns);
    const box = into.get(name);
    if (box === undefined) {
      if (fits && !stays) problems.push(`${name} is a box, but only ${[...boxes][0]} uses it`);
      continue;
    }
    if (stays) problems.push(`${name} stays, but is in ${box}`);
    if (!fits || !boxes.has(box))
      problems.push(`${name} is in ${box}, but its users are ${JSON.stringify(others)}`);
    // Settings that only use each other are in no box that none of them is used by.
    const reached = new Set([name]);
    for (const each of reached)
      for (const [user] of byName.get(each)?.users ?? []) reached.add(user);
    if (!reached.has(box)) problems.push(`${name} is in ${box}, which does not use it`);
  }
  return problems;
}

const mapped = (settings: readonly Shared[], change: (setting: Shared) => Shared) =>
  foldShared(settings.map(change));

/** Folds with one mistake each, that the contract must find. */
export const FOLD_MUTANTS: Readonly<Record<string, Fold>> = {
  "never folds": () => new Map(),
  "folds what stays a box": (settings) => mapped(settings, (each) => ({ ...each, stays: false })),
  "folds into a user that may not have it": (settings) =>
    mapped(settings, (each) => ({
      ...each,
      users: new Map([...each.users.keys()].map((user) => [user, true])),
    })),
  "takes the first of several users": (settings) =>
    mapped(settings, (each) => ({ ...each, users: new Map([...each.users].slice(0, 1)) })),
  "does not count a user that is a setting in the same box": (settings) => {
    const names = new Set(settings.map(({ path }) => path));
    return mapped(settings, (each) => ({
      ...each,
      users: new Map([...each.users].map(([user, owns]) => [user, owns && !names.has(user)])),
    }));
  },
  "leaves a setting in a setting that is in a box": (settings) => {
    const folded = foldShared(settings);
    return new Map(
      settings.flatMap(({ path, users }) => {
        const box = folded.get(path);
        const [first] = users.keys();
        return box === undefined || first === undefined ? [] : [[path, first] as const];
      }),
    );
  },
};
